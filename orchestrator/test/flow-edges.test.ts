// Caminhos do runner que os testes de fase não percorrem: checagem curta, reparo com cota, arquivo
// bloqueado ou commit do worker, planner que edita, provedor que lança erro, teste que trava e retomada.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { stepCommits } from '../src/git';
import { jobsDir, loadJob } from '../src/job';
import { FakeProvider, type FakeScript } from '../src/providers/fake';
import { createJob, DirtyTreeError, resumeJob, runJob } from '../src/runner';
import type { Provider, ProviderId, RunResult, WorkPacket } from '../src/types';
import { context, git, makeRepo, planJson, project, read, step } from './helpers';

const oneStep = planJson([step('1', ['a.txt'])]);
const kinds = (p: FakeProvider, kind: WorkPacket['kind']) => p.calls.filter((c) => c.kind === kind);

/** Provedor feito à mão, para o que o falso não faz: lançar erro ou escrever no modo só leitura. */
function custom(id: ProviderId, run: (packet: WorkPacket) => Promise<RunResult>): Provider & { calls: WorkPacket[] } {
	const calls: WorkPacket[] = [];
	return {
		id,
		calls,
		available: async () => ({ ok: true }),
		run: async (packet) => {
			calls.push(packet);
			return run(packet);
		},
		isQuotaError: () => false,
	};
}

const ok = (output: string): RunResult => ({ exitCode: 0, output, stderr: '', durationMs: 1 });

/** Planeja o passo único e, no passo, escreve o que `write` devolver para a chamada. */
function stepWriter(write: (call: number) => Record<string, string | null>): FakeScript {
	let n = 0;
	return (p) => (p.kind === 'plan' ? { output: oneStep } : p.kind === 'step' ? { files: write(++n) } : {});
}

const checkA = ['node', '-e', "process.exit(require('fs').readFileSync('a.txt','utf8')==='ok'?0:1)"];

test('a failing short check is fixed in place, on top of the edits, with the reason and the diff in the prompt', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: stepWriter((n) => ({ 'a.txt': n === 1 ? 'bad' : 'ok' })) });
	const ctx = context(cwd, [claude], project(['a.txt=ok'], { check: checkA }));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'passed', job.reason);
	const steps = kinds(claude, 'step');
	assert.equal(steps.length, 2);
	assert.match(steps[1].prompt, /the step is not done: short check failed \(exit 1\)/);
	assert.match(steps[1].prompt, /Uncommitted edits of this step:[\s\S]*\+bad/, 'the fix sees the edits of the first call');
	assert.doesNotMatch(steps[1].prompt, /Previous attempt failed/, 'nothing was discarded');
	assert.equal(job.steps[0].attempts, 0, 'the fix is part of the same attempt');
	assert.match(job.events.map((e) => e.note).join('\n'), /step 1 committed \S+ after fixing in place/);
	const commits = await stepCommits(cwd, job.branch, job.baseCommit, job.id);
	assert.equal(commits.length, 1, 'the rejected attempt is never committed');
	assert.equal(read(cwd, 'a.txt'), 'ok');
});

test('a short check that prints a giant line keeps the reason and the prompt short', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: stepWriter(() => ({ 'a.txt': 'bad' })) });
	const check = ['node', '-e', "console.log('x'.repeat(100000)); console.log('a.txt is wrong'); process.exitCode = 1"];
	const ctx = context(cwd, [claude], project([], { check }));
	const job = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(job.state, 'needs_human');
	assert.match(job.reason ?? '', /short check failed \(exit 1\): x+… \| a\.txt is wrong/);
	assert.ok((job.reason ?? '').length < 1000, `${job.reason?.length} characters`);
	for (const call of kinds(claude, 'step')) assert.ok(call.estimatedTokens < 1500, `${call.estimatedTokens} tokens`);
});

test('a calibration file that cannot be written does not stop the job', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: stepWriter(() => ({ 'a.txt': 'ok' })) });
	// Um arquivo no lugar da pasta: criar a pasta da calibração falha sempre.
	const blocked = path.join(cwd, '..', `${path.basename(cwd)}-blocked`);
	fs.writeFileSync(blocked, '');
	const ctx = context(cwd, [claude], project(['a.txt=ok']), { calibrationPath: path.join(blocked, 'calibration.json') });
	const job = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(job.state, 'passed', job.reason);
	assert.equal(job.calibrationRecorded, true);
	assert.equal(loadJob(cwd, job.id).state, 'passed');
});

