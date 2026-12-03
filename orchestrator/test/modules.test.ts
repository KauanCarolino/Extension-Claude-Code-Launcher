// Módulos sem modelo: configuração, processos, busca dos binários, jobs e lock, saída do Codex,
// corte do pacote, o texto do `status` e os erros de uso da CLI.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildPacket, CAPS, estimateTokens } from '../src/budget';
import { git, repoRoot } from '../src/git';
import { acquireLock, jobFile, jobsDir, listJobs, loadJob, newJob, saveJob, transition } from '../src/job';
import { killActiveChildren, quoteForCmd, resolveOnPath, runProjectCommand } from '../src/proc';
import { DEFAULT_DENY, DEFAULT_PROJECT, globToRegExp, isAllowed, isDenied, loadProject, parseProject } from '../src/project';
import { findClaude } from '../src/providers/claude';
import { findCodex, parseCodexOutput } from '../src/providers/codex';
import { PendingProvider } from '../src/providers/pending';
import { formatDuration, formatList, formatPlan, formatStatus } from '../src/status';
import type { ProcResult } from '../src/proc';
import { cleanEnv, makeRepo, runCli } from './helpers';

const tmp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), `orquestra-${prefix}-`));
const isWin = process.platform === 'win32';

// ---------------------------------------------------------------- project.json

test('project: every field is checked, and a bad value names the field', () => {
	const bad: Array<[unknown, RegExp]> = [
		[null, /must be an object/],
		[[], /must be an object/],
		['npm test', /must be an object/],
		[{ test: '' }, /test must be a command/],
		[{ test: [] }, /test must be a command/],
		[{ test: ['node', 1] }, /test must be a command/],
		[{ check: '   ' }, /check must be a command/],
		[{ baseBranch: '' }, /baseBranch must be a non-empty string/],
		[{ maxRepairCycles: 3 }, /maxRepairCycles must be an integer from 0 to 2/],
		[{ maxRepairCycles: -1 }, /maxRepairCycles/],
		[{ maxRepairCycles: 1.5 }, /maxRepairCycles/],
		[{ testTimeoutSec: 0 }, /testTimeoutSec must be a whole number of seconds from 1 to 86400/],
		[{ testTimeoutSec: '60' }, /testTimeoutSec/],
		[{ modelTimeoutSec: 2.5 }, /modelTimeoutSec must be a whole number of seconds/],
		[{ modelTimeoutSec: 3000000 }, /modelTimeoutSec must be a whole number of seconds from 1 to 86400/],
		[{ allowBash: 'npm test' }, /allowBash must be a list/],
		[{ allowBash: [''] }, /allowBash must be a list/],
		[{ allowBash: ['git status'] }, /allowBash cannot include git or gh/],
		[{ allowBash: ['  GH pr list'] }, /allowBash cannot include git or gh/],
		[{ remote: '--upload-pack=evil' }, /remote must be the name of a git remote/],
		[{ remote: 'origin; rm -rf /' }, /remote must be the name/],
		[{ prDraft: 'yes' }, /prDraft must be true or false/],
		[{ defaultProvider: 'gpt' }, /defaultProvider must be one of claude, codex/],
		[{ deny: '**/.env' }, /deny must be a list of glob strings/],
		[{ deny: [''] }, /deny must be a list/],
		[{ deny: ['config/{prod,staging}.json'] }, /one pattern per entry \(no \{a,b\} or \[abc\]\)/],
		[{ deny: ['keys/[ab].pem'] }, /no \{a,b\} or \[abc\]/],
		[{ deny: ['./'] }, /deny entry names no path/],
	];
	for (const [raw, message] of bad) assert.throws(() => parseProject(raw), message, JSON.stringify(raw));
});

