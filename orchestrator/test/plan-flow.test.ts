// A conversa sobre o plano e as paradas com motivo: perguntas, novo plano, passo pulado, turnos, modelos,
// teste na base, lock da árvore, checkout trocado no meio, cópia do que é descartado e base do PR.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { gitPath } from '../src/git';
import { archiveDir, archiveJob, dropJob, listJobs, loadJob, saveJob } from '../src/job';
import { prBase, prBody } from '../src/pr';
import { FakeProvider, type FakeScript } from '../src/providers/fake';
import { stepTurns } from '../src/router';
import { createJob, lockRepository, planJob, replanJob, resumeJob, runJob, skipStep } from '../src/runner';
import { formatStatus } from '../src/status';
import { context, git, makeRepo, planJson, project, read, step } from './helpers';

const stepCalls = (p: FakeProvider) => p.calls.filter((c) => c.kind === 'step');
const planCalls = (p: FakeProvider) => p.calls.filter((c) => c.kind === 'plan');

test('a vague request gets questions instead of a plan; the answers go back to the planner and a plan comes out', async () => {
	const cwd = makeRepo();
	const plan = planJson([step('1', ['a.txt'])]);
	const claude = new FakeProvider({
		id: 'claude',
		script: (p, n) => (p.kind !== 'plan' ? { files: { 'a.txt': 'A' } } : n === 1 ? { output: JSON.stringify({ questions: ['Which file?', 'Which tone?'] }) } : { output: plan }),
	});
	const ctx = context(cwd, [claude], project(['a.txt=A']), { confirmPlan: async () => false });

	let job = await createJob(ctx, 'update the docs');
	await planJob(ctx, job);
	assert.equal(job.state, 'needs_human');
	assert.equal(job.reasonCode, 'questions');
	assert.deepEqual(job.questions, ['Which file?', 'Which tone?']);
	assert.equal(job.plan, undefined);
	assert.equal(job.baselineTest, undefined, 'no base test before there is a plan');

	job = await replanJob(ctx, job.id, 'a.txt\nformal');
	assert.equal(job.state, 'planning', job.reason);
	assert.equal(job.reasonCode, undefined);
	assert.equal(job.questions, undefined);
	assert.equal(job.plan?.steps.length, 1);
	const prompt = planCalls(claude)[1].prompt;
	assert.match(prompt, /You asked:\n- Which file\?\n- Which tone\?/);
	assert.match(prompt, /The person said:\n- a\.txt\n {2}formal/);
	assert.deepEqual(job.dialog?.map((d) => d.from), ['planner', 'person']);
	assert.equal(job.baselineTest?.passed, false, 'the base test runs once there is a plan, and it fails before the edit');
	assert.equal(git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'nothing was edited');
});

test('resuming without answering lets the planner go on with its best assumptions', async () => {
	const cwd = makeRepo();
	const plan = planJson([step('1', ['a.txt'])]);
	const claude = new FakeProvider({
		id: 'claude',
		script: (p, n) => (p.kind !== 'plan' ? { files: { 'a.txt': 'A' } } : n === 1 ? { output: '{"questions":["Which file?"]}' } : { output: plan }),
	});
	const ctx = context(cwd, [claude], project(['a.txt=A']));
	const asked = await runJob(ctx, await createJob(ctx, 'x'));
	assert.equal(asked.reasonCode, 'questions');
	const job = await resumeJob(ctx, asked.id);
	assert.equal(job.state, 'passed', job.reason);
	assert.match(planCalls(claude)[1].prompt, /No answer\. Plan with your best assumptions/);
});

