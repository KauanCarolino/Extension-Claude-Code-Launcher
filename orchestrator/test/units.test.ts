import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildPacket, CAPS, estimateTokens, tailLines } from '../src/budget';
import { bandIsDemoted, bandKey, isConfident, learnedTurns, recordOutcome, recordTurns, TURN_SAMPLES, type Calibration } from '../src/calibrate';
import { newJob, slugify, transition, wallMs } from '../src/job';
import { commitMessage, SUBJECT_MAX } from '../src/git';
import type { Context } from '../src/phases/context';
import { backupFiles } from '../src/phases/tree';
import { parsePlan, parseReviewReply } from '../src/plan';
import { DEFAULT_DENY, isAllowed, isDenied, parseProject } from '../src/project';
import { FakeProvider } from '../src/providers/fake';
import { isQuotaResult, loadQuotaFixtures, matchesQuotaFixtures, quotaFixture } from '../src/providers/quota';
import { baseTurns, choosePath, MAX_TURNS, pickProvider, stepTurns } from '../src/router';
import { formatStatus } from '../src/status';
import type { Job } from '../src/types';
import { step } from './helpers';

const empty = (): Calibration => ({ version: 1, bands: {} });

test('calibration: confidence bands of 0.2', () => {
	assert.equal(bandKey(0), '0.0');
	assert.equal(bandKey(0.19), '0.0');
	assert.equal(bandKey(0.2), '0.2');
	assert.equal(bandKey(0.82), '0.8');
	assert.equal(bandKey(1), '0.8');
});

test('calibration: a band with 8+ attempts and under 60% first-round success is treated as low', () => {
	const cal = empty();
	for (let i = 0; i < 7; i++) recordOutcome(cal, [0.85], i < 2);
	assert.equal(bandIsDemoted(cal, 0.9), false, '7 attempts is not enough history');
	recordOutcome(cal, [0.81], false);
	assert.equal(cal.bands['0.8'].attempts, 8);
	assert.equal(bandIsDemoted(cal, 0.9), true);
	assert.equal(isConfident(cal, 0.95), false, 'whatever the model said');
	assert.equal(isConfident(cal, 0.76), true, 'another band is not affected');

	const good = empty();
	for (let i = 0; i < 10; i++) recordOutcome(good, [0.9], i < 6);
	assert.equal(bandIsDemoted(good, 0.9), false, '60% is enough');
});

test('router: cheap path only for confident, low-risk, small steps', () => {
	const cal = empty();
	assert.equal(choosePath(step('1', ['a', 'b', 'c']), cal), 'cheap');
	assert.equal(choosePath(step('1', ['a', 'b', 'c', 'd']), cal), 'full');
	assert.equal(choosePath(step('1', ['a'], { confidence: 0.74 }), cal), 'full');
	assert.equal(choosePath(step('1', ['a'], { risk: 'high' }), cal), 'full');
	assert.equal(choosePath(step('1', ['a'], { risk: 'medium' }), cal), 'full');
	assert.equal(choosePath(step('1', []), cal), 'full');
	for (let i = 0; i < 8; i++) recordOutcome(cal, [0.9], false);
	assert.equal(choosePath(step('1', ['a']), cal), 'full', 'a demoted band loses the cheap path');
	assert.equal(CAPS.cheap.maxTurns, 6);
	assert.equal(CAPS.full.maxTurns, 10);
});

test('router: the base turns of a path follow what real steps took, never below the fixed cap', () => {
	const cal = empty();
	for (let i = 0; i < 7; i++) recordTurns(cal, 'cheap', 12);
	assert.equal(learnedTurns(cal, 'cheap'), undefined, 'fewer than eight samples teach nothing');
	assert.equal(baseTurns('cheap', cal), CAPS.cheap.maxTurns);
	recordTurns(cal, 'cheap', 12);
	assert.equal(learnedTurns(cal, 'cheap'), 12);
	assert.equal(stepTurns('cheap', { files: ['a', 'b', 'c'] }, cal), 14, 'the learned base plus the size of the step');

	const low = empty();
	for (let i = 0; i < 10; i++) recordTurns(low, 'full', 2);
	assert.equal(baseTurns('full', low), CAPS.full.maxTurns, 'quick steps never shrink the cap');

	const spread = empty();
	for (const n of [3, 4, 4, 5, 5, 5, 6, 6, 9, 30]) recordTurns(spread, 'full', n);
	assert.equal(learnedTurns(spread, 'full'), 9, 'the 90th percentile: one slow outlier does not set the cap');

	const capped = empty();
	for (let i = 0; i < 60; i++) recordTurns(capped, 'full', 99);
	assert.equal(capped.turns?.full?.length, TURN_SAMPLES);
	assert.equal(baseTurns('full', capped), MAX_TURNS);
	assert.equal(learnedTurns({ version: 1, bands: {}, turns: { full: 'junk' as unknown as number[] } }, 'full'), undefined, 'a broken file teaches nothing');
	assert.equal(learnedTurns(cal, 'plan'), undefined, 'only the step paths learn');
});

