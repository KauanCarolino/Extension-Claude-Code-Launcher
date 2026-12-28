// O rastro de um reparo: o corpo do commit vem do diff (não do relato do worker), o assunto diz qual teste
// falhava, e um reparo que só apaga, ou que mexe em teste ou tradução, segura o PR até uma pessoa olhar.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock, test } from 'node:test';
import { debugEnabled, unlinkQuietly } from '../src/debug';
import { failingTests, MAX_FAILURES } from '../src/failures';
import { BODY_FILES_MAX, commitMessage, stageFiles, stepCommits, type FileChange } from '../src/git';
import { acquireRepoLock, loadJob, saveJob } from '../src/job';
import { repairSubject } from '../src/phases/repair';
import { prBody, type Publisher } from '../src/pr';
import { FakeProvider } from '../src/providers/fake';
import { checkRepair, concernText, validationChanges } from '../src/repair-check';
import { createJob, resumeJob, runJob } from '../src/runner';
import { formatStatus } from '../src/status';
import { cleanEnv, context, git, makeRepo, planJson, project, runCli, step } from './helpers';

/** O que o processo escreve no stderr enquanto `run` roda. */
function stderrOf(run: () => void): string {
	let text = '';
	const write = mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
		text += String(chunk);
		return true;
	});
	try {
		run();
	} finally {
		write.mock.restore();
	}
	return text;
}

function errno(code: string): NodeJS.ErrnoException {
	return Object.assign(new Error(`${code}: operation failed`), { code });
}

test('failing tests: TAP names the failing test, not the group that failed because of it', () => {
	const tap = [
		'TAP version 13',
		'# Subtest: math',
		'    # Subtest: adds',
		'    not ok 1 - adds',
		'      ---',
		'      duration_ms: 1.2',
		"      failureType: 'testCodeFailure'",
		'      ...',
		'    # Subtest: subtracts',
		'    ok 2 - subtracts',
		'    1..2',
		'not ok 1 - math',
		'  ---',
		'  duration_ms: 3',
		"  failureType: 'subtestsFailed'",
		"  error: '1 subtest failed'",
		'  ...',
		'not ok 2 - flaky one # SKIP',
		'not ok 3 - later # TODO not written yet',
		'1..3',
	].join('\n');
	assert.deepEqual(failingTests(tap), ['adds']);
});

test('failing tests: the node spec summary wins over the tree above it', () => {
	const spec = [
		'▶ math',
		'  ✖ adds (1.1ms)',
		'    AssertionError [ERR_ASSERTION]: 1 !== 2',
		'  ✔ subtracts (0.2ms)',
		'✖ math (2.4ms)',
		'ℹ tests 2',
		'ℹ fail 1',
		'',
		'✖ failing tests:',
		'',
		'test at math.test.js:3:3',
		'✖ adds (1.1ms)',
		'  AssertionError [ERR_ASSERTION]: 1 !== 2',
	].join('\n');
	assert.deepEqual(failingTests(spec), ['adds']);
	assert.deepEqual(failingTests('\x1b[31m✖ adds\x1b[39m \x1b[90m(1.2ms)\x1b[39m\r\n'), ['adds'], 'colors and CRLF do not get in the way');
});

test('failing tests: jest, vitest, pytest, go and cargo', () => {
	const jest = [' FAIL  src/sum.test.js', '  ● Calculator › adds', '', '    expect(received).toBe(expected)', '  ● Console', '', '    console.log'].join('\n');
	assert.deepEqual(failingTests(jest), ['Calculator › adds'], 'the file line and the console block are not tests');
	assert.deepEqual(failingTests(' FAIL  src/sum.test.ts > Calculator > adds\nAssertionError: expected 1 to be 2'), ['src/sum.test.ts > Calculator > adds']);
	assert.deepEqual(failingTests('FAILED tests/test_sum.py::test_adds - AssertionError: assert 1 == 2\n1 failed in 0.02s'), ['tests/test_sum.py::test_adds']);
	assert.deepEqual(failingTests('--- FAIL: TestAdd (0.00s)\n    --- FAIL: TestAdd/negatives (0.00s)\nFAIL'), ['TestAdd', 'TestAdd/negatives']);
	assert.deepEqual(failingTests('test tests::adds ... FAILED\ntest tests::subtracts ... ok'), ['tests::adds']);
});