test('asking for changes replans from the previous plan; once editing started the plan is fixed', async () => {
	const cwd = makeRepo();
	const first = planJson([step('1', ['a.txt']), step('2', ['b.txt'])], 'write a and b');
	const second = planJson([step('1', ['a.txt'])], 'write a only');
	const claude = new FakeProvider({ id: 'claude', script: (p, n) => (p.kind === 'plan' ? { output: n === 1 ? first : second } : { files: { 'a.txt': 'A' } }) });
	const ctx = context(cwd, [claude], project(['a.txt=A']), { confirmPlan: async () => false });

	let job = await runJob(ctx, await createJob(ctx, 'write files'));
	assert.equal(job.steps.length, 2);
	job = await replanJob(ctx, job.id, 'drop step 2');
	assert.equal(job.plan?.goal, 'write a only');
	assert.equal(job.steps.length, 1);
	assert.equal(job.previousPlan?.goal, 'write a and b');
	const prompt = planCalls(claude)[1].prompt;
	assert.match(prompt, /Your previous plan, which the person asked to change:\nGoal: write a and b\n1\. Step 1 \[a\.txt\]\n2\. Step 2 \[b\.txt\]/);
	assert.match(prompt, /The person said:\n- drop step 2/);
	assert.equal(planCalls(claude).length, 2);

	job = await resumeJob({ ...ctx, confirmPlan: async () => true }, job.id);
	assert.equal(job.state, 'passed', job.reason);
	await assert.rejects(replanJob(ctx, job.id, 'one more change'), /already started editing/);
	await assert.rejects(replanJob(ctx, job.id, '   '), /Say what to change/);
});

test('a step can leave the plan before confirmation and be skipped after it; a committed step cannot', async () => {
	const cwd = makeRepo();
	const plan = planJson([step('1', ['a.txt']), step('2', ['b.txt']), step('3', ['c.txt']), step('4', ['d.txt'])]);
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => {
			if (p.kind === 'plan') return { output: plan };
			if (p.step?.id === '2') return { exitCode: 1, stderr: 'boom' };
			return { files: p.step?.id === '1' ? { 'a.txt': 'A' } : { 'c.txt': 'C' } };
		},
	});
	const ctx = context(cwd, [claude], project(['a.txt=A', 'c.txt=C']), { confirmPlan: async () => false });

	const planned = await runJob(ctx, await createJob(ctx, 'x'));
	skipStep(planned, '4');
	assert.deepEqual(planned.steps.map((s) => s.id), ['1', '2', '3']);
	assert.deepEqual(planned.plan?.steps.map((s) => s.id), ['1', '2', '3'], 'the plan and the steps stay in step');
	saveJob(cwd, planned, new Date());

	const stopped = await resumeJob({ ...ctx, confirmPlan: async () => true }, planned.id);
	assert.equal(stopped.state, 'needs_human');
	assert.equal(stopped.reasonCode, 'worker_failed');
	assert.equal(stopped.reasonStep, '2');
	assert.throws(() => skipStep(stopped, '1'), /already committed/);
	assert.throws(() => skipStep(stopped, '9'), /has no step 9/);

	const job = await resumeJob(ctx, stopped.id, { skip: '2' });
	assert.equal(job.state, 'passed', job.reason);
	assert.deepEqual(job.steps.map((s) => s.status), ['done', 'skipped', 'done']);
	assert.equal(stepCalls(claude).filter((c) => c.step?.id === '2').length, 2, 'the skipped step never ran again');
	assert.match(formatStatus(job, new Date()), /\[-\] 2\. Step 2 \(skipped, claude/);
	assert.match(prBody(job), /- ~~Step 2~~ \(skipped\)/);
	const cal = JSON.parse(fs.readFileSync(ctx.calibrationPath as string, 'utf8')) as { bands: Record<string, { attempts: number }> };
	assert.equal(cal.bands['0.8'].attempts, 2, 'a skipped step does not count in the calibration');

	const single = loadJob(cwd, job.id);
	single.steps = single.steps.slice(0, 1);
	single.steps[0].status = 'pending';
	assert.throws(() => skipStep(single, '1'), /the last one left; archive the job instead/);
});

test('a step that runs out of turns gets twice the turns, and the hit is kept across a resume', async () => {
	const cwd = makeRepo();
	const plan = planJson([step('1', ['a.txt'], { confidence: 0.5 })]);
	let n = 0;
	// Quatro chamadas sem turnos: cada tentativa é a chamada e a correção no lugar, que também acaba sem turnos.
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => (p.kind === 'plan' ? { output: plan } : ++n <= 4 ? { hitTurnLimit: true, files: { 'a.txt': 'half' }, usage: { inputTokens: 100, outputTokens: 10 } } : { files: { 'a.txt': 'A' } }),
	});
	const ctx = context(cwd, [claude], project(['a.txt=A']));

	const stopped = await runJob(ctx, await createJob(ctx, 'x'));
	assert.equal(stopped.state, 'needs_human');
	assert.equal(stopped.reasonCode, 'max_turns');
	assert.equal(stopped.reasonStep, '1');
	assert.match(stopped.reason ?? '', /it used all 20 turns; the next attempt gets 40/);
	assert.match(stepCalls(claude)[1].prompt, /the step is not done: you ran out of turns before finishing it/);
	assert.match(stepCalls(claude)[2].prompt, /Previous attempt failed: you ran out of turns \(10\) before finishing/);
	assert.equal(stopped.budget.discardedInputTokens, 400, 'both attempts, with their fixes, went to waste');
	assert.equal(read(cwd, 'a.txt'), null, 'the half edit was discarded');

	const job = await resumeJob(ctx, stopped.id);
	assert.equal(job.state, 'passed', job.reason);
	assert.deepEqual(stepCalls(claude).map((c) => c.maxTurns), [10, 10, 20, 20, 40]);
	assert.equal(job.steps[0].turnLimitHits, 2);
});