test('project: a deny entry written as a path from the root or as a folder still matches what git status lists', () => {
	const { deny } = parseProject({ deny: ['./config/prod.json', '/secrets/**', 'keys/', 'certs\\'] });
	assert.deepEqual(deny.slice(DEFAULT_DENY.length), ['config/prod.json', 'secrets/**', 'keys/**', 'certs/**']);
	for (const file of ['config/prod.json', 'secrets/db.txt', 'keys/id.txt', 'keys/a/b.txt', 'certs/ca.crt']) assert.ok(isDenied(file, deny), file);
	assert.equal(isDenied('config/prod.json.bak', deny), false);
});

test('project: a full config is read as given, and allowBash entries are trimmed', () => {
	const p = parseProject({
		test: ['node', '--test'],
		check: 'npm run typecheck',
		baseBranch: 'develop',
		maxRepairCycles: 0,
		testTimeoutSec: 30,
		modelTimeoutSec: 120,
		allowBash: ['  npm test -- *  '],
		remote: 'upstream',
		prDraft: true,
		defaultProvider: 'codex',
		deny: ['secrets/**', '**/.env'],
	});
	assert.deepEqual(p.test, ['node', '--test']);
	assert.equal(p.check, 'npm run typecheck');
	assert.equal(p.baseBranch, 'develop');
	assert.equal(p.maxRepairCycles, 0);
	assert.equal(p.testTimeoutSec, 30);
	assert.equal(p.modelTimeoutSec, 120);
	assert.deepEqual(p.allowBash, ['npm test -- *']);
	assert.equal(p.remote, 'upstream');
	assert.equal(p.prDraft, true);
	assert.equal(p.defaultProvider, 'codex');
	assert.deepEqual(p.deny, [...DEFAULT_DENY, 'secrets/**'], 'the default list stays, without duplicates');
});

test('project: no file means the defaults, a broken file is a clear error', () => {
	const cwd = tmp('project');
	const defaults = loadProject(cwd);
	assert.deepEqual(defaults, { ...DEFAULT_PROJECT, deny: [...DEFAULT_DENY], allowBash: [] });
	defaults.deny.push('mutated');
	assert.equal(DEFAULT_PROJECT.deny.includes('mutated'), false, 'the defaults are copied, never shared');

	fs.mkdirSync(path.join(cwd, '.orquestra'));
	fs.writeFileSync(path.join(cwd, '.orquestra', 'project.json'), '{ "test": ');
	assert.throws(() => loadProject(cwd), /\.orquestra\/project\.json is not valid JSON/);
	fs.writeFileSync(path.join(cwd, '.orquestra', 'project.json'), JSON.stringify({ test: 'make check' }));
	assert.equal(loadProject(cwd).test, 'make check');
});

test('globs: ** crosses folders, * and ? stay in one segment, case is ignored', () => {
	assert.ok(globToRegExp('**/*.pem').test('a/b/key.PEM'));
	assert.ok(globToRegExp('**/*.pem').test('key.pem'));
	assert.ok(globToRegExp('src/?.ts').test('src/a.ts'));
	assert.equal(globToRegExp('src/?.ts').test('src/ab.ts'), false);
	assert.equal(globToRegExp('src/*.ts').test('src/a/b.ts'), false);
	assert.ok(globToRegExp('docs/**').test('docs/a/b.md'));
	assert.equal(globToRegExp('a.b').test('axb'), false, 'regex characters are literal');
	assert.ok(isDenied('.\\config\\.env', DEFAULT_DENY), 'Windows separators and ./ are normalized');
	assert.ok(isDenied('deploy/aws_credentials.json', DEFAULT_DENY));
	assert.equal(isDenied('src/environment.ts', DEFAULT_DENY), false);
	assert.ok(isAllowed('src/Deep/File.ts', ['src/']), 'a folder entry allows everything under it');
	assert.ok(isAllowed('test/a.test.ts', ['test/*.test.ts']));
	assert.equal(isAllowed('test/a.ts', ['test/*.test.ts']), false);
	assert.ok(isAllowed('README.md', ['./readme.md']));
	assert.equal(isAllowed('src', ['src/']), false);
});