test('quota during the fix in place pauses the job and leaves a clean tree', async () => {
	const cwd = makeRepo();
	let n = 0;
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => (p.kind === 'plan' ? { output: oneStep } : ++n === 1 ? { files: { 'a.txt': 'bad' }, usage: { inputTokens: 50, outputTokens: 5 } } : { quota: true, usage: { inputTokens: 7, outputTokens: 1 } }),
	});
	const ctx = context(cwd, [claude], project(['a.txt=ok'], { check: checkA }));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'blocked_quota', job.reason);
	assert.equal(kinds(claude, 'step').length, 2);
	assert.equal(job.steps[0].status, 'pending');
	assert.equal(job.budget.discardedInputTokens, 57, 'the call and its fix both went to waste');
	assert.equal(read(cwd, 'a.txt'), null);
	assert.equal(git(cwd, 'status', '--porcelain'), '');
});

test('a short check that keeps failing stops for a person with a clean tree', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: stepWriter(() => ({ 'a.txt': 'bad' })) });
	const ctx = context(cwd, [claude], project(['a.txt=ok'], { check: checkA }));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'needs_human');
	assert.match(job.reason ?? '', /step 1 failed 2 times: short check failed/);
	assert.equal(read(cwd, 'a.txt'), null, 'the new file from the failed attempt is removed');
	assert.equal(git(cwd, 'status', '--porcelain'), '');
	assert.equal(job.lastTest, undefined, 'the project test never ran');
});

test('a worker that changes nothing is a task failure, retried once and then stopped', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: stepWriter(() => ({})) });
	const ctx = context(cwd, [claude], project(['a.txt=ok']));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'needs_human');
	assert.match(job.reason ?? '', /worker changed no files/);
	assert.equal(kinds(claude, 'step').length, 2);
});

test('a step with no listed files may write any file that is not denied', async () => {
	const cwd = makeRepo();
	const plan = planJson([step('1', [])]);
	const claude = new FakeProvider({ id: 'claude', script: (p) => (p.kind === 'plan' ? { output: plan } : { files: { 'src/any.txt': 'x' } }) });
	const ctx = context(cwd, [claude], project(['src/any.txt=x']));

	const job = await runJob(ctx, await createJob(ctx, 'anything'));

	assert.equal(job.state, 'passed', job.reason);
	assert.equal(kinds(claude, 'step')[0].path, 'full', 'a step without files never takes the cheap path');
});

test('a provider that throws is a task failure, and its error is kept with the failed runs', async () => {
	const cwd = makeRepo();
	const claude = custom('claude', async (p) => {
		if (p.kind === 'plan') return ok(oneStep);
		throw new Error('boom from the adapter');
	});
	const ctx = context(cwd, [claude], project(['a.txt=ok']));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'needs_human');
	assert.match(job.reason ?? '', /worker failed: boom from the adapter/);
	const runs = path.join(jobsDir(cwd), `${job.id}.runs`);
	const saved = fs.readdirSync(runs);
	assert.equal(saved.length, 2, 'one raw file per failed call');
	assert.ok(saved.every((n) => /^\d{3}-claude-step-1\.txt$/.test(n)), saved.join(', '));
	assert.match(fs.readFileSync(path.join(runs, saved[0]), 'utf8'), /error: boom from the adapter/);
	assert.equal(job.budget.calls, 3, 'the plan and the two attempts are counted');
});

test('a planner that edits files in read-only mode stops before any branch, and its edits stay for review', async () => {
	const cwd = makeRepo();
	const claude = custom('claude', async (p) => {
		fs.writeFileSync(path.join(p.cwd, 'sneaky.txt'), 'planner wrote this');
		return ok(oneStep);
	});
	const ctx = context(cwd, [claude], project(['a.txt=ok']));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'needs_human');
	assert.match(job.reason ?? '', /files changed while the planner was reading \(sneaky\.txt\); the planner cannot write, so they are probably yours/);
	assert.equal(read(cwd, 'sneaky.txt'), 'planner wrote this', 'nothing on the person\'s branch is reverted');
	assert.equal(git(cwd, 'branch', '--list', 'orquestra/*'), '');
	assert.equal(job.plan, undefined);
});

test('a quota hit while planning moves the plan to the other model', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: () => ({ quota: true }) });
	const codex = new FakeProvider({ id: 'codex', script: (p) => (p.kind === 'plan' ? { output: oneStep } : { files: { 'a.txt': 'ok' } }) });
	const ctx = context(cwd, [claude, codex], project(['a.txt=ok']));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'passed', job.reason);
	assert.equal(kinds(claude, 'plan').length, 1);
	assert.equal(kinds(codex, 'plan').length, 1);
	assert.equal(job.planAttempts, 0, 'quota is not an invalid plan');
	assert.ok(job.quota.claude);
	assert.equal(job.steps[0].provider, 'codex');
	assert.ok(job.timing.quotaWaitMs >= 0 && job.timing.quotaSince === undefined, 'the quota wait is closed');
});