test('a step out of turns with edits in the tree is finished in place, without starting over', async () => {
	const cwd = makeRepo();
	const plan = planJson([step('1', ['a.txt'], { confidence: 0.5 })]);
	let n = 0;
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => (p.kind === 'plan' ? { output: plan } : ++n === 1 ? { hitTurnLimit: true, turns: 11, files: { 'a.txt': 'half' } } : { turns: 3, files: { 'a.txt': 'A' } }),
	});
	const ctx = context(cwd, [claude], project(['a.txt=A']));

	const job = await runJob(ctx, await createJob(ctx, 'x'));
	assert.equal(job.state, 'passed', job.reason);
	const calls = stepCalls(claude);
	assert.equal(calls.length, 2);
	assert.match(calls[1].prompt, /Uncommitted edits of this step:[\s\S]*\+half/);
	assert.deepEqual(calls.map((c) => c.maxTurns), [10, 10], 'the fix gets the turns of the step, not twice them');
	assert.equal(job.steps[0].attempts, 0);
	assert.equal(job.steps[0].turnLimitHits, undefined, 'the attempt did not fail');
	assert.equal(job.steps[0].turns, 14, 'the turns of both calls');
	assert.equal(job.budget.discardedInputTokens, undefined);
	const cal = JSON.parse(fs.readFileSync(ctx.calibrationPath as string, 'utf8')) as { turns: Record<string, number[]> };
	assert.deepEqual(cal.turns.full, [14], 'what the step really took goes to the calibration');
});

test('turns grow with the files of the step and its references, and never pass the ceiling', () => {
	const files = (n: number) => Array.from({ length: n }, (_, i) => `f${i}.ts`);
	assert.equal(stepTurns('cheap', { files: files(1) }), 6);
	assert.equal(stepTurns('cheap', { files: files(3) }), 8);
	assert.equal(stepTurns('full', { files: files(6) }), 18);
	assert.equal(stepTurns('full', { files: files(2), context: files(4) }), 14);
	assert.equal(stepTurns('full', { files: files(2), context: files(9) }), 15, 'references add at most five');
	assert.equal(stepTurns('full', { files: files(1), turnLimitHits: 1 }), 20);
	assert.equal(stepTurns('full', { files: files(12), turnLimitHits: 5 }), 40);
});

test('each path can use its own model, and the step keeps the model that ran it', async () => {
	const cwd = makeRepo();
	const plan = planJson([step('1', ['a.txt']), step('2', ['b.txt'], { risk: 'high' })]);
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => (p.kind === 'plan' ? { output: plan } : p.step?.id === '1' ? { files: { 'a.txt': 'A' } } : { files: { 'b.txt': 'B' }, model: 'claude-sonnet-5-5' }),
	});
	const ctx = context(cwd, [claude], project(['a.txt=A', 'b.txt=B'], { models: { claude: { plan: 'opus', cheap: 'haiku' } } }));
	const job = await runJob(ctx, await createJob(ctx, 'x'));
	assert.equal(job.state, 'passed', job.reason);
	assert.deepEqual(claude.calls.map((c) => [c.kind, c.path, c.model]), [['plan', 'plan', 'opus'], ['step', 'cheap', 'haiku'], ['step', 'full', undefined]]);
	assert.equal(job.steps[0].model, 'haiku', 'the configured model when the CLI does not say');
	assert.equal(job.steps[1].model, 'claude-sonnet-5-5', 'the model the CLI reported');
});

