// Arquivos de contexto (`--context`): o que entra, o que é recusado e como chegam ao planner.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { MAX_ATTACHMENTS, MAX_OUTSIDE_CHARS, resolveAttachments } from '../src/attach';
import { buildPacket } from '../src/budget';
import { DEFAULT_DENY } from '../src/project';
import { FakeProvider } from '../src/providers/fake';
import { createJob, planJob, replanJob } from '../src/runner';
import { formatPlan, formatStatus } from '../src/status';
import { context, git, makeRepo, planJson, project, step } from './helpers';

const deny = [...DEFAULT_DENY];

function outsideDir(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'orquestra-outside-'));
}

test('context: a repository file goes by its path, also when asked from a subfolder', () => {
	const cwd = makeRepo();
	fs.mkdirSync(path.join(cwd, 'docs'));
	fs.writeFileSync(path.join(cwd, 'docs', 'spec.md'), '# spec\n');
	assert.deepEqual(resolveAttachments(cwd, cwd, ['docs/spec.md', 'README.md'], deny), [{ path: 'docs/spec.md' }, { path: 'README.md' }]);
	assert.deepEqual(resolveAttachments(cwd, path.join(cwd, 'docs'), ['spec.md', '../README.md'], deny), [{ path: 'docs/spec.md' }, { path: 'README.md' }]);
	assert.deepEqual(resolveAttachments(cwd, cwd, ['README.md', './README.md'], deny), [{ path: 'README.md' }], 'the same file twice is one');
	assert.deepEqual(resolveAttachments(cwd, cwd, ['README.md'], deny, [{ path: 'README.md' }]), [], 'a file already attached is not added again');
	fs.writeFileSync(path.join(cwd, '..notes.md'), 'dots\n');
	assert.deepEqual(resolveAttachments(cwd, cwd, ['..notes.md'], deny), [{ path: '..notes.md' }], 'a name that starts with two dots is still inside');
});

test('context: a text file from outside the repository goes in full; binary, large, denied and missing files are refused', () => {
	const cwd = makeRepo();
	const out = outsideDir();
	fs.writeFileSync(path.join(out, 'notes.txt'), '\uFEFFuse snake_case\n');
	const [notes] = resolveAttachments(cwd, cwd, [path.join(out, 'notes.txt')], deny);
	assert.equal(notes.text, 'use snake_case\n', 'the BOM is dropped');
	assert.ok(path.isAbsolute(notes.path));

	fs.writeFileSync(path.join(out, 'image.png'), Buffer.from([0x89, 0x50, 0x00, 0x01]));
	assert.throws(() => resolveAttachments(cwd, cwd, [path.join(out, 'image.png')], deny), /not a text file/);
	fs.writeFileSync(path.join(out, 'big.txt'), 'x'.repeat(MAX_OUTSIDE_CHARS + 1));
	assert.throws(() => resolveAttachments(cwd, cwd, [path.join(out, 'big.txt')], deny), /at most/);
	fs.writeFileSync(path.join(out, '.env'), 'SECRET=1\n');
	assert.throws(() => resolveAttachments(cwd, cwd, [path.join(out, '.env')], deny), /deny list/);
	fs.writeFileSync(path.join(cwd, '.env'), 'SECRET=1\n');
	assert.throws(() => resolveAttachments(cwd, cwd, ['.env'], deny), /deny list/);
	assert.throws(() => resolveAttachments(cwd, cwd, ['.git/config'], deny), /inside \.git/);
	assert.throws(() => resolveAttachments(cwd, cwd, ['nope.md'], deny), /not found/);
	assert.throws(() => resolveAttachments(cwd, cwd, ['.'], deny), /must be a file/);
	const many = Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, i) => {
		fs.writeFileSync(path.join(out, `f${i}.txt`), 'x');
		return path.join(out, `f${i}.txt`);
	});
	assert.throws(() => resolveAttachments(cwd, cwd, many, deny), /at most/);
});

test('context: the planner prompt lists repository files and carries the text of outside ones', () => {
	const packet = buildPacket({
		jobId: 'j', kind: 'plan', cwd: '.', path: 'plan', goal: 'g', request: 'do it', doneTitles: [], allowedFiles: [], deny: [],
		planning: { testCommand: 'npm test', stepTurns: 10, attachments: [{ path: 'docs/spec.md' }, { path: 'C:/Users/me/notes.txt', text: 'use snake_case\n' }] },
	});
	assert.match(packet.prompt, /repository files as context[^\n]*\n- docs\/spec\.md/);
	assert.match(packet.prompt, /----- notes\.txt -----\nuse snake_case\n----- end of notes\.txt -----/);
	assert.doesNotMatch(packet.prompt, /C:\/Users\/me/, 'the outside path does not go to the model');
	const plain = buildPacket({ jobId: 'j', kind: 'plan', cwd: '.', path: 'plan', goal: 'g', request: 'do it', doneTitles: [], allowedFiles: [], deny: [] });
	assert.doesNotMatch(plain.prompt, /attached/);
});

test('context: attached files reach the planner, show in the plan, and a reply can add more', async () => {
	const cwd = makeRepo();
	const out = outsideDir();
	fs.writeFileSync(path.join(out, 'style.txt'), 'tabs, not spaces\n');
	const claude = new FakeProvider({
		id: 'claude',
		script: (p, n) => (p.kind !== 'plan' ? { files: { 'a.txt': 'A' } } : { output: n === 1 ? '{"questions":["Which file?"]}' : planJson([step('1', ['a.txt'], { context: ['README.md'] })]) }),
	});
	const ctx = context(cwd, [claude], project(['a.txt=A']), { confirmPlan: async () => false });

	let job = await createJob(ctx, 'write a', undefined, resolveAttachments(cwd, cwd, ['README.md'], ctx.project.deny));
	await planJob(ctx, job);
	assert.match(claude.calls[0].prompt, /- README\.md/);
	assert.match(formatStatus(job, new Date()), /Context: README\.md/);

	job = await replanJob(ctx, job.id, 'a.txt', [path.join(out, 'style.txt')], cwd);
	assert.equal(job.attachments?.length, 2);
	assert.match(claude.calls[1].prompt, /----- style\.txt -----\ntabs, not spaces/);
	assert.match(formatPlan(job), /Context: README\.md, style\.txt \(outside the repository\)/);
	assert.equal(git(cwd, 'status', '--porcelain'), '', 'nothing was written in the repository');

	await assert.rejects(replanJob(ctx, job.id, 'again', ['missing.md'], cwd), /not found/);
	assert.equal(job.attachments?.length, 2);
});