test('with no model installed the job stops for a person instead of waiting for quota', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: () => ({}), unavailable: 'claude not found' });
	const codex = new FakeProvider({ id: 'codex', script: () => ({}), unavailable: 'codex not logged in' });
	const ctx = context(cwd, [claude, codex], project(['a.txt=ok']));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'needs_human');
	assert.match(job.reason ?? '', /no provider available: claude: claude not found; codex: codex not logged in/);
	assert.equal(claude.calls.length + codex.calls.length, 0);
});

test('a quota hit during a repair hands the repair to the other model', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => (p.kind === 'plan' ? { output: oneStep } : p.kind === 'step' ? { files: { 'a.txt': 'broken' } } : { files: { 'a.txt': 'half' }, quota: true }),
	});
	const codex = new FakeProvider({ id: 'codex', script: () => ({ files: { 'a.txt': 'fixed' } }) });
	const ctx = context(cwd, [claude, codex], project(['a.txt=fixed']));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'passed', job.reason);
	assert.equal(job.repairCycles, 1);
	assert.equal(kinds(claude, 'repair').length, 1);
	assert.equal(kinds(codex, 'repair').length, 1);
	assert.ok(job.quota.claude);
	const commits = await stepCommits(cwd, job.branch, job.baseCommit, job.id);
	assert.deepEqual(commits.map((c) => c.stepId), ['1', 'repair-1']);
	// A saída do verify.js não diz nomes de teste num formato conhecido: o assunto cita o comando.
	assert.equal(git(cwd, 'log', '-1', '--format=%s'), 'Repair 1: fix `node verify.js a.txt=fixed` (exit 1)');
	assert.equal(job.flaggedRepairs, undefined, 'the repair rewrote a line in an ordinary file');
});

test('a repair that touches a denied file is discarded and stops the job', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => (p.kind === 'plan' ? { output: oneStep } : p.kind === 'step' ? { files: { 'a.txt': 'broken' } } : { files: { 'a.txt': 'fixed', '.env': 'SECRET=1' } }),
	});
	const ctx = context(cwd, [claude], project(['a.txt=fixed']));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'needs_human');
	assert.match(job.reason ?? '', /repair 1 touched denied files \(\.env\); changes discarded/);
	assert.equal(read(cwd, '.env'), null);
	assert.equal(read(cwd, 'a.txt'), 'broken', 'the repair edit is dropped too');
	assert.equal(git(cwd, 'status', '--porcelain'), '');
});

test('a repair that commits by itself stops the job', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => (p.kind === 'plan' ? { output: oneStep } : p.kind === 'step' ? { files: { 'a.txt': 'broken' } } : { files: { 'a.txt': 'fixed' }, commit: true }),
	});
	const ctx = context(cwd, [claude], project(['a.txt=fixed']));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'needs_human');
	assert.match(job.reason ?? '', /a commit appeared on .* that the orchestrator did not create \(repair 1, claude\)/);
});

test('repairs that change nothing use up the cycles without rerunning the test', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => (p.kind === 'plan' ? { output: oneStep } : p.kind === 'step' ? { files: { 'a.txt': 'broken' } } : {}),
	});
	const ctx = context(cwd, [claude], project(['a.txt=fixed']));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'needs_human');
	assert.equal(job.repairCycles, 2);
	assert.equal(job.events.filter((e) => /produced no usable change: no files changed/.test(e.note ?? '')).length, 2);
	assert.equal(kinds(claude, 'repair').length, 2);
	const commits = await stepCommits(cwd, job.branch, job.baseCommit, job.id);
	assert.deepEqual(commits.map((c) => c.stepId), ['1'], 'no repair commit');
});

test('maxRepairCycles 0 stops at the first red test without a repair call', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: stepWriter(() => ({ 'a.txt': 'broken' })) });
	const ctx = context(cwd, [claude], project(['a.txt=fixed'], { maxRepairCycles: 0 }));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'needs_human');
	assert.match(job.reason ?? '', /after 0 repair cycle/);
	assert.equal(kinds(claude, 'repair').length, 0);
});

