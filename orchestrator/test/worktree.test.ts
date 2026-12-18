// Uma worktree por tarefa (`worktree` no projeto): a árvore da pessoa fica como está durante e depois da tarefa.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { FakeProvider } from '../src/providers/fake';
import { acquireLock } from '../src/job';
import { closeJob, createJob, DirtyTreeError, planJob, removeWorktree, resumeJob, runJob, worktreePath } from '../src/runner';
import { context, git, makeRepo, planJson, project, read, step } from './helpers';

function setupRepo() {
	const cwd = makeRepo();
	const worktreeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orquestra-wt-'));
	return { cwd, worktreeRoot };
}

const writer = (seen: string[] = []) => new FakeProvider({
	id: 'claude',
	script: (p) => {
		seen.push(p.cwd);
		return p.kind === 'plan' ? { output: planJson([step('1', ['a.txt'])]) } : { files: { 'a.txt': 'A' } };
	},
});
 
/** Caminhos que o git conhece como worktree deste repositório. */
const worktrees = (cwd: string) => git(cwd, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;

test('worktree: the job runs in its own folder, the person keeps working, and the folder goes away at the end', async () => {
	const { cwd, worktreeRoot } = setupRepo();
	// Trabalho da pessoa, sem commit: não entra na tarefa e não é tocado.
	fs.writeFileSync(path.join(cwd, 'README.md'), 'my edit\n');
	fs.writeFileSync(path.join(cwd, 'notes.txt'), 'mine\n');
	const seen: string[] = [];
	const lines: string[] = [];
	const ctx = context(cwd, [writer(seen)], project(['a.txt=A'], { worktree: true }), { worktreeRoot, log: (m) => lines.push(m) });
	const job = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(job.state, 'passed', job.reason);

	const dir = worktreePath({ cwd, worktreeRoot }, job.id);
	assert.ok(seen.length >= 2 && seen.every((d) => d === dir), 'the planner and the worker ran in the worktree');
	assert.ok(lines.some((l) => /stay in your tree/.test(l)), 'the person is told their changes stay out');
	assert.equal(read(cwd, 'README.md'), 'my edit\n');
	assert.equal(read(cwd, 'notes.txt'), 'mine\n');
	assert.equal(read(cwd, 'a.txt'), null, 'nothing was written in the person\'s tree');
	assert.equal(git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'the checkout did not move');
	assert.equal(git(cwd, 'show', `${job.branch}:a.txt`), 'A');
	assert.equal(job.worktree, undefined);
	assert.equal(fs.existsSync(dir), false);
	assert.equal(worktrees(cwd), 1, 'only the main one is left');
	assert.ok(fs.existsSync(path.join(cwd, '.orquestra', 'jobs', `${job.id}.json`)), 'the job file stays at the root');
	// Sem a worktree, a pessoa consegue trocar para o branch.
	git(cwd, 'stash', '-u');
	git(cwd, 'switch', job.branch);
});

test('worktree: setup prepares it once; a failing setup stops the job, and resume tries it again', async () => {
	const { cwd, worktreeRoot } = setupRepo();
	fs.writeFileSync(path.join(cwd, '.gitignore'), 'prepared.txt\n');
	git(cwd, 'add', '.gitignore');
	git(cwd, 'commit', '-qm', 'ignore');
	const fail = ['node', '-e', 'process.exit(3)'];
	const ok = ['node', '-e', "require('fs').writeFileSync('prepared.txt','x')"];
	const ctx = context(cwd, [writer()], project(['a.txt=A', 'prepared.txt=x'], { worktree: true, setup: fail }), { worktreeRoot });
	let job = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(job.state, 'needs_human');
	assert.equal(job.reasonCode, 'setup_failed');
	assert.match(job.reason ?? '', /exit 3/);
	assert.equal(job.worktree, undefined, 'not ready yet');

	ctx.project.setup = ok;
	job = await resumeJob(ctx, job.id);
	assert.equal(job.state, 'passed', job.reason);
	assert.equal(worktrees(cwd), 1);
});

test('worktree: files the setup leaves where git sees them stop the job', async () => {
	const { cwd, worktreeRoot } = setupRepo();
	const setup = ['node', '-e', "require('fs').writeFileSync('build.txt','x')"];
	const ctx = context(cwd, [writer()], project(['a.txt=A'], { worktree: true, setup }), { worktreeRoot });
	const job = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(job.reasonCode, 'setup_failed');
	assert.match(job.reason ?? '', /build\.txt/);
});

test('worktree: a plan kept for review holds a worktree, and dropping or archiving takes it away', async () => {
	const { cwd, worktreeRoot } = setupRepo();
	const ctx = context(cwd, [writer()], project(['a.txt=A'], { worktree: true }), { worktreeRoot, confirmPlan: async () => false });
	const job = await createJob(ctx, 'write a');
	await planJob(ctx, job);
	const dir = worktreePath({ cwd, worktreeRoot }, job.id);
	assert.equal(job.worktree, dir);
	assert.equal(worktrees(cwd), 2);
	assert.equal(await removeWorktree(cwd, job), true);
	assert.equal(fs.existsSync(dir), false);
	assert.equal(worktrees(cwd), 1);
	assert.equal(await removeWorktree(cwd, job), false, 'nothing left to remove');
});

test('worktree: archiving copies what the worktree had uncommitted, and waits for a job that is still running', async () => {
	const { cwd, worktreeRoot } = setupRepo();
	const ctx = context(cwd, [writer()], project(['a.txt=A'], { worktree: true }), { worktreeRoot, confirmPlan: async () => false });
	const job = await createJob(ctx, 'write a');
	await planJob(ctx, job);
	const dir = worktreePath({ cwd, worktreeRoot }, job.id);
	fs.writeFileSync(path.join(dir, 'wip.txt'), 'half done\n');
	fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');

	// Outro processo (o terminal) com a tarefa: a worktree não sai debaixo dele.
	const running = acquireLock(cwd, job.id);
	try {
		await assert.rejects(closeJob(ctx, job.id, 'archive'), /already running/);
		await assert.rejects(closeJob(ctx, job.id, 'drop'), /already running/);
	} finally {
		running.release();
	}
	assert.equal(read(dir, 'wip.txt'), 'half done\n', 'the worktree is untouched while the job runs');

	const closed = await closeJob(ctx, job.id, 'archive');
	assert.equal(fs.existsSync(dir), false);
	assert.equal(worktrees(cwd), 1);
	assert.ok(closed.saved?.startsWith(`.orquestra/jobs/archive/${job.id}.runs/`), closed.saved);
	assert.equal(read(cwd, `${closed.saved}/wip.txt`), 'half done\n', 'the copy went to the archive with the job');
	assert.deepEqual(closed.lost, ['.env'], 'a deny-listed file is named, not copied');
	assert.equal(read(cwd, `${closed.saved}/.env`), null);
	assert.ok(fs.existsSync(path.join(cwd, '.orquestra', 'jobs', 'archive', `${job.id}.json`)));
});

test('worktree: an uncommitted project.json still stops a new job', async () => {
	const { cwd, worktreeRoot } = setupRepo();
	fs.mkdirSync(path.join(cwd, '.orquestra'), { recursive: true });
	fs.writeFileSync(path.join(cwd, '.orquestra', 'project.json'), '{"worktree":true}\n');
	const ctx = context(cwd, [writer()], project(['a.txt=A'], { worktree: true }), { worktreeRoot });
	await assert.rejects(createJob(ctx, 'write a'), (err: unknown) => err instanceof DirtyTreeError && /Commit \.orquestra\/project\.json first/.test((err as Error).message));
});