test('router: skips a model with quota and one that is unavailable', async () => {
	const job = newJob({ request: 'x', baseBranch: 'main', baseCommit: 'abc', preferredProvider: 'claude', now: new Date() });
	const claude = new FakeProvider({ id: 'claude', script: () => ({}) });
	const codex = new FakeProvider({ id: 'codex', script: () => ({}) });
	assert.equal((await pickProvider(job, [claude, codex])).provider?.id, 'claude');
	job.quota.claude = { at: '', reason: 'full' };
	assert.equal((await pickProvider(job, [claude, codex])).provider?.id, 'codex');
	codex.unavailable = 'not installed';
	const none = await pickProvider(job, [claude, codex]);
	assert.equal(none.provider, null);
	assert.deepEqual(!none.provider && none.reasons, ['claude: quota (full)', 'codex: not installed']);
});

test('quota: only full captured messages count, never a loose word', () => {
	const fixture = quotaFixture('fake.txt');
	assert.ok(matchesQuotaFixtures(`noise\n${fixture.toUpperCase()}  \nmore`, [fixture]));
	assert.equal(matchesQuotaFixtures('Error: usage limit', [fixture]), false);
	assert.equal(matchesQuotaFixtures('anything', []), false);
	assert.equal(matchesQuotaFixtures('anything', ['   ']), false);
});

test('quota: a normal answer counts only when it starts with the limit message, not when it quotes one', () => {
	const fixtures = loadQuotaFixtures('claude');
	const limit = "You’ve hit your 5-hour limit · resets 3pm (America/Sao_Paulo)";
	const run = (output: string, extra: object = {}) => isQuotaResult({ exitCode: 0, output, stderr: '', durationMs: 0, raw: JSON.stringify({ type: 'result', result: output }), ...extra }, fixtures);
	assert.equal(run(`\n${limit}`), true);
	assert.equal(run(`Nothing to change: the CLI already prints "${limit}".`), false);
	assert.equal(run(`API Error: ${limit}`, { exitCode: 1 }), true, 'a call that failed counts anywhere in the output');
	assert.equal(run('', { error: `claude success: ${limit}` }), true);
});

test('quota: the Claude and Codex limit lines count; capacity errors and loose words do not', () => {
	const claude = loadQuotaFixtures('claude');
	const codex = loadQuotaFixtures('codex');
	assert.ok(claude.length >= 5 && codex.length >= 2);
	for (const text of [
		"You've hit your 5-hour limit · resets 3pm (America/Sao_Paulo)",
		"API Error: You've hit your weekly limit · resets Dec 1",
		"You've hit your session limit · /upgrade to keep using Claude Code",
		"You're out of usage credits. Switch to another model to continue.",
	]) {
		assert.ok(matchesQuotaFixtures(text, claude), text);
	}
	for (const text of [
		'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:05 PM.',
		"You've hit your usage limit. Try again later.",
		"You've hit your usage limit for GPT-5-Codex. Switch to another model now, or try again at Dec 26th, 2026 3:05 PM.",
		'Quota exceeded. Check your plan and billing details.',
	]) {
		assert.ok(matchesQuotaFixtures(text, codex), text);
	}
	for (const text of [
		'Selected model is at capacity. Please try a different model.',
		'rate limit exceeded: 429 Too Many Requests',
		'Context limit reached · /compact or /clear to continue',
		'Subagent nesting limit reached (depth 3 of 3).',
		'error: usage limit',
	]) {
		assert.equal(matchesQuotaFixtures(text, [...claude, ...codex]), false, text);
	}
	// Um provedor não reconhece a cota do outro: o limite do Codex não pausa o Claude.
	assert.equal(matchesQuotaFixtures('You’ve hit your usage limit.', claude), false);
});