test('the worker summary goes to the step, the commit body and the PR; a long title is kept whole', async () => {
	const cwd = makeRepo();
	const title = `Write a ${'very '.repeat(50)}careful text into a.txt`;
	const plan = planJson([step('1', ['a.txt'], { title })]);
	const claude = new FakeProvider({ id: 'claude', script: (p) => (p.kind === 'plan' ? { output: plan } : { files: { 'a.txt': 'A' }, output: '- Wrote A into a.txt.\nMore lines' }) });
	const logs: string[] = [];
	const ctx = context(cwd, [claude], project(['a.txt=A']), { log: (m) => logs.push(m) });
	const job = await runJob(ctx, await createJob(ctx, 'x'));
	assert.equal(job.state, 'passed', job.reason);
	assert.equal(job.steps[0].title, title.replace(/\s+/g, ' '), 'no cut at 200 characters');
	assert.equal(job.steps[0].summary, 'Wrote A into a.txt.');
	const subject = git(cwd, 'log', '-1', '--format=%s');
	assert.ok(subject.length <= 72 && subject.endsWith('…'), subject);
	const body = git(cwd, 'log', '-1', '--format=%b');
	assert.ok(body.includes(title.replace(/\s+/g, ' ')), 'the whole title is in the body');
	assert.ok(body.includes('Wrote A into a.txt.'));
	assert.match(body, /Orquestra-Step: 1$/, 'the trailers stay last');
	assert.match(prBody(job), /\(claude\): Wrote A into a\.txt\./);
	assert.ok(logs.some((l) => /^Step 1 \(1\/1\) /.test(l)), 'the log says which step of how many');
});

test('the adapter progress reaches the log, indented under the step', async () => {
	const cwd = makeRepo();
	const plan = planJson([step('1', ['a.txt'])]);
	const claude = new FakeProvider({ id: 'claude', script: (p) => (p.kind === 'plan' ? { output: plan } : { files: { 'a.txt': 'A' }, progress: ['turn 1/4 · Edit a.txt'] }) });
	const logs: string[] = [];
	const ctx = context(cwd, [claude], project(['a.txt=A']), { log: (m) => logs.push(m) });
	await runJob(ctx, await createJob(ctx, 'x'));
	assert.ok(logs.includes('  turn 1/4 · Edit a.txt'), logs.join('\n'));
});

test('the base test runs once after planning; a test that leaves files behind stops the job before any edit', async () => {
	const cwd = makeRepo();
	const plan = planJson([step('1', ['a.txt'])]);
	const claude = new FakeProvider({ id: 'claude', script: (p) => (p.kind === 'plan' ? { output: plan } : { files: { 'a.txt': 'A' } }) });

	const green = context(cwd, [claude], project([]));
	const passed = await runJob(green, await createJob(green, 'x'));
	assert.equal(passed.baselineTest?.passed, true);
	assert.equal(passed.state, 'passed', passed.reason);
	git(cwd, 'switch', '--quiet', 'main');

	const off = context(cwd, [claude], project([], { baselineTest: false }));
	const quiet = await runJob(off, await createJob(off, 'y'));
	assert.equal(quiet.baselineTest, undefined, 'baselineTest: false skips it');
	git(cwd, 'switch', '--quiet', 'main');

	const writes = context(cwd, [claude], project([], { test: ['node', '-e', "require('fs').writeFileSync('coverage.txt', 'x')"] }));
	const stopped = await runJob(writes, await createJob(writes, 'z'));
	assert.deepEqual(stopped.baselineTest?.leftovers, ['coverage.txt']);
	assert.equal(stopped.state, 'needs_human');
	assert.equal(stopped.reasonCode, 'test_dirty');
	assert.match(stopped.reason ?? '', /files appeared in the working tree while the base test ran \(coverage\.txt\): if the test writes them, add them to \.gitignore/);
	assert.equal(git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'no branch was created');

	fs.appendFileSync(await gitPath(cwd, 'info/exclude'), 'coverage.txt\n');
	const job = await resumeJob(writes, stopped.id);
	assert.equal(job.state, 'passed', job.reason);
});