test('failing tests: an unknown format gives no names, and the list has a cap', () => {
	assert.deepEqual(failingTests('FAIL a.txt: expected "fixed", got "broken"\ntests failed'), []);
	assert.deepEqual(failingTests(''), []);
	const many = Array.from({ length: MAX_FAILURES + 5 }, (_, i) => `--- FAIL: Test${i} (0.00s)`);
	assert.equal(failingTests([...many, ...many].join('\n')).length, MAX_FAILURES);
	assert.deepEqual(failingTests('--- FAIL: TestA\n--- FAIL: TestA'), ['TestA'], 'once each');
});

test('repair check: only deleting, test files and translation files are flagged', () => {
	const change = (p: string, added?: number, deleted?: number, status: FileChange['status'] = 'modified'): FileChange => ({ path: p, status, added, deleted });
	assert.deepEqual(checkRepair([change('l10n/en.json', 0, 3)]), { concerns: ['deletions_only', 'translation_files'], files: ['l10n/en.json'] });
	assert.deepEqual(checkRepair([change('src/latest.ts', 0, 2)]), { concerns: ['deletions_only'], files: [] }, '"test" inside a word is not a test file');
	assert.deepEqual(checkRepair([change('src/sum.test.ts', 0, 10, 'deleted')]).concerns, ['deletions_only', 'test_files']);
	for (const file of ['polls/tests.py', 'tests.py', 'test.js']) assert.deepEqual(checkRepair([change(file, 1, 1)]).concerns, ['test_files'], file);
	assert.deepEqual(checkRepair([change('Tests/Sum.cs', 1, 1)]), { concerns: ['test_files'], files: ['Tests/Sum.cs'] }, 'case does not matter');
	assert.deepEqual(checkRepair([change('test/l10n/x.json', 2, 0)]), { concerns: ['test_files'], files: ['test/l10n/x.json'] }, 'a test fixture counts once, as a test');
	assert.deepEqual(checkRepair([change('src/a.ts', 1, 5), change('src/b.ts', 0, 2)]).concerns, [], 'one line in is a fix, not only a deletion');
	assert.deepEqual(checkRepair([change('img.png')]).concerns, [], 'a changed binary is not a deletion');
	assert.deepEqual(checkRepair([change('img.png', undefined, undefined, 'deleted')]).concerns, ['deletions_only']);
	assert.deepEqual(checkRepair([]).concerns, []);

	assert.match(concernText('deletions_only', []), /only deletes lines/);
	const tests = Array.from({ length: 7 }, (_, i) => `test/t${i}.js`);
	assert.match(concernText('test_files', tests), /\(test\/t0\.js, test\/t1\.js, test\/t2\.js, test\/t3\.js, test\/t4\.js, and 2 more\)/);
	assert.equal(concernText('translation_files', ['test/l10n/x.json', 'l10n/en.json']), 'it changes translation files (l10n/en.json)');
});

test('repair subject: names the failing test, or the command when the output names none', () => {
	const run = { command: 'npm test', exitCode: 1, timedOut: false };
	assert.equal(repairSubject(2), 'Repair 2: address the review');
	assert.equal(repairSubject(1, { ...run, failures: ['adds'] }), 'Repair 1: fix failing test "adds"');
	assert.equal(repairSubject(1, { ...run, failures: ['adds', 'subtracts'] }), 'Repair 1: fix "adds" and 1 more failing test');
	assert.equal(repairSubject(1, { ...run, failures: ['adds', 'subtracts', 'divides'] }), 'Repair 1: fix "adds" and 2 more failing tests');
	assert.equal(repairSubject(1, run), 'Repair 1: fix `npm test` (exit 1)');
	assert.equal(repairSubject(3, { ...run, exitCode: null, timedOut: true }), 'Repair 3: fix `npm test` (timeout)');
});