test('budget: the packet is cut to the cap of its path', () => {
	const hugeDiff = 'x'.repeat(200_000);
	const packet = buildPacket({
		jobId: 'j',
		kind: 'repair',
		cwd: '.',
		path: 'repair',
		goal: 'g',
		doneTitles: Array.from({ length: 20 }, (_, i) => `title ${i}`),
		allowedFiles: ['a'],
		deny: [...DEFAULT_DENY],
		diff: hugeDiff,
		testTail: Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n'),
	});
	assert.ok(packet.estimatedTokens <= CAPS.repair.maxTokens, `${packet.estimatedTokens} tokens`);
	assert.equal(packet.estimatedTokens, estimateTokens(packet.prompt));
	assert.match(packet.prompt, /characters cut by the orchestrator/);
	assert.match(packet.prompt, /line 299/);
	assert.doesNotMatch(packet.prompt, /line 219\n/, 'only the last 80 test lines');
	assert.match(packet.prompt, /Do not run git commit, git push/);
	assert.equal(tailLines('a\nb\nc\n', 2), 'b\nc');
});

test('budget: a giant line of test output is cut, and the prompt still fits the cap', () => {
	const tail = tailLines(`first\n${'x'.repeat(3_000_000)}\nAssertionError: 1 !== 2`);
	assert.ok(tail.length < 2200, `${tail.length} characters`);
	assert.match(tail, /^first\nx+\n\.\.\. \[\d+ characters cut by the orchestrator\] \.\.\.\nx+\nAssertionError: 1 !== 2$/);
	assert.equal(tailLines(tail), tail, 'cutting again changes nothing');

	const input = { jobId: 'j', kind: 'repair' as const, cwd: '.', path: 'repair' as const, goal: 'g', doneTitles: [], allowedFiles: ['a'], deny: [...DEFAULT_DENY] };
	const wide = Array.from({ length: 80 }, (_, i) => `${i} ${'y'.repeat(1900)}`).join('\n');
	for (const diff of ['+changed\n'.repeat(2000), undefined]) {
		const packet = buildPacket({ ...input, diff, testTail: `${wide}\nthe last line` });
		assert.ok(packet.estimatedTokens <= CAPS.repair.maxTokens, `${packet.estimatedTokens} tokens`);
		assert.match(packet.prompt, /the last line/);
		assert.equal(/diff omitted: over budget/.test(packet.prompt), !!diff);
	}
});

test('plan: validation of the planner JSON', () => {
	const ok = parsePlan(`Here:\n\`\`\`json\n{"goal":"g","steps":[{"id":1,"title":"t","files":["./src\\\\a.ts"],"doneWhen":"d","confidence":0.8,"risk":"low"}]}\n\`\`\``, DEFAULT_DENY);
	assert.deepEqual(ok.steps[0], { id: '1', title: 't', files: ['src/a.ts'], doneWhen: 'd', confidence: 0.8, risk: 'low' });
	const base = { id: '1', title: 't', files: ['a'], doneWhen: 'a is written', confidence: 0.5, risk: 'low' };
	const bad = (s: object, why: RegExp) => assert.throws(() => parsePlan(JSON.stringify({ goal: 'g', steps: [s] }), DEFAULT_DENY), why);
	bad({ ...base, doneWhen: '  ' }, /doneWhen must say what is true/);
	bad({ ...base, id: '-x' }, /short identifier/);
	bad({ ...base, context: ['../secret'] }, /context has a path outside the repository/);
	bad({ ...base, context: ['app/.env'] }, /context includes a denied file/);
	bad({ ...base, confidence: 1.2 }, /confidence/);
	bad({ ...base, risk: 'none' }, /risk/);
	bad({ ...base, files: ['../x'] }, /outside the repository/);
	bad({ ...base, files: ['C:/x'] }, /outside the repository/);
	bad({ ...base, files: ['app/.env'] }, /denied/);
	bad({ ...base, files: ['~/x'] }, /outside the repository/);
	bad({ ...base, files: ['a/../../x'] }, /outside the repository/);
	bad({ ...base, files: ['./././.git/config'] }, /points inside \.git/);
	for (const whole of ['.', './', '././']) bad({ ...base, files: [whole] }, /not the whole repository/);
	bad({ ...base, files: ['.orquestra'] }, /denied/);
	const tidy = parsePlan(JSON.stringify({ goal: 'g', steps: [{ ...base, files: ['src//a.ts', 'src/./a.ts', './src/l10n/', 'docs'] }] }), DEFAULT_DENY);
	assert.deepEqual(tidy.steps[0].files, ['src/a.ts', 'src/l10n/', 'docs'], 'one spelling per path, and a folder keeps its slash');
	bad({ ...base, id: 'repair-1' }, /repair-/);
	assert.throws(() => parsePlan('{"goal":"g","steps":[]}', DEFAULT_DENY), /non-empty/);
	assert.throws(() => parsePlan('no json', DEFAULT_DENY), /invalid JSON/);
	assert.throws(() => parsePlan(JSON.stringify({ goal: 'g', steps: [base, base] }), DEFAULT_DENY), /repeated/);
});