test('a test that hangs is killed at testTimeoutSec and counts as a failure', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: stepWriter(() => ({ 'a.txt': 'ok' })) });
	const ctx = context(cwd, [claude], project([], { test: ['node', '-e', 'setTimeout(() => {}, 60000)'], testTimeoutSec: 1, maxRepairCycles: 0 }));

	const started = Date.now();
	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.ok(Date.now() - started < 20_000, 'the hung test does not hold the job');
	assert.equal(job.state, 'needs_human');
	assert.equal(job.lastTest?.timedOut, true);
	assert.equal(job.lastTest?.exitCode, null);
	assert.equal(job.lastTest?.passed, false);
	assert.match(job.lastTest?.tail ?? '', /test timed out after 1s/);
});

test('resume refuses leftovers on the job branch unless --discard, which drops them and continues', async () => {
	const cwd = makeRepo();
	let quota = true;
	const claude = new FakeProvider({ id: 'claude', script: (p) => (p.kind === 'plan' ? { output: oneStep } : quota ? { quota: true } : { files: { 'a.txt': 'ok' } }) });
	const ctx = context(cwd, [claude], project(['a.txt=ok']));
	const first = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(first.state, 'blocked_quota');
	assert.equal(git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), first.branch);

	// O que um passo interrompido à força deixaria para trás.
	fs.writeFileSync(path.join(cwd, 'a.txt'), 'half-done');
	quota = false;
	await assert.rejects(resumeJob(ctx, first.id), (err: unknown) => err instanceof DirtyTreeError && /--discard/.test(err.message));
	assert.equal(read(cwd, 'a.txt'), 'half-done', 'without --discard nothing is touched');

	const job = await resumeJob(ctx, first.id, { discard: true });
	assert.equal(job.state, 'passed', job.reason);
	assert.ok(job.events.some((e) => /discarded leftover changes: a\.txt/.test(e.note ?? '')));
	assert.equal(read(cwd, 'a.txt'), 'ok');
});

test('a dirty tree before planning is refused, and nothing is planned', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: () => ({ output: oneStep }) });
	const ctx = context(cwd, [claude], project(['a.txt=ok']), { confirmPlan: async () => false });
	const job = await createJob(ctx, 'write a');
	fs.writeFileSync(path.join(cwd, 'mine.txt'), 'work in progress');

	await assert.rejects(runJob(ctx, job), (err: unknown) => err instanceof DirtyTreeError && /mine\.txt/.test(err.message));
	assert.equal(claude.calls.length, 0);
});

test('resuming a job that already passed calls no model and runs no test', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: stepWriter(() => ({ 'a.txt': 'ok' })) });
	const ctx = context(cwd, [claude], project(['a.txt=ok']));
	const done = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(done.state, 'passed');
	const calls = claude.calls.length;
	const testedAt = done.lastTest?.at;

	const again = await resumeJob(ctx, done.id);

	assert.equal(again.state, 'passed');
	assert.equal(claude.calls.length, calls);
	assert.equal(loadJob(cwd, done.id).lastTest?.at, testedAt);
});

test('an invalid plan with a path outside the repository is rejected and retried with the reason', async () => {
	const cwd = makeRepo();
	let n = 0;
	const bad = planJson([step('1', ['../outside.txt'])]);
	const claude = new FakeProvider({ id: 'claude', script: (p) => (p.kind === 'plan' ? { output: ++n === 1 ? bad : oneStep } : { files: { 'a.txt': 'ok' } }) });
	const ctx = context(cwd, [claude], project(['a.txt=ok']));

	const job = await runJob(ctx, await createJob(ctx, 'write a'));

	assert.equal(job.state, 'passed', job.reason);
	assert.equal(job.planAttempts, 1);
	assert.match(kinds(claude, 'plan')[1].prompt, /Your previous answer was rejected: .*path outside the repository/);
});

test('a quota hit during a repair with no other model pauses the job in blocked_quota, and resume finishes the repair', async () => {
	const cwd = makeRepo();
	let quota = true;
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => (p.kind === 'plan' ? { output: oneStep } : p.kind === 'step' ? { files: { 'a.txt': 'broken' } } : quota ? { quota: true } : { files: { 'a.txt': 'fixed' } }),
	});
	const ctx = context(cwd, [claude], project(['a.txt=fixed']));

	const first = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(first.state, 'blocked_quota');
	assert.match(first.reason ?? '', /claude: quota/);
	assert.equal(first.repairCycles, 0, 'a repair stopped by quota does not use up a cycle');

	quota = false;
	const job = await resumeJob(ctx, first.id);
	assert.equal(job.state, 'passed', job.reason);
	assert.equal(job.repairCycles, 1);
});