test('commit message: the body lists the diff, the failures and the reason to check, and the summary is labeled', () => {
	const message = commitMessage('Repair 1: fix failing test "adds"', 'j1', 'repair-1', {
		summary: 'Removed  the\nbad key.',
		files: [{ path: 'l10n/en.json', status: 'modified', added: 0, deleted: 1 }, { path: 'img.png', status: 'added' }],
		failures: ['adds'],
		review: ['it only deletes lines'],
	});
	assert.equal(message, [
		'Repair 1: fix failing test "adds"',
		'',
		'Needs a person before merge:',
		'- it only deletes lines',
		'',
		'Failing tests before this commit:',
		'- adds',
		'',
		'Files changed (from the diff):',
		'- modified l10n/en.json (+0 -1)',
		'- added img.png (binary)',
		'',
		"Worker's summary (its own words, not checked against the diff):",
		'Removed the bad key.',
		'',
		'Orquestra-Job: j1',
		'Orquestra-Step: repair-1',
		'',
	].join('\n'));
	const files: FileChange[] = Array.from({ length: BODY_FILES_MAX + 5 }, (_, i) => ({ path: `f${i}.txt`, status: 'added', added: 1, deleted: 0 }));
	const long = commitMessage('Step', 'j1', '1', { files });
	assert.equal(long.split('\n').filter((l) => /^- added f\d+\.txt/.test(l)).length, BODY_FILES_MAX);
	assert.match(long, /\n- … and 5 more file\(s\)\n/);
	assert.equal(commitMessage('Step', 'j1', '1', { summary: '  ' }), 'Step\n\nOrquestra-Job: j1\nOrquestra-Step: 1\n', 'an empty summary adds nothing');
});

test('staged changes: read from the index, renames as a delete and an add, binaries without counts', async () => {
	const cwd = makeRepo();
	fs.writeFileSync(path.join(cwd, 'old name.txt'), 'one\ntwo\nthree\n');
	git(cwd, 'add', '-A');
	git(cwd, 'commit', '--quiet', '-m', 'more');
	fs.renameSync(path.join(cwd, 'old name.txt'), path.join(cwd, 'new name.txt'));
	fs.writeFileSync(path.join(cwd, 'README.md'), 'test repo\nsecond line\n');
	fs.writeFileSync(path.join(cwd, 'pic.bin'), Buffer.from([0, 1, 2, 0, 255]));
	const files = await stageFiles(cwd, ['old name.txt', 'new name.txt', 'README.md', 'pic.bin']);
	const byPath = Object.fromEntries(files.map((f) => [f.path, f]));
	assert.deepEqual(byPath['README.md'], { path: 'README.md', status: 'modified', added: 1, deleted: 0 });
	assert.deepEqual(byPath['old name.txt'], { path: 'old name.txt', status: 'deleted', added: 0, deleted: 3 });
	assert.deepEqual(byPath['new name.txt'], { path: 'new name.txt', status: 'added', added: 3, deleted: 0 });
	assert.deepEqual(byPath['pic.bin'], { path: 'pic.bin', status: 'added' });
	assert.equal(files.length, 4);
});

/** Repositório com uma tradução e um teste que falha se ela tiver a chave errada, no formato TAP. */
function translationRepo(): string {
	const cwd = makeRepo();
	fs.mkdirSync(path.join(cwd, 'l10n'));
	fs.writeFileSync(path.join(cwd, 'l10n', 'en.txt'), 'hello\n');
	fs.writeFileSync(path.join(cwd, 'check.js'), [
		"const text = require('fs').readFileSync('l10n/en.txt', 'utf8');",
		"const ok = !text.includes('bad');",
		"console.log(`${ok ? 'ok' : 'not ok'} 1 - translations have no bad keys`);",
		'process.exit(ok ? 0 : 1);',
		'',
	].join('\n'));
	git(cwd, 'add', '-A');
	git(cwd, 'commit', '--quiet', '-m', 'translations');
	return cwd;
}

