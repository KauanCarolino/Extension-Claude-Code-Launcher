// Contrato entre as duas metades: a CLI que vai no .vsix (dist/orchestrator/cli.js) grava o job, e o
// código da aba (out/orchestra.js) lê esse mesmo arquivo. Usa o `claude` falso dos testes do orquestrador:
// nenhum modelo de verdade é chamado, e o Codex e o gh apontam para caminhos que não existem.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const OUT = process.env.LAUNCHER_TEST_OUT || path.resolve(__dirname, '../out');
const o = require(path.join(OUT, 'orchestra.js'));

const ROOT = path.resolve(__dirname, '..');
const PACKAGED_CLI = path.join(ROOT, 'dist', 'orchestrator', 'cli.js');
const FAKE_CLAUDE = path.join(ROOT, 'orchestrator', 'test-bin', 'fake-claude.js');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function fakeClaude() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-orq-bin-'));
	fs.copyFileSync(FAKE_CLAUDE, path.join(dir, 'fake-claude.js'));
	if (process.platform === 'win32') {
		const shim = path.join(dir, 'claude.cmd');
		fs.writeFileSync(shim, `@"${process.execPath}" "%~dp0fake-claude.js" %*\r\n`);
		return shim;
	}
	const shim = path.join(dir, 'claude');
	fs.writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake-claude.js" "$@"\n`, { mode: 0o755 });
	return shim;
}

/** Repositório com `add` errado e um teste que falha por causa dele. */
function bugRepo() {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-orq-repo-'));
	git(cwd, 'init', '--quiet', '-b', 'main');
	git(cwd, 'config', 'user.name', 'Test');
	git(cwd, 'config', 'user.email', 'test@example.invalid');
	git(cwd, 'config', 'commit.gpgsign', 'false');
	fs.writeFileSync(path.join(cwd, 'math.js'), 'exports.add = (a, b) => a - b;\n');
	fs.writeFileSync(path.join(cwd, 'math.test.js'),
		"const test = require('node:test');\nconst assert = require('node:assert');\nconst { add } = require('./math');\ntest('add', () => assert.equal(add(2, 3), 5));\n");
	fs.mkdirSync(path.join(cwd, '.orquestra'));
	fs.writeFileSync(path.join(cwd, '.orquestra', 'project.json'), o.projectTemplate(undefined).replace('"npm test"', '"node --test"'));
	git(cwd, 'add', '-A');
	git(cwd, 'commit', '--quiet', '-m', 'init with a bug');
	return cwd;
}

function env(cwd, extra = {}) {
	const missing = path.join(cwd, '..', 'no-such-binary');
	const e = {
		...process.env, ORQUESTRA_CLAUDE_BIN: fakeClaude(), ORQUESTRA_CODEX_BIN: missing, ORQUESTRA_GH_BIN: missing,
		ORQUESTRA_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-orq-home-')), ...extra,
	};
	delete e.NODE_TEST_CONTEXT;
	for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'CLAUDECODE']) delete e[k];
	return e;
}

/** Roda a CLI empacotada como a aba roda: argumentos de `actionArgs`, pedido pelo stdin, sem shell. */
function cli(cwd, action, environment, input = '') {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [PACKAGED_CLI, ...o.actionArgs(action)], { cwd, env: environment, shell: false });
		let stdout = '', stderr = '';
		child.stdout.on('data', (b) => { stdout += b; });
		child.stderr.on('data', (b) => { stderr += b; });
		child.stdin.end(input);
		child.on('close', (code) => resolve({ code, stdout, stderr }));
	});
}

const skip = !fs.existsSync(PACKAGED_CLI) && 'run `npm run compile` first: dist/orchestrator/cli.js is missing';