test('a checkout moved during a step stops the job and discards nothing', async () => {
	const cwd = makeRepo();
	const plan = planJson([step('1', ['a.txt'])]);
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => (p.kind === 'plan' ? { output: plan } : { files: { 'a.txt': 'A' }, during: (packet) => git(packet.cwd, 'switch', '--quiet', 'main') }),
	});
	const ctx = context(cwd, [claude], project(['a.txt=A']));
	const job = await runJob(ctx, await createJob(ctx, 'x'));
	assert.equal(job.state, 'needs_human');
	assert.equal(job.reasonCode, 'checkout_changed');
	assert.equal(job.reasonStep, '1');
	assert.match(job.reason ?? '', /the checkout moved from orquestra\/\S+ to main while the model was working; nothing was discarded/);
	assert.doesNotMatch(job.reason ?? '', /commit appeared/);
	assert.equal(read(cwd, 'a.txt'), 'A', 'the edit is still in the working tree');
});

test('what is discarded is copied first, so a file saved by the person during a step survives; denied files are moved, not copied', async () => {
	const cwd = makeRepo();
	const plan = planJson([step('1', ['a.txt'])]);
	let n = 0;
	const script: FakeScript = (p) => {
		if (p.kind === 'plan') return { output: plan };
		// Primeira tentativa: a pessoa salva notes.txt e um .env no meio do passo.
		if (++n === 1) return { files: { 'a.txt': 'A' }, during: (packet) => { fs.writeFileSync(path.join(packet.cwd, 'notes.txt'), 'mine'); } };
		return { files: { 'a.txt': 'A' } };
	};
	const claude = new FakeProvider({ id: 'claude', script });
	const ctx = context(cwd, [claude], project(['a.txt=A']));
	const job = await runJob(ctx, await createJob(ctx, 'x'));
	assert.equal(job.state, 'passed', job.reason);
	assert.equal(read(cwd, 'notes.txt'), null, 'the file outside the step went back to the commit');
	assert.equal(stepCalls(claude).length, 1, 'the work inside the step was kept');
	const runs = path.join(cwd, '.orquestra', 'jobs', `${job.id}.runs`);
	const [copy] = fs.readdirSync(runs).filter((d) => d.startsWith('discarded-'));
	assert.match(copy, /^discarded-\d{3}-outside-1$/);
	assert.equal(fs.readFileSync(path.join(runs, copy, 'notes.txt'), 'utf8'), 'mine');
	assert.equal(fs.existsSync(path.join(runs, copy, 'a.txt')), false, 'only what was reverted is copied');

	const cwd2 = makeRepo();
	const sneaky = new FakeProvider({ id: 'claude', script: (p) => (p.kind === 'plan' ? { output: plan } : { files: { 'a.txt': 'A', 'conf/.env': 'SECRET=1' } }) });
	const ctx2 = context(cwd2, [sneaky], project(['a.txt=A']));
	const denied = await runJob(ctx2, await createJob(ctx2, 'x'));
	assert.equal(denied.reasonCode, 'denied_files');
	const runs2 = path.join(cwd2, '.orquestra', 'jobs', `${denied.id}.runs`);
	const [copy2] = fs.readdirSync(runs2).filter((d) => d.startsWith('discarded-'));
	assert.equal(fs.existsSync(path.join(cwd2, 'conf', '.env')), false, 'a secret never gets a second copy');
	assert.equal(fs.readFileSync(path.join(runs2, copy2, 'conf', '.env'), 'utf8'), 'SECRET=1', 'but is not deleted for good');
	assert.equal(fs.existsSync(path.join(runs2, copy2, 'a.txt')), true);
});

test('one job at a time in the working tree: a live owner of the repository lock is refused, a dead one is taken over', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: () => ({ output: planJson([step('1', ['a.txt'])]) }) });
	const ctx = context(cwd, [claude], project([]));
	const file = await gitPath(cwd, 'orquestra.lock');
	assert.ok(file.includes(`${path.sep}.git${path.sep}`), 'the lock lives in the git directory, outside the tree');

	const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)', 'orquestra-test-owner']);
	try {
		fs.writeFileSync(file, `${other.pid} 20261126-abc123\n`);
		await assert.rejects(createJob(ctx, 'x'), new RegExp(`Another orquestra command \\(20261126-abc123\\) is using this repository in process ${other.pid}`));
		assert.equal(fs.existsSync(path.join(cwd, '.orquestra', 'jobs')), false, 'nothing was created');
	} finally {
		other.kill();
	}
	await new Promise((resolve) => other.on('exit', resolve));
	const job = await createJob(ctx, 'x');
	assert.ok(job.id, 'a lock left by a dead process is taken over');
	assert.equal(fs.existsSync(file), false, 'and released afterwards');

	// Dentro do mesmo processo, o lock é reentrante: o `run` da CLI segura e o runner pega de novo.
	const held = await lockRepository(cwd, 'outer');
	const inner = await lockRepository(cwd, 'inner');
	inner.release();
	assert.equal(fs.existsSync(file), true, 'the outer hold keeps the file');
	held.release();
	assert.equal(fs.existsSync(file), false);
});