test('a repair that only deletes translation lines is committed, flagged, and holds the pull request back', async () => {
	const cwd = translationRepo();
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => p.kind === 'plan'
			? { output: planJson([step('1', ['l10n/en.txt'])]) }
			: p.kind === 'step'
				? { files: { 'l10n/en.txt': 'hello\nbad key\n' }, output: 'Added the new greeting.' }
				: { files: { 'l10n/en.txt': 'hello\n' }, output: 'Fixed the translation.' },
	});
	let opened = 0;
	const publisher: Publisher = { available: async () => ({ ok: true }), open: async () => ({ url: `https://github.com/o/r/pull/${++opened}`, reused: false }) };
	const ctx = context(cwd, [claude], project([], { test: ['node', 'check.js'] }), { publisher });

	const job = await runJob(ctx, await createJob(ctx, 'add a greeting'), { pr: true });

	assert.equal(job.state, 'passed', job.reason);
	assert.deepEqual(job.lastTest?.failures, undefined, 'the last run passed');
	const commits = await stepCommits(cwd, job.branch, job.baseCommit, job.id);
	assert.deepEqual(commits.map((c) => c.stepId), ['1', 'repair-1'], 'the trailers still close the message');
	const repairSha = commits[1].sha;
	assert.deepEqual(job.flaggedRepairs?.map((f) => [f.step, f.sha, f.concerns, f.files]), [
		['repair-1', repairSha, ['deletions_only', 'translation_files'], ['l10n/en.txt']],
	]);

	assert.equal(git(cwd, 'log', '-1', '--format=%s', repairSha), 'Repair 1: fix failing test "translations have no bad keys"');
	const body = git(cwd, 'log', '-1', '--format=%b', repairSha);
	assert.match(body, /^Needs a person before merge:\n- it only deletes lines[^\n]*\n- it changes translation files \(l10n\/en\.txt\)\n/);
	assert.match(body, /\nFailing tests before this commit:\n- translations have no bad keys\n/);
	assert.match(body, /\nFiles changed \(from the diff\):\n- modified l10n\/en\.txt \(\+0 -1\)\n/);
	assert.match(body, /\nWorker's summary \(its own words, not checked against the diff\):\nFixed the translation\.\n/);
	const stepBody = git(cwd, 'log', '-1', '--format=%b', commits[0].sha);
	assert.match(stepBody, /^Files changed \(from the diff\):\n- modified l10n\/en\.txt \(\+1 -0\)\n\nWorker's summary[^\n]*\nAdded the new greeting\.\n/);

	assert.equal(opened, 0, 'no pull request on its own');
	assert.match(job.prError ?? '', new RegExp(`^repair-1 \\(${repairSha.slice(0, 8)}\\) needs a person before merge`));
	assert.match(formatStatus(job, new Date()), new RegExp(`Check: {3}repair-1 \\(${repairSha.slice(0, 8)}\\) needs a person before merge:\\n {2}- it only deletes lines`));
	assert.match(prBody(job), new RegExp(`## Repairs to check\\n\\n[^\\n]+\\n\\n- \`${repairSha.slice(0, 8)}\` repair-1: it only deletes lines[^\\n]*; it changes translation files \\(l10n/en\\.txt\\)`));

	// Um `resume` sem `--pr` não é a pessoa dizendo que olhou: o PR pedido no `run --pr` continua retido.
	const plain = await resumeJob(ctx, job.id);
	assert.equal(opened, 0, 'a plain resume does not open the held pull request');
	assert.equal(plain.state, 'passed');
	assert.equal(plain.prError, job.prError);
	assert.equal(plain.events.filter((e) => /pull request held back/.test(e.note ?? '')).length, 1, 'the hold is noted once, not on every resume');

	// `resume --pr` é a pessoa dizendo que olhou: o PR sai, e o corpo dele lista o reparo.
	const resumed = await resumeJob(ctx, job.id, { pr: true });
	assert.equal(opened, 1);
	assert.equal(resumed.state, 'pr_open', resumed.prError);
});