// ---------------------------------------------------------------- processos

test('proc: a list runs without a shell, a string runs through the shell', async () => {
	const cwd = tmp('proc');
	const list = await runProjectCommand(['node', '-e', 'console.log(process.argv[1])', 'a b; echo injected'], { cwd, timeoutMs: 20_000 });
	assert.equal(list.exitCode, 0);
	assert.equal(list.stdout.trim(), 'a b; echo injected', 'a list argument is never split or interpreted');

	const shell = await runProjectCommand('echo from-shell && exit 3', { cwd, timeoutMs: 20_000 });
	assert.equal(shell.exitCode, 3);
	assert.match(shell.stdout, /from-shell/);

	const input = await runProjectCommand(['node', '-e', "process.stdin.pipe(process.stdout)"], { cwd, timeoutMs: 20_000, input: 'via stdin' });
	assert.equal(input.stdout, 'via stdin');
});

test('proc: a command that hangs is killed at the timeout, a missing binary is a spawn error', async () => {
	const cwd = tmp('proc');
	const started = Date.now();
	const hung = await runProjectCommand(['node', '-e', 'setInterval(() => {}, 1000)'], { cwd, timeoutMs: 300 });
	assert.equal(hung.timedOut, true);
	assert.equal(hung.exitCode, null);
	assert.ok(Date.now() - started < 10_000);

	const missing = await runProjectCommand(['orquestra-no-such-binary-xyz'], { cwd, timeoutMs: 5_000 });
	assert.equal(missing.exitCode, null);
	assert.match(missing.spawnError ?? '', /ENOENT/);
});

test('proc: the timeout also kills what the command started', { skip: isWin && 'Windows kills the tree with taskkill' }, async () => {
	const cwd = tmp('proc');
	const pidFile = path.join(cwd, 'child.pid');
	// O filho fica vivo de propósito; só a morte do grupo inteiro o encerra.
	const parent = `const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setInterval(()=>{},1000);`;
	const r = await runProjectCommand(['node', '-e', parent], { cwd, timeoutMs: 1_000 });
	assert.equal(r.timedOut, true);
	const pid = Number(fs.readFileSync(pidFile, 'utf8'));
	await new Promise((resolve) => setTimeout(resolve, 300));
	assert.throws(() => process.kill(pid, 0), /ESRCH/, 'the grandchild is gone too');
});

test('proc: killActiveChildren stops every command still running', async () => {
	const cwd = tmp('proc');
	const running = runProjectCommand(['node', '-e', 'setInterval(() => {}, 1000)'], { cwd, timeoutMs: 60_000 });
	await new Promise((resolve) => setTimeout(resolve, 300));
	const started = Date.now();
	killActiveChildren();
	const r = await running;
	assert.ok(Date.now() - started < 10_000);
	assert.notEqual(r.exitCode, 0);
	assert.equal(r.timedOut, false);
});

test('proc: cmd.exe quoting and PATH lookup', () => {
	assert.equal(quoteForCmd(''), '""');
	assert.equal(quoteForCmd('plain-arg'), 'plain-arg');
	assert.equal(quoteForCmd('a b'), '"a b"');
	assert.equal(quoteForCmd('say "hi"'), '"say ""hi"""');
	for (const special of ['a&b', 'a|b', 'a<b', 'a>b', 'a^b', '50%', 'x=1', 'a,b', 'a;b', 'a!b', '(x)']) {
		assert.ok(quoteForCmd(special).startsWith('"'), special);
	}

	const dir = tmp('path');
	const name = isWin ? 'tool.exe' : 'tool';
	fs.writeFileSync(path.join(dir, name), '', { mode: 0o755 });
	fs.mkdirSync(path.join(dir, isWin ? 'folder.exe' : 'folder'));
	assert.equal(resolveOnPath('tool', `${tmp('empty')}${path.delimiter}${dir}`), path.join(dir, name));
	assert.equal(resolveOnPath('folder', dir), undefined, 'a folder is not a program');
	assert.equal(resolveOnPath('tool', ''), undefined);
	assert.equal(resolveOnPath(path.join(dir, name), ''), path.join(dir, name), 'a path is used as given');
	assert.equal(resolveOnPath(path.join(dir, 'nope'), dir), undefined);
});