test('plan and review: a code block or braces inside the answer do not cut the JSON', () => {
	const title = 'Document it:\n```json\n{}\n```\nand keep {name}';
	const plan = JSON.stringify({ goal: 'g', steps: [{ id: '1', title: 't', files: ['a.md'], doneWhen: title, confidence: 0.5, risk: 'low' }] }, null, 2);
	const review = JSON.stringify({ approved: false, problems: ['a.md: the block\n```js\nrun({})\n```\nis wrong'] });
	const wrap = [(j: string) => j, (j: string) => `\`\`\`json\n${j}\n\`\`\``, (j: string) => `The {name} stays.\n\n${j}`, (j: string) => `The {name} and {} stay:\n\`\`\`json\n${j}\n\`\`\`\nDone.`];
	for (const [i, f] of wrap.entries()) {
		assert.equal(parsePlan(f(plan), DEFAULT_DENY).steps[0].doneWhen, title, `plan ${i}`);
		assert.deepEqual(parseReviewReply(f(review)), { approved: false, problems: ['a.md: the block ```js run({}) ``` is wrong'] }, `review ${i}`);
	}
	assert.equal(parseReviewReply('```json\n{"approved":true}\n```\nThe default is {}.').approved, true, 'braces after the block are prose');
	assert.throws(() => parseReviewReply('{ '.repeat(100_000) + '}'), /invalid JSON/, 'a huge broken answer is refused without trying every brace');
});

test('project: defaults, limits and a deny list that cannot release secrets', () => {
	const p = parseProject({ test: 'npm test', deny: ['secrets/**'], maxRepairCycles: 1 });
	assert.equal(p.maxRepairCycles, 1);
	assert.ok(p.deny.includes('**/.env') && p.deny.includes('secrets/**'));
	assert.throws(() => parseProject({ maxRepairCycles: 3 }), /0 to 2/);
	assert.throws(() => parseProject({ test: '' }), /test/);
	assert.throws(() => parseProject({ defaultProvider: 'gpt' }), /defaultProvider/);
	assert.equal(p.remote, 'origin');
	assert.equal(p.prDraft, false);
	assert.deepEqual([parseProject({ remote: 'upstream', prDraft: true }).remote, parseProject({ prDraft: true }).prDraft], ['upstream', true]);
	assert.throws(() => parseProject({ remote: '--upload-pack=x' }), /remote/);
	assert.throws(() => parseProject({ remote: 'a b' }), /remote/);
	assert.throws(() => parseProject({ prDraft: 'yes' }), /prDraft/);
	assert.ok(isDenied('.env', DEFAULT_DENY));
	assert.ok(isDenied('a/b/.env.local', DEFAULT_DENY));
	assert.ok(isDenied('certs\\server.PEM', DEFAULT_DENY));
	assert.ok(isDenied('config/aws_credentials.json', DEFAULT_DENY));
	assert.equal(isDenied('src/environment.ts', DEFAULT_DENY), false);
	assert.ok(isAllowed('src/A.ts', ['src/a.ts']));
	assert.ok(isAllowed('src/x/y.ts', ['src/']));
	assert.ok(isAllowed('src/locales/pt/a.json', ['src/locales']), 'a folder without the slash is still the folder');
	assert.equal(isAllowed('src/locales-old/a.json', ['src/locales']), false);
	assert.ok(isAllowed('test/a.test.ts', ['test/*.test.ts']));
	assert.equal(isAllowed('src/b.ts', ['src/a.ts']), false);
});