test('a step changing test code and package scripts holds the PR and exposes the tested diff', async () => {
	const cwd = makeRepo();
	fs.writeFileSync(path.join(cwd, 'math.test.js'), 'process.exit(1);\n');
	fs.writeFileSync(path.join(cwd, 'package.json'), '{"scripts":{"test":"node old.js","check":"node verify-project.cjs"}}\n');
	git(cwd, 'add', '.');
	git(cwd, 'commit', '--quiet', '-m', 'test fixture');
	const files = {
		'math.test.js': 'process.exit(0);\n',
		'package.json': '{"scripts":{"test":"node math.test.js && npm run check","check":"node verify-project.cjs"}}\n',
		'verify-project.cjs': 'process.exit(0);\n',
	};
	const claude = new FakeProvider({ id: 'claude', script: (packet) => packet.kind === 'plan'
		? { output: planJson([step('1', Object.keys(files))]) } : { files } });
	let opened = 0;
	const publisher: Publisher = { available: async () => ({ ok: true }), open: async () => ({ url: `https://github.com/o/r/pull/${++opened}`, reused: false }) };
	const ctx = context(cwd, [claude], project([], { test: ['npm', 'test'], baselineTest: false }), { publisher });
	const job = await runJob(ctx, await createJob(ctx, 'update the validation fixture'), { pr: true });
	assert.equal(job.state, 'passed');
	assert.deepEqual(job.validationFiles, ['math.test.js', 'package.json', 'verify-project.cjs']);
	assert.match(job.prError ?? '', /changes test files or configuration/);
	assert.equal(opened, 0);

	const diff = await runCli(cwd, ['diff', job.id], cleanEnv({}));
	assert.equal(diff.code, 0, diff.stderr);
	assert.match(diff.stdout, /\+process\.exit\(0\);/);
	assert.match(diff.stdout, /\+\{"scripts":\{"test":"node math\.test\.js && npm run check"/);
	const resumed = await resumeJob(ctx, job.id, { pr: true });
	assert.equal(resumed.state, 'pr_open', resumed.prError);
	assert.match(prBody(resumed), /## Validation changes\n\n- "math\.test\.js"/);
});

test('validation changes: options before the script name still lead to the file the test runs', async () => {
	const cwd = makeRepo();
	fs.writeFileSync(path.join(cwd, 'package.json'), '{"scripts":{"test":"node verify-project.cjs"}}\n');
	git(cwd, 'add', '.');
	git(cwd, 'commit', '--quiet', '-m', 'package');
	const base = git(cwd, 'rev-parse', 'HEAD');
	fs.writeFileSync(path.join(cwd, 'verify-project.cjs'), 'process.exit(0);\n');
	git(cwd, 'add', '.');
	git(cwd, 'commit', '--quiet', '-m', 'verify');
	const tip = git(cwd, 'rev-parse', 'HEAD');
	for (const command of ['npm test', 'npm -s test', 'npm run -s test', 'yarn --silent test', ['npm', '--silent', 'run', 'test']]) {
		assert.deepEqual(await validationChanges(cwd, base, tip, command), ['verify-project.cjs'], String(command));
	}
	assert.deepEqual(await validationChanges(cwd, base, tip, 'npm -s'), []);
});

test('a stop between the repair commit and saving the job does not lose the flag: resume reads it from the commit', async () => {
	const cwd = translationRepo();
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => p.kind === 'plan'
			? { output: planJson([step('1', ['l10n/en.txt'])]) }
			: { files: { 'l10n/en.txt': p.kind === 'step' ? 'hello\nbad key\n' : 'hello\n' } },
	});
	let opened = 0;
	const publisher: Publisher = { available: async () => ({ ok: true }), open: async () => ({ url: `https://github.com/o/r/pull/${++opened}`, reused: false }) };
	// O processo cai logo depois do commit do reparo, antes de o job ser gravado com a marca.
	const crashing = context(cwd, [claude], project([], { test: ['node', 'check.js'] }), {
		publisher,
		log: (m) => {
			if (/^repair 1 committed/.test(m)) throw new Error('killed right after the repair commit');
		},
	});
	const created = await createJob(crashing, 'add a greeting');
	await assert.rejects(runJob(crashing, created, { pr: true }), /killed right after the repair commit/);
	const commits = await stepCommits(cwd, created.branch, created.baseCommit, created.id);
	assert.deepEqual(commits.map((c) => c.stepId), ['1', 'repair-1'], 'the repair commit is on the branch');

	const ctx = context(cwd, [claude], project([], { test: ['node', 'check.js'] }), { publisher });
	const job = await resumeJob(ctx, created.id);
	assert.equal(job.state, 'passed', job.reason);
	assert.equal(opened, 0, 'the pull request asked for by run --pr still waits for a person');
	assert.deepEqual(job.flaggedRepairs?.map((f) => [f.step, f.sha, f.concerns, f.files]), [
		['repair-1', commits[1].sha, ['deletions_only', 'translation_files'], ['l10n/en.txt']],
	]);
	assert.ok(job.events.some((e) => /^repair-1 needs a person before merge \(read from its commit [0-9a-f]{8}\): it only deletes lines/.test(e.note ?? '')));
	assert.match(job.prError ?? '', /^repair-1 \([0-9a-f]{8}\) needs a person before merge/);
	assert.equal(claude.calls.filter((c) => c.kind === 'repair').length, 1, 'the repair is not redone');
});

test('a flagged repair whose commit left the branch no longer holds the pull request', async () => {
	const cwd = translationRepo();
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => p.kind === 'plan'
			? { output: planJson([step('1', ['l10n/en.txt'])]) }
			: { files: { 'l10n/en.txt': p.kind === 'step' ? 'hello\nbad key\n' : 'hello\n' } },
	});
	let opened = 0;
	const publisher: Publisher = { available: async () => ({ ok: true }), open: async () => ({ url: `https://github.com/o/r/pull/${++opened}`, reused: false }) };
	const crashing = context(cwd, [claude], project([], { test: ['node', 'check.js'] }), {
		publisher,
		log: (m) => {
			if (/^repair 1 committed/.test(m)) throw new Error('stopped');
		},
	});
	const created = await createJob(crashing, 'add a greeting');
	await assert.rejects(runJob(crashing, created, { pr: true }), /stopped/);
	// O job guarda uma marca de um reparo, e a pessoa reescreve o branch: o passo 1 refeito à mão, sem reparo.
	const saved = loadJob(cwd, created.id);
	saved.flaggedRepairs = [{ step: 'repair-1', sha: 'f'.repeat(40), concerns: ['deletions_only'], files: [], at: '2026-12-07T12:00:00.000Z' }];
	saveJob(cwd, saved, new Date());
	git(cwd, 'reset', '--quiet', '--hard', 'HEAD~2');
	fs.writeFileSync(path.join(cwd, 'l10n', 'en.txt'), 'hello\ngood key\n');
	git(cwd, 'commit', '--quiet', '-am', `Step 1\n\nOrquestra-Job: ${created.id}\nOrquestra-Step: 1`);
	const job = await resumeJob(context(cwd, [claude], project([], { test: ['node', 'check.js'] }), { publisher }), created.id);
	assert.equal(job.flaggedRepairs, undefined);
	assert.equal(opened, 1, 'nothing holds the pull request any more');
	assert.equal(job.state, 'pr_open', job.prError);
});