test('a job whose branch was deleted after commits stops instead of redoing the steps quietly', async () => {
	const cwd = makeRepo();
	const plan = planJson([step('1', ['a.txt']), step('2', ['b.txt'])]);
	const claude = new FakeProvider({ id: 'claude', script: (p) => (p.kind === 'plan' ? { output: plan } : p.step?.id === '1' ? { files: { 'a.txt': 'A' } } : { exitCode: 1, stderr: 'boom' }) });
	const ctx = context(cwd, [claude], project(['a.txt=A', 'b.txt=B']));
	const stopped = await runJob(ctx, await createJob(ctx, 'x'));
	assert.equal(stopped.reasonCode, 'worker_failed');
	git(cwd, 'switch', '--quiet', 'main');
	git(cwd, 'branch', '--quiet', '-D', stopped.branch);

	const calls = claude.calls.length;
	const job = await resumeJob(ctx, stopped.id);
	assert.equal(job.state, 'needs_human');
	assert.equal(job.reasonCode, 'branch_missing');
	assert.match(job.reason ?? '', /no longer exists, but step\(s\) 1 were committed on it/);
	assert.equal(claude.calls.length, calls, 'no model was called');
	assert.equal(git(cwd, 'branch', '--list', stopped.branch), '', 'the branch was not recreated');
});

test('the PR goes to baseBranch only when the job starts from something already in it', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: () => ({ output: planJson([step('1', ['a.txt'])]) }) });
	const ctx = context(cwd, [claude], project([]));

	const onMain = await createJob(ctx, 'a');
	assert.deepEqual([onMain.startBranch, onMain.prBase], ['main', 'main']);

	git(cwd, 'switch', '--quiet', '-c', 'fresh');
	const fresh = await createJob(ctx, 'b');
	assert.deepEqual([fresh.startBranch, fresh.prBase], ['fresh', 'main'], 'a branch with nothing new yet still targets main');

	git(cwd, 'switch', '--quiet', '-c', 'feat');
	fs.writeFileSync(path.join(cwd, 'feat.txt'), 'f');
	git(cwd, 'add', 'feat.txt');
	git(cwd, 'commit', '--quiet', '-m', 'feature work');
	const feat = await createJob(ctx, 'c');
	assert.deepEqual([feat.startBranch, feat.prBase], ['feat', 'feat'], 'a PR into main would carry the commits of feat');
	assert.equal(prBase(feat), 'feat');

	git(cwd, 'switch', '--quiet', '--detach');
	const detached = await createJob(ctx, 'd');
	assert.deepEqual([detached.startBranch, detached.prBase], [undefined, 'main']);
	const legacy = { ...detached, prBase: undefined, baseBranch: 'develop' };
	assert.equal(prBase(legacy), 'develop', 'jobs from before keep their baseBranch');
});

test('archive takes any job off the list without touching its branch; drop points a started job there', async () => {
	const cwd = makeRepo();
	const claude = new FakeProvider({ id: 'claude', script: (p) => (p.kind === 'plan' ? { output: planJson([step('1', ['a.txt'])]) } : { files: { 'a.txt': 'A' } }) });
	const ctx = context(cwd, [claude], project(['a.txt=A']));
	const job = await runJob(ctx, await createJob(ctx, 'x'));
	assert.equal(job.state, 'passed', job.reason);
	assert.throws(() => dropJob(cwd, job.id), /Archive it with `orquestra archive/);

	archiveJob(cwd, job.id);
	assert.deepEqual(listJobs(cwd), []);
	assert.ok(fs.existsSync(path.join(archiveDir(cwd), `${job.id}.json`)));
	assert.notEqual(git(cwd, 'branch', '--list', job.branch), '', 'the branch is kept');
	assert.throws(() => archiveJob(cwd, job.id), /not found/);
});