// ---------------------------------------------------------------- binários

/** Troca o HOME (os.homedir) e o PATH pelo tempo do teste. */
function withHome<T>(fn: (home: string) => T): T {
	const home = tmp('home');
	const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
	process.env.HOME = home;
	process.env.USERPROFILE = home;
	try {
		return fn(home);
	} finally {
		for (const [k, v] of Object.entries(saved)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	}
}

function touch(file: string): string {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, '', { mode: 0o755 });
	return file;
}

test('claude lookup: variable, PATH, ~/.local/bin, then the newest editor extension', () => {
	withHome((home) => {
		const exe = isWin ? 'claude.exe' : 'claude';
		const noPath = { PATH: tmp('empty') };
		assert.equal(findClaude(noPath), undefined);

		const ext = (root: string, version: string) => touch(path.join(home, root, 'extensions', `anthropic.claude-code-${version}`, 'resources', 'native-binary', exe));
		ext('.vscode', '2.1.9');
		const newest = ext('.cursor', '2.1.10');
		ext('.vscode-insiders', '2.0.99');
		fs.mkdirSync(path.join(home, '.vscode', 'extensions', 'anthropic.claude-code-9.9.9'), { recursive: true });
		touch(path.join(home, '.vscode', 'extensions', 'someone.claude-code-fake-3.0.0', 'resources', 'native-binary', exe));
		assert.equal(findClaude(noPath), newest, 'versions compare as numbers, an extension without the binary is skipped');

		const native = touch(path.join(home, '.local', 'bin', exe));
		assert.equal(findClaude(noPath), native);

		const binDir = tmp('bin');
		const onPath = touch(path.join(binDir, exe));
		assert.equal(findClaude({ PATH: binDir }), onPath);
		assert.equal(findClaude({ PATH: binDir, ORQUESTRA_CLAUDE_BIN: '/custom/claude' }), '/custom/claude');
	});
});

test('codex lookup: variable, PATH, then the newest Codex extension, in bin/ or a platform folder', () => {
	withHome((home) => {
		const exe = isWin ? 'codex.exe' : 'codex';
		const noPath = { PATH: tmp('empty') };
		assert.equal(findCodex(noPath), undefined);

		const root = path.join(home, '.vscode', 'extensions');
		touch(path.join(root, 'openai.chatgpt-0.4.9', 'bin', exe));
		const nested = touch(path.join(root, 'openai.chatgpt-0.4.12-linux-x64', 'bin', 'linux-x86_64', exe));
		fs.mkdirSync(path.join(root, 'openai.chatgpt-9.0.0', 'bin', 'empty'), { recursive: true });
		assert.equal(findCodex(noPath), nested);

		const binDir = tmp('bin');
		const onPath = touch(path.join(binDir, exe));
		assert.equal(findCodex({ PATH: binDir }), onPath);
		assert.equal(findCodex({ PATH: binDir, ORQUESTRA_CODEX_BIN: '/custom/codex' }), '/custom/codex');
	});
});

test('pending provider: never available and never quota', async () => {
	const p = new PendingProvider('codex', 3);
	assert.deepEqual(await p.available(), { ok: false, reason: 'the codex adapter arrives in phase 3' });
	await assert.rejects(p.run({} as never), /not implemented yet/);
	assert.equal(p.isQuotaError({ exitCode: 1, output: '', stderr: "You've hit your usage limit.", durationMs: 1 }), false);
});

// ---------------------------------------------------------------- jobs e lock

const now = new Date('2026-11-26T12:00:00Z');