test('a repair that adds lines is not "only deletes", and an ordinary fix is not flagged at all', async () => {
	const cwd = translationRepo();
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => p.kind === 'plan'
			? { output: planJson([step('1', ['l10n/en.txt'])]) }
			: { files: { 'l10n/en.txt': p.kind === 'step' ? 'hello\nbad key\n' : 'hello\ngood key\n' } },
	});
	const ctx = context(cwd, [claude], project([], { test: ['node', 'check.js'] }));
	const job = await runJob(ctx, await createJob(ctx, 'add a greeting'));
	assert.equal(job.state, 'passed', job.reason);
	assert.deepEqual(job.flaggedRepairs?.map((f) => f.concerns), [['translation_files']], 'a translation change is still worth a look');
	const solo = makeRepo();
	const fixer = new FakeProvider({
		id: 'claude',
		script: (p) => p.kind === 'plan' ? { output: planJson([step('1', ['a.txt'])]) } : { files: { 'a.txt': p.kind === 'step' ? 'broken' : 'fixed' } },
	});
	const plain = context(solo, [fixer], project(['a.txt=fixed']));
	const fixed = await runJob(plain, await createJob(plain, 'write a'));
	assert.equal(fixed.state, 'passed', fixed.reason);
	assert.equal(fixed.flaggedRepairs, undefined, 'an ordinary fix in an ordinary file needs nothing more');
});