test('contract: the packaged CLI plans, runs and tests; the tab reads every state it writes', { skip }, async () => {
	const cwd = bugRepo();
	const e = env(cwd);

	const providers = o.parseProviders((await cli(cwd, { kind: 'providers' }, e)).stdout);
	assert.ok(providers, 'providers --json is readable by the tab');
	assert.deepEqual(providers.providers.map((p) => [p.id, p.ok]), [['claude', true], ['codex', false]]);
	assert.equal(providers.gh.ok, false);

	const plan = await cli(cwd, { kind: 'plan', provider: 'claude' }, e, 'fix add so the test passes\nkeep it small');
	assert.equal(plan.code, 0, plan.stderr);
	let [job] = await o.readJobs(cwd);
	assert.ok(job, 'the job the CLI wrote is read by the tab');
	assert.equal(job.request, 'fix add so the test passes\nkeep it small');
	assert.equal(job.goal, 'add() returns the sum');
	assert.equal(job.planConfirmed, false);
	assert.deepEqual(job.steps.map((s) => [s.id, s.title, s.status]), [['1', 'Fix add in math.js', 'pending']]);
	assert.deepEqual(o.jobActions(job), ['confirm', 'replan', 'drop']);
	assert.equal(git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'nothing is edited before the confirmation');

	const run = await cli(cwd, { kind: 'confirm', id: job.id, pr: false }, e);
	assert.equal(run.code, 0, run.stderr);
	[job] = await o.readJobs(cwd);
	assert.equal(job.state, 'passed');
	assert.equal(job.planConfirmed, true);
	assert.equal(job.steps[0].status, 'done');
	assert.equal(job.steps[0].provider, 'claude');
	assert.match(job.steps[0].commit, /^[0-9a-f]{8}$/);
	assert.deepEqual(job.providers, ['claude']);
	assert.equal(job.lastTest.passed, true);
	assert.equal(job.lastTest.command, 'node --test');
	assert.ok(job.timing.endedAt);
	assert.deepEqual(o.jobActions(job), ['pr', 'archive']);
	assert.equal(git(cwd, 'log', '-1', '--format=%s'), 'Fix add in math.js');
	assert.match(git(cwd, 'log', '-1', '--format=%(trailers:key=Orquestra-Job,valueonly)'), new RegExp(job.id));

	const status = await cli(cwd, { kind: 'status', id: job.id }, e);
	assert.match(status.stdout, /passed/);
	const diff = await cli(cwd, { kind: 'diff', id: job.id }, e);
	assert.equal(diff.code, 0, diff.stderr);
	assert.match(diff.stdout, /\+exports\.add = \(a, b\) => a \+ b/);
});

test('contract: the packaged CLI recognizes the quota text embedded in the bundle, and the tab offers resume', { skip }, async () => {
	const cwd = bugRepo();
	const e = env(cwd, { FAKE_CLAUDE_MODE: 'quota-worker' });

	assert.equal((await cli(cwd, { kind: 'plan' }, e, 'fix add')).code, 0);
	let [job] = await o.readJobs(cwd);
	const run = await cli(cwd, { kind: 'confirm', id: job.id, pr: false }, e);
	[job] = await o.readJobs(cwd);
	assert.equal(job.state, 'blocked_quota', `${job.reason}\n${run.stderr}`);
	assert.match(job.reason, /5-hour limit/);
	assert.ok(job.timing.quotaSince);
	assert.deepEqual(o.jobActions(job), ['resume', 'discard', 'archive']);
	assert.equal(job.reasonCode, 'quota');
	assert.equal(git(cwd, 'status', '--porcelain'), '', 'the half-done edit is dropped');
	assert.ok(job.resumeAt);
	const early = await cli(cwd, { kind: 'resume', id: job.id, discard: false }, env(cwd));
	assert.notEqual(early.code, 0);
	assert.match(early.stdout, /blocked_quota/);
	const file = path.join(cwd, '.orquestra', 'jobs', `${job.id}.json`);
	const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
	saved.quota.claude.resetsAt = new Date(Date.now() - 1000).toISOString();
	fs.writeFileSync(file, JSON.stringify(saved));

	const resumed = await cli(cwd, { kind: 'resume', id: job.id, discard: false }, env(cwd));
	assert.equal(resumed.code, 0, resumed.stderr);
	[job] = await o.readJobs(cwd);
	assert.equal(job.state, 'passed');
	assert.ok(job.timing.quotaWaitMs >= 0);
});

test('contract: a CLI error reaches the notification text, and drop removes the card', { skip }, async () => {
	const cwd = bugRepo();
	const e = env(cwd);
	assert.equal((await cli(cwd, { kind: 'plan' }, e, 'fix add')).code, 0);
	const [job] = await o.readJobs(cwd);

	fs.writeFileSync(path.join(cwd, 'dirty.txt'), 'work in progress');
	const refused = await cli(cwd, { kind: 'confirm', id: job.id, pr: true }, e);
	assert.notEqual(refused.code, 0);
	assert.ok(o.cliError(refused.stderr), refused.stderr);
	fs.rmSync(path.join(cwd, 'dirty.txt'));

	const dropped = await cli(cwd, { kind: 'drop', id: job.id }, e);
	assert.equal(dropped.code, 0, dropped.stderr);
	assert.deepEqual(await o.readJobs(cwd), []);
});