test('jobs: the list skips unreadable files and other schema versions, newest first', () => {
	const cwd = tmp('jobs');
	const older = newJob({ request: 'older', baseBranch: 'main', baseCommit: 'abc', preferredProvider: 'claude', now });
	const newer = newJob({ request: 'newer', baseBranch: 'main', baseCommit: 'abc', preferredProvider: 'claude', now: new Date(now.getTime() + 60_000) });
	saveJob(cwd, older, now);
	saveJob(cwd, newer, now);
	fs.writeFileSync(path.join(jobsDir(cwd), 'broken.json'), '{');
	fs.writeFileSync(path.join(jobsDir(cwd), 'future.json'), JSON.stringify({ ...older, id: 'future', version: 2 }));
	fs.writeFileSync(path.join(jobsDir(cwd), 'notes.txt'), 'not a job');

	assert.deepEqual(listJobs(cwd).map((j) => j.request), ['newer', 'older']);
	assert.throws(() => loadJob(cwd, 'future'), /unknown schema version 2/);
	assert.throws(() => loadJob(cwd, 'missing'), /Job missing not found/);
	assert.deepEqual(listJobs(tmp('nojobs')), []);
});

test('lock: a lock left by a dead process is taken over; a live one is refused', async () => {
	const cwd = tmp('lock');
	const id = '20261126-dead00';
	const lockFile = jobFile(cwd, id).replace(/\.json$/, '.lock');
	fs.mkdirSync(path.dirname(lockFile), { recursive: true });

	// Um pid que existiu e já saiu.
	const child = spawn(process.execPath, ['-e', '']);
	const deadPid = child.pid as number;
	await new Promise((resolve) => child.on('exit', resolve));
	fs.writeFileSync(lockFile, String(deadPid));
	const lock = acquireLock(cwd, id);
	assert.equal(fs.readFileSync(lockFile, 'utf8'), String(process.pid));
	assert.throws(() => acquireLock(cwd, id), new RegExp(`already running in process ${process.pid}`));
	lock.release();
	lock.release();
	assert.equal(fs.existsSync(lockFile), false);

	fs.writeFileSync(lockFile, 'garbage');
	acquireLock(cwd, id).release();
});

test('transition: the quota wait is counted only while blocked, and the reason only where it explains a stop', () => {
	const job = newJob({ request: 'x', baseBranch: 'main', baseCommit: 'abc', preferredProvider: 'claude', now });
	transition(job, 'blocked_quota', now, 'claude limit');
	assert.equal(job.reason, 'claude limit');
	transition(job, 'blocked_quota', new Date(now.getTime() + 5_000), 'still');
	transition(job, 'running', new Date(now.getTime() + 90_000), 'back');
	assert.equal(job.timing.quotaWaitMs, 90_000, 'a second blocked_quota does not restart the clock');
	assert.equal(job.reason, undefined);
	transition(job, 'passed', new Date(now.getTime() + 100_000));
	assert.equal(job.timing.endedAt, new Date(now.getTime() + 100_000).toISOString());
	assert.deepEqual(job.events.at(-1), { at: job.timing.endedAt, state: 'passed' });
});

// ---------------------------------------------------------------- Codex

const proc = (partial: Partial<ProcResult>): ProcResult => ({ exitCode: 0, timedOut: false, stdout: '', stderr: '', durationMs: 5, ...partial });
const ev = (o: unknown) => JSON.stringify(o);