test('debug: off unless ORQUESTRA_DEBUG says otherwise, and cleanup failures only show there', () => {
	assert.equal(debugEnabled({}), false);
	for (const off of ['', '0', 'false', 'No', ' off ']) assert.equal(debugEnabled({ ORQUESTRA_DEBUG: off }), false, off);
	for (const on of ['1', 'true', 'yes']) assert.equal(debugEnabled({ ORQUESTRA_DEBUG: on }), true, on);

	const before = process.env.ORQUESTRA_DEBUG;
	try {
		delete process.env.ORQUESTRA_DEBUG;
		assert.equal(stderrOf(() => assert.equal(unlinkQuietly(() => { throw errno('ENOENT'); }, 'x'), undefined)), '', 'silent by default');
		process.env.ORQUESTRA_DEBUG = '1';
		let failed: Error | undefined;
		const text = stderrOf(() => {
			assert.equal(unlinkQuietly(() => undefined, 'nothing'), undefined);
			assert.equal(unlinkQuietly(() => { throw errno('ENOENT'); }, 'gone already'), undefined, 'already gone is what cleanup wanted');
			failed = unlinkQuietly(() => { throw errno('EPERM'); }, 'removing f');
		});
		assert.equal((failed as NodeJS.ErrnoException | undefined)?.code, 'EPERM', 'any other failure goes back to the caller');
		assert.equal(text, 'orquestra debug: gone already: ENOENT: operation failed\norquestra debug: removing f: EPERM: operation failed\n');
	} finally {
		if (before === undefined) delete process.env.ORQUESTRA_DEBUG;
		else process.env.ORQUESTRA_DEBUG = before;
	}
});

test('a lock that cannot be removed is reported, with the file to delete', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orquestra-lock-'));
	const file = path.join(dir, 'orquestra.lock');
	// O módulo de verdade: o `import * as fs` compilado é uma cópia com getters, e o job.ts lê do módulo.
	const nodeFs = require('node:fs') as typeof fs;
	const unlink = nodeFs.unlinkSync.bind(nodeFs);
	const blocked = new Set<string>();
	const stuck = mock.method(nodeFs, 'unlinkSync', (p: fs.PathLike) => {
		if (blocked.has(String(p))) throw errno('EPERM');
		unlink(p);
	});
	try {
		const lock = acquireRepoLock(file, 'me');
		blocked.add(file);
		const text = stderrOf(() => lock.release());
		assert.match(text, /^orquestra warning: could not remove the lock .*orquestra\.lock \(EPERM: operation failed\)\. If a later command says/);
		assert.ok(text.includes(file), 'the path to delete by hand');
		assert.equal(stderrOf(() => lock.release()), '', 'once');

		// Um lock abandonado que não sai: o erro diz o motivo, não só "não consegui".
		fs.writeFileSync(file, '999999999 old\n');
		blocked.add(`${file}.takeover`);
		let error: Error | undefined;
		stderrOf(() => {
			try {
				acquireRepoLock(file, 'me');
			} catch (err) {
				error = err as Error;
			}
		});
		assert.match(error?.message ?? '', /^Could not take the lock orquestra\.lock \(EPERM: operation failed\); if no orquestra command is running, delete /);
	} finally {
		stuck.mock.restore();
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('orquestra --version prints its own version, from any folder', async () => {
	const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string };
	assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
	const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'orquestra-version-'));
	for (const arg of ['--version', 'version']) {
		const r = await runCli(outside, [arg], cleanEnv({}));
		assert.equal(r.code, 0, r.stderr);
		assert.equal(r.stdout, `orquestra ${pkg.version}\n`);
	}
});