test('job: slug, quota wait kept apart and the four times in status', () => {
	assert.equal(slugify('Corrigir o botão de Revisão!'), 'corrigir-o-botao-de-revisao');
	assert.equal(slugify('!!!'), 'tarefa');
	const t0 = new Date('2026-11-26T12:00:00Z');
	const job = newJob({ request: 'x', baseBranch: 'main', baseCommit: 'abc', preferredProvider: 'claude', now: t0 });
	transition(job, 'running', t0);
	transition(job, 'blocked_quota', new Date(t0.getTime() + 10_000), 'claude full');
	assert.equal(job.reason, 'claude full');
	transition(job, 'running', new Date(t0.getTime() + 70_000));
	assert.equal(job.timing.quotaWaitMs, 60_000);
	assert.equal(job.reason, undefined);
	job.timing.modelMs = { claude: 5_000, codex: 125_000 };
	job.timing.testMs = 3_000;
	transition(job, 'passed', new Date(t0.getTime() + 200_000));
	assert.equal(wallMs(job, new Date(t0.getTime() + 999_999)), 200_000, 'wall stops at the end');
	const out = formatStatus(job, new Date());
	assert.match(out, /wall {4}3m20s/);
	assert.match(out, /model {3}claude 5s, codex 2m05s/);
	assert.match(out, /test {4}3s/);
	assert.match(out, /quota {3}1m00s/);
});

test('commit message: a long title is cut at a whole word and kept whole in the body', () => {
	assert.equal(commitMessage('Fix add', 'j1', '1'), 'Fix add\n\nOrquestra-Job: j1\nOrquestra-Step: 1\n');
	const title = 'Fix the gaps in the orquestra README: change the status heading from phases 0 to 4 so it covers phase 5 too';
	const message = commitMessage(title, 'j1', '2');
	const [subject, blank, body] = message.split('\n');
	assert.ok(subject.length <= SUBJECT_MAX, subject);
	assert.ok(subject.endsWith('…'));
	assert.ok(title.startsWith(subject.slice(0, -1)), 'the subject ends on a whole word');
	assert.equal(title[subject.length - 1], ' ', 'the cut falls on a space');
	assert.equal(blank, '');
	assert.equal(body, title);
	assert.match(message, /\n\nOrquestra-Job: j1\nOrquestra-Step: 2\n$/);
	const word = 'x'.repeat(100);
	assert.equal(commitMessage(word, 'j1', '3').split('\n')[0], `${'x'.repeat(SUBJECT_MAX - 1)}…`);
	assert.equal(commitMessage('  \n ', 'j1', '4').split('\n')[0], 'Step 4');
});

test('backup: folders stay in the tree unless asked; a nested repository outside the step moves whole, a submodule does not', () => {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'orquestra-backup-'));
	try {
		for (const file of ['nested/mine.txt', 'submodule/theirs.txt', 'a.txt']) {
			fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
			fs.writeFileSync(path.join(cwd, file), file);
		}
		const ctx = { cwd, project: { deny: [] } } as unknown as Context;
		const job = { id: 'j', budget: { calls: 1 } } as Job;
		const files = ['nested/', 'submodule', 'a.txt'];
		assert.deepEqual(backupFiles(ctx, job, 'discard', files).moved, []);
		const saved = backupFiles(ctx, job, 'outside-1', files, (rel) => rel.endsWith('/'));
		assert.deepEqual(saved.moved, ['nested/']);
		assert.equal(fs.readFileSync(path.join(cwd, saved.dir!, 'nested', 'mine.txt'), 'utf8'), 'nested/mine.txt');
		assert.equal(fs.existsSync(path.join(cwd, 'nested')), false);
		assert.ok(fs.existsSync(path.join(cwd, 'submodule', 'theirs.txt')) && fs.existsSync(path.join(cwd, 'a.txt')));
	} finally {
		fs.rmSync(cwd, { recursive: true, force: true });
	}
});