test('codex output: noise lines are skipped, a loose error does not fail a finished turn, an unfinished turn fails', () => {
	const finished = parseCodexOutput(proc({
		stdout: [
			'warning: something on stdout',
			'{not json',
			ev({ no: 'type' }),
			ev({ type: 'error', message: 'reconnecting' }),
			ev({ type: 'item.completed', item: { type: 'agent_message', text: 'first' } }),
			ev({ type: 'item.completed', item: { type: 'agent_message', text: 'changed a.txt' } }),
			ev({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 2 } }),
			ev({ type: 'turn.completed', usage: { input_tokens: 5 } }),
		].join('\n'),
	}), 1000);
	assert.equal(finished.exitCode, 0);
	assert.equal(finished.error, undefined);
	assert.equal(finished.output, 'changed a.txt', 'the last agent message is the answer');
	assert.deepEqual(finished.usage, { inputTokens: 15, outputTokens: 2 });
	assert.equal(finished.turns, 2);

	const unfinished = parseCodexOutput(proc({ stdout: ev({ type: 'thread.started' }) }), 1000);
	assert.equal(unfinished.exitCode, 1);
	assert.match(unfinished.error ?? '', /the turn never completed/);

	const errored = parseCodexOutput(proc({ exitCode: 1, stdout: ev({ type: 'error', message: 'stream closed' }) }), 1000);
	assert.match(errored.error ?? '', /codex failed: stream closed/);

	const spawnFail = parseCodexOutput(proc({ exitCode: null, spawnError: 'spawn codex ENOENT' }), 1000);
	assert.match(spawnFail.error ?? '', /could not start codex: spawn codex ENOENT/);
});

// ---------------------------------------------------------------- pacote

test('budget: the diff is cut first; then the step history; then the test output; and last the diff goes', () => {
	const repair = (doneTitles: string[], testTail: string, diff: string) => buildPacket({
		jobId: 'j', kind: 'repair', cwd: '/r', path: 'repair', goal: 'g', doneTitles, allowedFiles: ['a.ts'], deny: [...DEFAULT_DENY], diff, testTail,
	});
	const titles = (n: number, size: number) => Array.from({ length: n }, (_, i) => `step ${i} ${'x'.repeat(size)}`);
	const tail = (lines: number, size: number) => Array.from({ length: lines }, (_, i) => `line ${i} ${'y'.repeat(size)}`).join('\n');

	// Só o diff passa do teto: ele é cortado no meio e o resto fica inteiro.
	const diffOnly = repair(titles(5, 50), tail(10, 50), `HEAD${'z'.repeat(200_000)}TAIL`);
	assert.match(diffOnly.diff ?? '', /^HEAD[\s\S]*characters cut by the orchestrator[\s\S]*TAIL$/);
	assert.equal(diffOnly.doneTitles.length, 5);
	assert.ok(diffOnly.estimatedTokens <= CAPS.repair.maxTokens);

	// Histórico longo: depois do diff, sai o histórico; ficam os três últimos passos.
	const history = repair(titles(40, 1000), tail(200, 600), 'z'.repeat(200_000));
	assert.deepEqual(history.doneTitles.slice(0, 1), ['(37 earlier steps omitted)']);
	assert.equal(history.doneTitles.length, 4);
	assert.match(history.doneTitles[3], /^step 39 /);
	assert.equal((history.testTail ?? '').split('\n').length, 30, 'the test output is cut to its last 30 lines');
	assert.match(history.testTail ?? '', /line 199 /);
	assert.ok(history.diff, 'the cut diff stays while the packet fits');
	assert.ok(history.estimatedTokens <= CAPS.repair.maxTokens, String(history.estimatedTokens));

	// Nem assim cabe: o diff sai por inteiro.
	const omitted = repair(titles(4, 100), tail(200, 1500), 'z'.repeat(10_000));
	assert.equal(omitted.diff, undefined);
	assert.match(omitted.prompt, /\(diff omitted: over budget\)/);
	assert.equal(omitted.estimatedTokens, estimateTokens(omitted.prompt));

	const plan = buildPacket({ jobId: 'j', kind: 'plan', cwd: '/r', path: 'plan', goal: 'g', request: 'do it', doneTitles: [], allowedFiles: [], deny: [] });
	assert.equal(plan.readOnly, true);
	assert.equal(plan.maxTurns, CAPS.plan.maxTurns);
	assert.match(plan.prompt, /title becomes the commit subject: one line, imperative, at most 72 characters/);
});

// ---------------------------------------------------------------- status

