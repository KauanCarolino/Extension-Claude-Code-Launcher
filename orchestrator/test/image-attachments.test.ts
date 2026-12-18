import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { MAX_IMAGE_BYTES, MAX_IMAGES_TOTAL, resolveAttachments } from '../src/attach';
import { buildPacket } from '../src/budget';
import { loadJob } from '../src/job';
import { DEFAULT_DENY } from '../src/project';
import { createJob, planJob, replanJob } from '../src/runner';
import { ClaudeProvider } from '../src/providers/claude';
import { CodexProvider } from '../src/providers/codex';
import type { Attachment } from '../src/types';
import { cleanEnv, context, fakeBin, git, makeRepo, project } from './helpers';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'orquestra-image-test-'));

test('external images are snapshots, deduplicated, and checked against deny and size limits', () => {
	const cwd = makeRepo();
	const out = tmp();
	const file = path.join(out, 'Imagem colada.png');
	fs.writeFileSync(file, png);
	const attachments = resolveAttachments(cwd, cwd, [file, file], DEFAULT_DENY);
	assert.equal(attachments.length, 1);
	assert.deepEqual(attachments[0].image, { mediaType: 'image/png', data: png.toString('base64') });
	assert.equal(attachments[0].text, undefined);
	assert.deepEqual(resolveAttachments(cwd, cwd, [file], DEFAULT_DENY, attachments), []);
	fs.writeFileSync(path.join(out, '.env'), png);
	assert.throws(() => resolveAttachments(cwd, cwd, [path.join(out, '.env')], DEFAULT_DENY), /deny list/);
	assert.throws(() => resolveAttachments(cwd, cwd, [file], [...DEFAULT_DENY, '**/*.png']), /deny list/);
	fs.writeFileSync(file, Buffer.alloc(MAX_IMAGE_BYTES + 1));
	assert.throws(() => resolveAttachments(cwd, cwd, [file], DEFAULT_DENY), /too large/);
	fs.writeFileSync(file, png);
	const existing: Attachment[] = [{ path: '/other.png', image: { mediaType: 'image/png', data: Buffer.alloc(MAX_IMAGES_TOTAL).toString('base64') } }];
	assert.throws(() => resolveAttachments(cwd, cwd, [file], DEFAULT_DENY, existing), /images add up/);
	assert.equal(git(cwd, 'status', '--porcelain'), '');
});

test('JPEG, GIF and WebP are recognized by their content', () => {
	const cwd = makeRepo();
	const out = tmp();
	for (const [mediaType, header] of [
		['image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
		['image/gif', Buffer.from('GIF89a')],
		['image/webp', Buffer.from('RIFF0000WEBP')],
	] as const) {
		const file = path.join(out, 'image');
		fs.writeFileSync(file, header);
		assert.equal(resolveAttachments(cwd, cwd, [file], DEFAULT_DENY)[0].image?.mediaType, mediaType);
	}
});

test('visual input stays out of the text prompt and external paths stay out of the plan context', () => {
	const packet = buildPacket({ jobId: 'j', kind: 'plan', cwd: '.', path: 'plan', goal: 'match screenshot', doneTitles: [], allowedFiles: [], deny: [],
		planning: { testCommand: 'npm test', stepTurns: 10, attachments: [{ path: '/private/Imagem colada.png', image: { mediaType: 'image/png', data: png.toString('base64') } }] } });
	assert.equal(packet.images?.[0].name, 'Imagem colada.png');
	assert.match(packet.prompt, /describe every visual requirement they need in doneWhen/);
	assert.doesNotMatch(packet.prompt, /\/private|iVBORw0KGgo/);
});

for (const id of ['claude', 'codex'] as const) {
	test(`${id}: an external image reaches the planner and survives replanning without the source file`, async () => {
		const cwd = makeRepo();
		const out = tmp();
		const file = path.join(out, 'Imagem colada.png');
		const log = path.join(out, 'calls.jsonl');
		fs.writeFileSync(file, png);
		const env = cleanEnv({ [id === 'claude' ? 'FAKE_CLAUDE_LOG' : 'FAKE_CODEX_LOG']: log });
		const provider = id === 'claude'
			? new ClaudeProvider({ bin: fakeBin('claude'), timeoutMs: 30_000, allowBash: [], env })
			: new CodexProvider({ bin: fakeBin('codex'), timeoutMs: 30_000, env });
		const ctx = context(cwd, [provider], project([], { baselineTest: false }), { confirmPlan: async () => false });
		const job = await createJob(ctx, 'Match the screenshot', id, resolveAttachments(cwd, cwd, [file], ctx.project.deny));
		fs.unlinkSync(file);
		await planJob(ctx, loadJob(cwd, job.id));
		assert.ok(loadJob(cwd, job.id).plan);
		const replanned = await replanJob(ctx, job.id, 'Keep the same visual reference');
		assert.ok(replanned.plan);
		assert.equal(replanned.attachments?.[0].image?.data, png.toString('base64'));
		const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
		assert.equal(calls.length, 2);
		for (const call of calls) {
			if (id === 'claude') {
				assert.ok(call.args.includes('--input-format'));
				const message = JSON.parse(call.prompt);
				assert.equal(message.message.content[1].type, 'image');
				assert.equal(message.message.content[1].source.media_type, 'image/png');
				assert.equal(message.message.content[1].source.data, png.toString('base64'));
			} else {
				assert.equal(call.images[0].data, png.toString('base64'));
				assert.equal(fs.existsSync(path.dirname(call.images[0].path)), false, 'temporary copies are removed');
			}
		}
		assert.equal(git(cwd, 'status', '--porcelain'), '', 'import does not add files to the checkout');
	});
}