test('status: durations, PR lines, reported usage and the empty cases', () => {
	assert.equal(formatDuration(0), '0s');
	assert.equal(formatDuration(59_400), '59s');
	assert.equal(formatDuration(61_000), '1m01s');
	assert.equal(formatDuration(3_599_000), '59m59s');
	assert.equal(formatDuration(3_600_000), '1h00m');
	assert.equal(formatDuration(3_725_000), '1h02m');

	const job = newJob({ request: 'x', baseBranch: 'main', baseCommit: 'abc', preferredProvider: 'claude', now });
	assert.equal(formatPlan(job), 'No plan yet.');
	assert.equal(formatList([]), 'No jobs in .orquestra/jobs.');
	job.wantPr = true;
	assert.match(formatStatus(job, now), /PR: {6}opens after the test passes/);
	job.prError = 'gh: not logged in';
	assert.match(formatStatus(job, now), /PR: {6}not opened — gh: not logged in/);
	job.pr = { url: 'https://github.com/o/r/pull/1' };
	assert.match(formatStatus(job, now), /PR: {6}https:\/\/github\.com\/o\/r\/pull\/1/);
	job.budget.reportedInputTokens = 1200;
	assert.match(formatStatus(job, now), /Usage: {3}1200 in \/ 0 out/);
	job.lastTest = { command: 'npm test', exitCode: null, timedOut: true, passed: false, durationMs: 900_000, at: now.toISOString(), tail: '' };
	assert.match(formatStatus(job, now), /Last test: failed — npm test \(timeout, 15m00s\)/);
});

// ---------------------------------------------------------------- CLI

test('cli: help, unknown command, unknown option, bad provider and the empty job list', async () => {
	const cwd = makeRepo();
	const env = cleanEnv({});

	const help = await runCli(cwd, ['--help'], env);
	assert.equal(help.code, 0);
	assert.match(help.stdout, /orquestra drop <id>/);
	assert.equal((await runCli(cwd, [], env)).code, 0, 'no command prints the help');

	const unknown = await runCli(cwd, ['launch'], env);
	assert.equal(unknown.code, 2);
	assert.match(unknown.stderr, /Unknown command launch/);

	const option = await runCli(cwd, ['list', '--force'], env);
	assert.equal(option.code, 1);
	assert.match(option.stderr, /orquestra: Unknown option --force/);

	const provider = await runCli(cwd, ['plan', 'x', '--provider', 'gpt'], env);
	assert.equal(provider.code, 1);
	assert.match(provider.stderr, /--provider must be one of claude, codex/);

	const list = await runCli(cwd, ['list'], env);
	assert.equal(list.code, 0);
	assert.match(list.stdout, /No jobs in \.orquestra\/jobs\./);
	const listJson = await runCli(cwd, ['list', '--json'], env);
	assert.deepEqual(JSON.parse(listJson.stdout), []);

	const status = await runCli(cwd, ['status'], env);
	assert.equal(status.code, 1);
	assert.match(status.stderr, /No jobs in \.orquestra\/jobs\./);

	const resume = await runCli(cwd, ['resume', 'no-such-job'], env);
	assert.equal(resume.code, 1);
	assert.match(resume.stderr, /Job no-such-job not found/);
});

test('cli: outside a git repository it refuses with a clear message', async () => {
	const cwd = tmp('nogit');
	await assert.rejects(repoRoot(cwd), /git/);
	await assert.rejects(git(makeRepo(), ['rev-parse', '--verify', '--quiet', 'refs/heads/no-such-branch']), /git rev-parse --verify --quiet refs\/heads\/no-such-branch failed \(1\)/);
	assert.equal((await git(cwd, ['rev-parse', '--show-toplevel'], true)).code, 128, 'allowFail returns the code instead of throwing');
	const r = await runCli(cwd, ['list'], cleanEnv({ GIT_CEILING_DIRECTORIES: path.dirname(cwd) }));
	assert.equal(r.code, 1);
	assert.match(r.stderr, /^orquestra: /m);
});
