// Aba do orquestrador: achar a CLI, montar os argumentos, ler os jobs e validar o que a página manda.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const OUT = process.env.LAUNCHER_TEST_OUT || path.resolve(__dirname, '../out');
const o = require(path.join(OUT, 'orchestra.js'));
const h = require(path.join(OUT, 'history.js'));

const base = { setting: undefined, extensionPath: '/ext', onPath: undefined, node: '/usr/bin/node', fallbackNode: '/opt/Code/code', platform: 'linux' };

test('cli lookup: machine setting, then the orchestrator next to the extension, then PATH; never a shell', () => {
	const exists = (files) => (file) => files.includes(file);
	const bundled = path.join('/ext', 'orchestrator', 'out', 'src', 'cli.js');

	assert.deepEqual(o.resolveCli({ ...base, setting: '/home/me/orq/cli.js', exists: exists(['/home/me/orq/cli.js', bundled]) }),
		{ file: '/usr/bin/node', prefix: ['/home/me/orq/cli.js'], source: 'setting' });
	assert.equal(o.resolveCli({ ...base, setting: 'relative/cli.js', exists: () => true }), undefined, 'a relative path is refused');
	assert.equal(o.resolveCli({ ...base, setting: '/missing/cli.js', exists: exists([bundled]) }), undefined, 'a wrong setting is not silently replaced');
	assert.deepEqual(o.resolveCli({ ...base, setting: '/usr/local/bin/orquestra-bin', exists: () => true }),
		{ file: '/usr/local/bin/orquestra-bin', prefix: [], source: 'setting' });

	assert.deepEqual(o.resolveCli({ ...base, exists: exists([bundled]) }), { file: '/usr/bin/node', prefix: [bundled], source: 'workspace' });

	const packaged = path.join('/ext', 'dist', 'orchestrator', 'cli.js');
	assert.deepEqual(o.resolveCli({ ...base, onPath: '/usr/bin/orquestra', exists: exists([packaged]), realpath: (f) => f }),
		{ file: '/usr/bin/node', prefix: [packaged], source: 'bundled' }, 'the CLI inside the .vsix wins over PATH');
	assert.deepEqual(o.resolveCli({ ...base, exists: exists([bundled, packaged]), mtime: (f) => (f === bundled ? 2 : 1) }), { file: '/usr/bin/node', prefix: [bundled], source: 'workspace' },
		'in development the copy built last wins');
	assert.deepEqual(o.resolveCli({ ...base, exists: exists([bundled, packaged]), mtime: (f) => (f === bundled ? 1 : 2) }), { file: '/usr/bin/node', prefix: [packaged], source: 'bundled' },
		'a stale orchestrator/out loses to a fresh dist');
	assert.deepEqual(o.resolveCli({ ...base, node: undefined, exists: exists([packaged]) }),
		{ file: '/opt/Code/code', prefix: [packaged], source: 'bundled', electronAsNode: true });

	const linked = o.resolveCli({ ...base, onPath: '/usr/bin/orquestra', exists: () => false, realpath: () => '/usr/lib/node_modules/orquestra/out/src/cli.js' });
	assert.deepEqual(linked, { file: '/usr/bin/node', prefix: ['/usr/lib/node_modules/orquestra/out/src/cli.js'], source: 'path' });

	const shim = 'C:\\Users\\me\\AppData\\Roaming\\npm\\orquestra.cmd';
	const target = 'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\orquestra\\out\\src\\cli.js';
	assert.deepEqual(o.resolveCli({ ...base, platform: 'win32', node: 'C:\\node\\node.exe', onPath: shim, exists: exists([target]), realpath: (f) => f }),
		{ file: 'C:\\node\\node.exe', prefix: [target], source: 'path' }, 'the .cmd shim is skipped: cmd.exe never runs');
	assert.equal(o.resolveCli({ ...base, platform: 'win32', onPath: shim, exists: () => false, realpath: (f) => f }), undefined);

	assert.deepEqual(o.resolveCli({ ...base, node: undefined, exists: exists([bundled]) }),
		{ file: '/opt/Code/code', prefix: [bundled], source: 'workspace', electronAsNode: true }, 'without node on PATH the editor runs as node');
	assert.equal(o.resolveCli({ ...base, exists: () => false }), undefined);
	assert.deepEqual(o.resolveCli({ ...base, onPath: '/usr/local/bin/orquestra', exists: () => false, realpath: () => '/opt/orquestra/bin/orquestra' }),
		{ file: '/opt/orquestra/bin/orquestra', prefix: [], source: 'path' }, 'a binary on PATH that is not a script runs as itself');
	assert.deepEqual(o.resolveCli({ ...base, onPath: '/usr/bin/orquestra', exists: () => false, realpath: () => { throw new Error('ENOENT'); } }),
		{ file: '/usr/bin/orquestra', prefix: [], source: 'path' }, 'a broken symlink keeps the PATH entry');
});

test('cli lookup on Windows: a .cmd in the setting runs the script behind the npm shim, or nothing', () => {
	const shim = 'C:\\Users\\me\\AppData\\Roaming\\npm\\orquestra.cmd';
	const target = 'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\orquestra\\out\\src\\cli.js';
	const win = { ...base, platform: 'win32', node: 'C:\\node\\node.exe' };
	const onlySetting = (extra) => (file) => file === shim || (extra || []).includes(file);
	const viaShim = o.resolveCli({ ...win, setting: shim, exists: onlySetting([target]) });
	assert.equal(viaShim.file, 'C:\\node\\node.exe');
	assert.equal(viaShim.prefix[0].replace(/\//g, '\\'), target);
	assert.equal(viaShim.source, 'setting');
	assert.equal(o.resolveCli({ ...win, setting: shim, exists: onlySetting() }), undefined, 'spawn without a shell cannot run a .cmd');
});

test('repository root: the first folder up with .git, as git finds it; the folder itself without one', () => {
	// repoRootOf resolve o caminho: no Windows, '/r' vira 'C:\r', então os diretórios do teste também são resolvidos.
	const exists = (dirs) => (file) => dirs.some((d) => file === path.join(path.resolve(d), '.git'));
	assert.equal(o.repoRootOf(path.join('/r', 'packages', 'app'), exists(['/r'])), path.resolve('/r'));
	assert.equal(o.repoRootOf(path.join('/r', 'sub'), exists(['/r', path.join('/r', 'sub')])), path.resolve('/r/sub'), 'a submodule has its own .git');
	assert.equal(o.repoRootOf('/nowhere/x', exists([])), path.resolve('/nowhere/x'));
});

test('locks left by a CLI killed by force: only the files that name its pid, in the jobs and in the git directory', () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-locks-'));
	fs.mkdirSync(path.join(root, '.git'));
	fs.mkdirSync(path.join(root, '.orquestra', 'jobs'), { recursive: true });
	fs.writeFileSync(path.join(root, '.git', 'orquestra.lock'), '4242 20261126-abc123\n');
	fs.writeFileSync(path.join(root, '.orquestra', 'jobs', '20261126-abc123.lock'), '4242');
	fs.writeFileSync(path.join(root, '.orquestra', 'jobs', 'other.lock'), '777');
	fs.writeFileSync(path.join(root, '.orquestra', 'jobs', 'a.json'), '4242');
	assert.deepEqual(o.locksOwnedBy(root, 4242).map((f) => path.relative(root, f)).sort(),
		[path.join('.git', 'orquestra.lock'), path.join('.orquestra', 'jobs', '20261126-abc123.lock')].sort());

	const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-wt-'));
	const gitDir = path.join(root, '.git', 'worktrees', 'wt');
	fs.mkdirSync(gitDir, { recursive: true });
	fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${gitDir}\n`);
	assert.equal(o.gitDirOf(worktree), gitDir, 'a worktree points to its own git directory');
	assert.equal(o.gitDirOf(path.join(os.tmpdir(), 'no-such-repo-dir')), undefined);
});

test('actions: the request goes through stdin, ids never become options', () => {
	assert.deepEqual(o.actionArgs({ kind: 'plan' }), ['plan', '--stdin']);
	assert.deepEqual(o.actionArgs({ kind: 'plan', provider: 'codex' }), ['plan', '--stdin', '--provider', 'codex']);
	assert.deepEqual(o.actionArgs({ kind: 'plan', context: ['/repo/docs/spec.md', '/home/me/notes.txt'] }),
		['plan', '--stdin', '--context', '/repo/docs/spec.md', '--context', '/home/me/notes.txt'], 'each context file is its own option');
	assert.deepEqual(o.actionArgs({ kind: 'confirm', id: '20261126-a1b2c3', pr: true }), ['resume', '20261126-a1b2c3', '--yes', '--pr']);
	assert.deepEqual(o.actionArgs({ kind: 'confirm', id: 'x', pr: false }), ['resume', 'x', '--yes']);
	assert.deepEqual(o.actionArgs({ kind: 'confirm', id: 'x', pr: false, dropPr: true }), ['resume', 'x', '--yes', '--no-pr'],
		'unchecking "open a PR" on a job that already asked for one drops the request');
	assert.deepEqual(o.actionArgs({ kind: 'resume', id: 'x', discard: true }), ['resume', 'x', '--discard'],
		'no --yes: resuming a job without a confirmed plan stops at the new plan');
	assert.deepEqual(o.actionArgs({ kind: 'pr', id: 'x' }), ['resume', 'x', '--yes', '--pr']);
	assert.deepEqual(o.actionArgs({ kind: 'drop', id: 'x' }), ['drop', 'x']);
	assert.deepEqual(o.actionArgs({ kind: 'providers' }), ['providers', '--json']);
	assert.deepEqual(o.actionArgs({ kind: 'replan', id: 'x' }), ['replan', 'x', '--stdin'], 'the answer goes through stdin too');
	assert.deepEqual(o.actionArgs({ kind: 'skip', id: 'x', step: '2' }), ['skip', 'x', '2']);
	assert.deepEqual(o.actionArgs({ kind: 'resume', id: 'x', discard: false, skip: '2' }), ['resume', 'x', '--skip', '2']);
	assert.deepEqual(o.actionArgs({ kind: 'resume', id: 'x', discard: false, provider: 'codex' }), ['resume', 'x', '--provider', 'codex']);
	assert.ok(o.actionArgs({ kind: 'confirm', id: 'x', pr: false }).includes('--yes'), 'only confirming says yes');
	assert.deepEqual(o.actionArgs({ kind: 'archive', id: 'x' }), ['archive', 'x']);
	for (const bad of ['-x', '--skip', '', 'a b', 'x'.repeat(33), 3]) { assert.equal(o.validStepId(bad), false, String(bad)); }
	for (const good of ['1', '2b', 'docs.1', 'a_b-c']) { assert.equal(o.validStepId(good), true, good); }
	for (const bad of ['--discard', '-x', '../a', 'a b', '', 'a'.repeat(65), 3]) { assert.equal(o.validJobId(bad), false, String(bad)); }
	assert.equal(o.validJobId('20261126-a1b2c3'), true);
	assert.equal(o.validRequest('fix it\nwith "quotes" & pipes |'), true);
	for (const bad of ['', '   \n', 'a\u0000b', 'a\u001bb', 'x'.repeat(o.MAX_REQUEST + 1), 42]) { assert.equal(o.validRequest(bad), false); }
});

test('view messages: the request text is accepted only on the home view, with newlines but no other controls', () => {
	const ok = h.validateMessage({ command: 'orchestra.plan', text: 'line 1\nline 2\tend', key: 'claude' }, 'home');
	assert.equal(ok.text, 'line 1\nline 2\tend');
	assert.equal(ok.key, 'claude');
	assert.equal(h.validateMessage({ command: 'orchestra.plan', text: 'a\u0007b' }, 'home'), undefined);
	assert.equal(h.validateMessage({ command: 'orchestra.plan', text: 'x'.repeat(8001) }, 'home'), undefined);
	assert.equal(h.validateMessage({ command: 'orchestra.plan', text: 5 }, 'home'), undefined);
	assert.equal(h.validateMessage({ command: 'orchestra.plan', text: 'x' }), undefined, 'the changes view never takes a request');
	for (const command of h.ORCHESTRA_COMMANDS) { assert.ok(h.validateMessage({ command }, 'home'), command); }
	assert.equal(h.validateMessage({ command: 'orchestra.exec' }, 'home'), undefined);
});

test('view messages: every command the orchestrator page sends gets past the home view filter', () => {
	const page = fs.readFileSync(path.resolve(__dirname, '../media/orchestra.js'), 'utf8');
	const sent = new Set([...page.matchAll(/['"](orchestra\.[A-Za-z]+)['"]/g)].map((m) => m[1]));
	assert.ok(sent.size > 10, 'the page commands were found');
	for (const command of sent) { assert.ok(h.ORCHESTRA_COMMANDS.includes(command), `${command} is dropped by validateMessage`); }
});

function job(extra) {
	return {
		version: 1, id: '20261126-a1b2c3', state: 'planning', request: 'fix add', branch: 'orquestra/20261126-a1b2c3-fix-add', baseBranch: 'main',
		createdAt: '2026-11-26T12:00:00.000Z', updatedAt: '2026-11-26T12:01:00.000Z', planConfirmed: false, steps: [], repairCycles: 0,
		quota: {}, timing: { modelMs: { claude: 5000 }, testMs: 0, quotaWaitMs: 0 }, budget: { inputTokensEstimate: 1, calls: 1 }, events: [], ...extra,
	};
}

test('jobs: only the fields the page shows, checked; PR links only over https', () => {
	const v = o.jobView(job({
		plan: { goal: 'add returns the sum', steps: [] },
		steps: [{ id: '1', title: 'Fix add', files: ['math.js', 7], context: ['README.md', null], doneWhen: 'the test passes', status: 'done', provider: 'codex',
			commit: '0123456789abcdef', confidence: 0.9, risk: 'low', attempts: 0, summary: 'Fixed add.', turns: 3, model: 'gpt-5-codex', route: { path: 'cheap', maxTurns: 4 }, turnLimitHits: 2 }],
		pr: { url: 'https://github.com/o/r/pull/1' }, wantPr: true, lastTest: { passed: true, command: 'npm test', exitCode: 0, timedOut: false, durationMs: 1200, tail: 'ok' },
		baselineTest: { passed: false, command: 'npm test', exitCode: 1, timedOut: false, durationMs: 900, tail: 'x', leftovers: ['coverage.json', 3] },
		budget: { inputTokensEstimate: 1, calls: 3, reportedInputTokens: 900, reportedOutputTokens: 40, discardedInputTokens: 300, discardedOutputTokens: 'x' },
		reasonCode: 'max_turns', reasonStep: '1', startBranch: 'feat', prBase: 'feat', preferredProvider: 'codex',
		questions: ['Which file?', 4], dialog: [{ from: 'planner', text: '- Which file?' }, { from: 'robot', text: 'x' }, { from: 'person', text: 'math.js' }],
	}));
	assert.equal(v.goal, 'add returns the sum');
	assert.deepEqual(v.steps[0], { id: '1', title: 'Fix add', files: ['math.js'], context: ['README.md'], doneWhen: 'the test passes', status: 'done', provider: 'codex',
		commit: '01234567', confidence: 0.9, risk: 'low', summary: 'Fixed add.', turns: 3, model: 'gpt-5-codex', route: { path: 'cheap', maxTurns: 4 }, turnLimitHits: 2 });
	assert.deepEqual(v.baselineTest, { passed: false, command: 'npm test', exitCode: 1, timedOut: false, durationMs: 900, leftovers: ['coverage.json'] });
	assert.equal(v.lastTest.tail, 'ok', 'the test tail stays with the host, for the chat context');
	assert.deepEqual(v.budget, { calls: 3, reportedInputTokens: 900, reportedOutputTokens: 40, discardedInputTokens: 300, discardedOutputTokens: undefined });
	assert.deepEqual([v.reasonCode, v.reasonStep, v.startBranch, v.prBase, v.preferredProvider, v.baseBranch], ['max_turns', '1', 'feat', 'feat', 'codex', 'main']);
	assert.deepEqual(v.questions, ['Which file?']);
	assert.deepEqual(v.dialog, [{ from: 'planner', text: '- Which file?' }, { from: 'person', text: 'math.js' }], 'an unknown speaker is dropped');
	assert.deepEqual(v.providers, ['codex']);
	assert.equal(v.prUrl, 'https://github.com/o/r/pull/1');
	assert.equal(o.jobView(job({ pr: { url: 'javascript:alert(1)' } })).prUrl, undefined);
	assert.equal(o.jobView(job({ pr: { url: 'http://github.com/o/r/pull/1' } })).prUrl, undefined);
	assert.equal(o.jobView(job({ pr: { url: 'not a url' } })).prUrl, undefined);
	assert.equal(o.jobView(job({ pr: { url: `https://github.com/${'a'.repeat(2100)}` } })).prUrl, undefined, 'an overlong link is dropped');
	assert.equal(o.jobView(job({ pr: { url: 42 } })).prUrl, undefined);
	assert.deepEqual(o.jobView(job({ attachments: [{ path: 'docs/spec.md' }, { path: 'C:\\Users\\me\\notes.txt', text: 'secret-ish text' }, { path: 42 }] })).attachments,
		[{ name: 'docs/spec.md', outside: false }, { name: 'notes.txt', outside: true }], 'the page gets names, never the text or the outside folder');
	assert.deepEqual(o.jobView(job()).attachments, []);
	assert.deepEqual(o.jobView(job({ attachments: [{ path: '/tmp/Imagem colada.png', image: { mediaType: 'image/png', data: 'private-image-bytes' } }] })).attachments,
		[{ name: 'Imagem colada.png', outside: true }], 'image data and the outside folder never reach the page');
	const quota = { claude: { since: 'x', reason: 'limit', resetsAt: '2026-12-02T18:00:00.000Z' }, codex: { since: 'x', reason: 'limit', resetsAt: '2026-12-02T15:00:00.000Z' } };
	assert.equal(o.jobView(job({ state: 'blocked_quota', quota })).resumeAt, '2026-12-02T15:00:00.000Z', 'the first quota that comes back');
	assert.equal(o.jobView(job({ state: 'needs_human', quota })).resumeAt, undefined, 'only a job paused by quota resumes on its own');
	assert.equal(o.jobView(job({ state: 'blocked_quota', quota: { claude: { resetsAt: 'soon' } } })).resumeAt, undefined);
	const reviewed = (sha) => o.jobView(job({ state: 'passed', lastTest: { passed: true, command: 'npm test', sha: 'abc' }, review: { provider: 'codex', approved: false, problems: ['a leak', 3], sha } }));
	assert.deepEqual(reviewed('abc').review, { provider: 'codex', approved: false, problems: ['a leak'], current: true });
	assert.equal(reviewed('old').review.current, false, 'a review of an older commit is stale');
	assert.equal(o.jobView(job({ review: { provider: 'codex' } })).review, undefined);
	assert.equal(o.jobView(job({ worktree: path.resolve('/wt/job') })).worktree, path.resolve('/wt/job'));
	assert.equal(o.jobView(job({ worktree: 'relative/wt' })).worktree, undefined, 'only an absolute folder can be opened');
	assert.equal(o.jobView(job({ version: 2 })), undefined);
	assert.equal(o.jobView(job({ id: '--evil' })), undefined);
	assert.equal(o.jobView(null), undefined);
});

test('jobs: buttons follow the state and the reason of the stop', () => {
	const v = (extra, ready) => o.jobActions(o.jobView(job(extra)), ready);
	const confirmed = { planConfirmed: true, plan: { goal: 'g', steps: [] }, state: 'needs_human', preferredProvider: 'claude' };
	const failing = (code) => ({ ...confirmed, reasonCode: code, reasonStep: '2', steps: [{ id: '1', status: 'done', provider: 'claude' }, { id: '2', status: 'pending', provider: 'claude' }] });
	assert.deepEqual(v({ plan: { goal: 'g', steps: [] } }), ['confirm', 'replan', 'drop'], 'a plan waiting for confirmation');
	assert.deepEqual(v({ state: 'needs_human' }), ['resume', 'drop'], 'the planner failed: try again or drop');
	assert.deepEqual(v({ state: 'needs_human', reasonCode: 'planner_failed', preferredProvider: 'claude' }), ['resume', 'switch', 'drop'], 'a failing planner can try the other model');
	assert.deepEqual(v({ state: 'needs_human', reasonCode: 'planner_failed', preferredProvider: 'claude' }, ['claude']), ['resume', 'drop']);
	assert.deepEqual(v({ state: 'needs_human', reasonCode: 'questions', questions: ['Which file?'] }), ['answer', 'planAnyway', 'drop']);
	assert.deepEqual(v({ ...confirmed, state: 'blocked_quota', reasonCode: 'quota' }), ['resume', 'discard', 'archive']);
	assert.deepEqual(v({ ...confirmed, state: 'blocked_quota' }), ['resume', 'discard', 'archive'], 'an older job without a code');
	assert.deepEqual(v(failing('max_turns')), ['resume', 'switch', 'skip', 'chat', 'archive']);
	assert.deepEqual(v(failing('max_turns'), ['claude']), ['resume', 'skip', 'chat', 'archive'], 'no other model ready: no switch');
	assert.deepEqual(v(failing('no_change')), ['skip', 'resume', 'chat', 'archive']);
	assert.deepEqual(v({ ...failing('worker_failed'), reasonStep: '1' }), ['resume', 'switch', 'chat', 'archive'], 'a committed step cannot be skipped');
	assert.deepEqual(v({ ...confirmed, reasonCode: 'outside_files' }), ['resume', 'chat', 'archive'], 'a repair stop has no step: switching would not reach the repair');
	assert.deepEqual(v({ ...confirmed, reasonCode: 'test_failed' }), ['chat', 'resume', 'discard', 'archive'], 'a repair stopped halfway leaves edits to drop');
	assert.deepEqual(v({ ...confirmed, reasonCode: 'checkout_changed' }), ['resume', 'discard', 'chat', 'archive']);
	assert.deepEqual(v({ ...confirmed, reasonCode: 'branch_missing' }), ['archive']);
	assert.deepEqual(v({ ...confirmed, reasonCode: 'test_dirty' }), ['resume', 'discard', 'archive']);
	assert.deepEqual(v({ ...failing('git_touched') }), ['archive'], 'resuming runs git, and a planted fsmonitor would run with it: only the terminal resumes, after a check');
	const lastLeft = (code, others) => ({ ...confirmed, reasonCode: code, reasonStep: '2', steps: [...others, { id: '2', status: 'pending', provider: 'claude' }] });
	assert.deepEqual(v(lastLeft('no_change', [])), ['resume', 'chat', 'archive'], 'the CLI refuses to skip the only step of the plan');
	assert.deepEqual(v(lastLeft('max_turns', [{ id: '1', status: 'skipped' }]), ['claude']), ['resume', 'chat', 'archive'], 'nor the last one left after the others were skipped');
	assert.deepEqual(v({ state: 'passed', planConfirmed: true }), ['pr', 'archive']);
	assert.deepEqual(v({ state: 'passed', planConfirmed: true, wantPr: true, prError: 'gh failed' }), ['pr', 'archive']);
	assert.deepEqual(v({ state: 'pr_open', planConfirmed: true, pr: { url: 'https://github.com/o/r/pull/1' } }), ['openPr', 'archive']);
	assert.equal(o.otherProviderOf(o.jobView(job(failing('max_turns')))), 'codex', 'the other model of the step that stopped');
});

test('jobs: the stop is told in the interface language, and the chat context carries what is needed to go on', () => {
	const stopped = o.jobView(job({
		state: 'needs_human', planConfirmed: true, plan: { goal: 'add returns the sum', steps: [] }, reason: 'step 2 failed 2 times: worker failed: claude error_max_turns',
		reasonCode: 'max_turns', reasonStep: '2',
		steps: [{ id: '1', title: 'Fix add', files: ['math.js'], status: 'done', commit: 'abcdef1234', doneWhen: 'x' },
			{ id: '2', title: 'Document add', files: ['README.md'], context: ['math.js'], status: 'pending', doneWhen: 'README explains add' }],
		lastTest: { passed: false, command: 'npm test', exitCode: 1, timedOut: false, durationMs: 1, tail: 'AssertionError: 5 !== -1' },
	}));
	assert.match(o.stopHint(stopped), /O passo 2 acabou no teto de turnos/);
	assert.equal(o.stopHint(o.jobView(job({ reasonCode: 'from-a-newer-cli' }))), undefined, 'an unknown code shows only the detail');
	assert.match(o.stopHint(o.jobView(job({ reasonCode: 'denied_files' }))), /Um reparo tocou arquivos protegidos/);
	const gitHint = o.stopHint(o.jobView(job({ reasonCode: 'git_touched', reasonStep: '1' })));
	assert.match(gitHint, /Nada foi descartado: confira o \.git\/config e os hooks/);
	assert.doesNotMatch(gitHint, /foram descartadas/, 'the .git guard stops before any discard');
	assert.match(o.stopHint(o.jobView(job({ reasonCode: 'outside_files' }))), /Um reparo mudou arquivos fora do plano/, 'a stop without a step reads well');
	assert.match(o.stopHint(o.jobView(job({ reasonCode: 'planner_edited' }))), /provavelmente são seus/, 'the planner cannot write: the files are not blamed on it');
	const back = o.jobView(job({ state: 'blocked_quota', reasonCode: 'quota', plan: { goal: 'g', steps: [] } }));
	assert.match(o.stopHint(back), /o pedido de mudança não foi aplicado: o plano abaixo é o anterior/, 'a replan without a new plan does not read as a plan to resume');
	assert.doesNotMatch(o.stopHint(back), /Retome/);

	const only = (code, extra = {}) => o.jobView(job({ state: 'needs_human', planConfirmed: true, plan: { goal: 'g', steps: [] }, reasonCode: code, reasonStep: '1',
		steps: [{ id: '1', title: 'Write', files: ['a.txt'], status: 'pending', doneWhen: 'x', route: { path: 'full', maxTurns: 10 }, ...extra }] }));
	assert.match(o.stopHint(only('no_change')), /arquive a tarefa: ele é o único passo que sobrou/);
	assert.doesNotMatch(o.stopHint(only('max_turns', { turnLimitHits: 2 })), /pular o passo/);
	assert.equal(o.atTurnCeiling(only('max_turns', { turnLimitHits: 2 })), false, '10 then 20 turns: the next try gets 40');
	assert.equal(o.atTurnCeiling(only('max_turns', { turnLimitHits: 4 })), true, '40 and 40: the ceiling');
	assert.equal(o.atTurnCeiling(only('max_turns', { turnLimitHits: 1, route: { path: 'full', maxTurns: 40 } })), true, 'a step that starts at the ceiling');
	assert.equal(o.atTurnCeiling(only('max_turns', { route: undefined, turnLimitHits: 4 })), false, 'an older job without a route keeps the old text');
	assert.match(o.stopHint(only('max_turns', { turnLimitHits: 4 })), /já estavam no teto: retomar dá os mesmos turnos/);
	assert.doesNotMatch(o.stopHint(only('max_turns', { turnLimitHits: 4 })), /dobro/);
	const text = o.chatContext(stopped);
	for (const part of ['orquestra/20261126-a1b2c3-fix-add', 'Pedido: fix add', 'Objetivo: add returns the sum', 'Onde parou: step 2 failed 2 times',
		'Passo 2: Document add', 'Pronto quando: README explains add', 'Arquivos do passo: README.md', 'Referências: math.js', '- abcdef12 Fix add',
		'Último teste (npm test) falhou:', 'AssertionError: 5 !== -1']) {
		assert.ok(text.includes(part), part);
	}
	assert.match(o.stopHint(o.jobView(job({ reasonCode: 'setup_failed' }))), /O preparo da worktree/);
	const wt = path.resolve('/wt/job');
	const more = o.chatContext(o.jobView(job({ state: 'passed', planConfirmed: true, worktree: wt, lastTest: { passed: true, command: 'npm test', sha: 'abc' },
		review: { provider: 'codex', approved: false, problems: ['a leak in add'], sha: 'abc' } })));
	for (const part of [`A tarefa roda na worktree ${wt}`, 'A revisão de codex apontou:', '- a leak in add']) { assert.ok(more.includes(part), part); }
});

test('jobs: read from .orquestra/jobs, newest first; broken or foreign files are skipped', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-orq-'));
	const dir = path.join(root, '.orquestra', 'jobs');
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify(job({ id: 'a', createdAt: '2026-11-26T10:00:00.000Z' })));
	fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify(job({ id: 'b', createdAt: '2026-11-26T11:00:00.000Z' })));
	fs.writeFileSync(path.join(dir, 'c.json'), '{ not json');
	fs.writeFileSync(path.join(dir, 'a.lock'), '123');
	fs.mkdirSync(path.join(dir, 'a.runs'));
	// Mais de 2 MB não é um job do orquestrador: nem é lido.
	fs.writeFileSync(path.join(dir, 'huge.json'), JSON.stringify(job({ id: 'huge', request: 'x'.repeat(2.5 * 1024 * 1024) })));
	assert.deepEqual((await o.readJobs(root)).map((j) => j.id), ['b', 'a']);
	assert.deepEqual((await o.readJobs(root, 1)).map((j) => j.id), ['b'], 'the limit keeps the newest');
	assert.deepEqual(await o.readJobs(path.join(root, 'nothing-here')), []);
});

test('providers, errors and the project template', () => {
	const p = o.parseProviders('{"providers":[{"id":"claude","ok":true},{"id":"codex","ok":false,"reason":"not logged in"}],"gh":{"ok":true},"defaultProvider":"claude"}\n');
	assert.deepEqual(p, { providers: [{ id: 'claude', ok: true, reason: undefined }, { id: 'codex', ok: false, reason: 'not logged in' }], gh: { ok: true, reason: undefined }, defaultProvider: 'claude' });
	assert.equal(o.parseProviders('garbage'), undefined);
	assert.equal(o.parseProviders('{"providers":"claude"}'), undefined, 'a list is required');
	assert.equal(o.parseProviders('log line\n{"providers":[],"gh":{}}'), undefined, 'an incomplete check is not a confirmed failure');
	assert.deepEqual(o.parseProviders('log line\n' + JSON.stringify(p)), p, 'only the last line is JSON');
	assert.equal(o.cliError('Planning with claude…\norquestra: The working tree has uncommitted changes (a.txt).\n'), 'The working tree has uncommitted changes (a.txt).');
	assert.equal(o.cliError('just logs'), undefined);
	assert.equal(JSON.parse(o.projectTemplate('{"scripts":{"test":"node --test"}}')).test, 'npm test');
	assert.match(JSON.parse(o.projectTemplate('{"scripts":{}}')).test, /set the test command/);
	assert.equal(JSON.parse(o.projectTemplate(undefined)).baseBranch, 'main');
	assert.equal(JSON.parse(o.projectTemplate(undefined)).review, true, 'a new project gets the cross review');
});

test('stop: a CLI that ignores SIGTERM gets SIGKILL after the grace period, so the tab never stays "stopping"', { skip: process.platform === 'win32' && 'taskkill on Windows' }, async () => {
	const { spawn } = require('node:child_process');
	// Ignora o SIGTERM e avisa quando o handler já está instalado.
	const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"]);
	await new Promise((resolve) => child.stdout.once('data', resolve));
	const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve(signal)));
	o.stopProcess(child, 200);
	assert.equal(await exited, 'SIGKILL');

	// Uma CLI que sai com o SIGTERM não leva SIGKILL nenhum.
	const polite = spawn(process.execPath, ['-e', "console.log('ready'); setInterval(() => {}, 1000)"]);
	await new Promise((resolve) => polite.stdout.once('data', resolve));
	const signal = await new Promise((resolve) => { polite.once('exit', (code, s) => resolve(s)); o.stopProcess(polite, 200); });
	assert.equal(signal, 'SIGTERM');
	// Já saiu: parar de novo não faz nada.
	o.stopProcess(polite, 200);
});

test('codex models: the list the Codex CLI caches for the account, in its order, without hidden models', () => {
	const cache = JSON.stringify({ fetched_at: '2026-12-05T22:20:06Z', identity: 'abc', models: [
		{ slug: 'gpt-6.1-terra', display_name: 'GPT-6.1 Terra', priority: 3, visibility: 'list', description: 'Visual understanding.' },
		{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', priority: 1, visibility: 'list', description: 'Fast, go-to model.', context_window: 1 },
		{ slug: 'gpt-reserve', display_name: 'GPT-Reserve', priority: 2, visibility: 'hide' },
		{ slug: '--dangerously-bypass', display_name: 'Bad', priority: 0, visibility: 'list' },
		{ slug: 'gpt-6.2-sol', display_name: 'Duplicate', priority: 4, visibility: 'list' },
		{ slug: 'no-name', visibility: 'list' },
	] });
	assert.deepEqual(o.parseCodexModels(cache), [
		{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', description: 'Fast, go-to model.' },
		{ id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', description: 'Visual understanding.' },
		{ id: 'no-name', name: 'no-name' },
	]);
	assert.deepEqual(o.parseCodexModels('not json'), []);
	assert.deepEqual(o.parseCodexModels('{"models":"x"}'), []);
	assert.equal(o.codexHome({ CODEX_HOME: '/opt/codex' }, '/home/me'), '/opt/codex');
	assert.equal(o.codexHome({ CODEX_HOME: 'relative' }, '/home/me'), path.join('/home/me', '.codex'));
	assert.equal(o.codexHome({}, '/home/me'), path.join('/home/me', '.codex'));
});


test('planning validates the effective provider without requiring GitHub or switching providers', () => {
	const snapshot = (claude, codex, defaultProvider = 'claude') => ({ providers: [{ id: 'claude', ok: claude }, { id: 'codex', ok: codex }], gh: { ok: false }, defaultProvider });
	assert.equal(o.planProviderError(undefined), undefined, 'unknown is not a confirmed failure');
	assert.equal(o.planProviderError(snapshot(true, false)), undefined, 'GitHub is optional');
	assert.match(o.planProviderError(snapshot(false, true)), /claude/);
	assert.equal(o.planProviderError(snapshot(false, true), 'codex'), undefined);
	assert.match(o.planProviderError(snapshot(true, false, 'codex')), /codex/);
	assert.match(o.planProviderError(snapshot(false, false), 'codex'), /Escolha outro.*Conferir de novo/);
});


test('project settings: CLI defaults, saved values and validated partial merges', () => {
	const defaults = o.projectSettings({});
	assert.deepEqual(defaults, {
		test: 'npm test', baseBranch: 'main', testTimeoutSec: 900, language: null,
		defaultProvider: 'claude', modelTimeoutSec: 1800, maxRepairCycles: 2,
		review: false, worktree: false, models: {}, saved: {},
	});
	assert.equal(o.projectSettings(JSON.parse(o.projectTemplate(undefined))).review, true);
	const original = {
		test: ['node', '--test'], baseBranch: 'develop', testTimeoutSec: 42, language: 'Português',
		models: { claude: { plan: 'opus', cheap: 'sonnet' }, codex: { full: 'gpt-5-codex' } },
		setup: 'npm ci', deny: ['private/**'], remote: 'upstream', prDraft: true,
		review: true, custom: { keep: true },
	};
	const before = JSON.stringify(original);
	assert.deepEqual(o.mergeProjectSettings(original, {}), original);
	const legacy = o.mergeProjectSettings(original, {
		models: { claude: { plan: '', cheap: 'haiku' }, codex: { full: 'gpt-5-codex' } },
		defaultProvider: 'codex', modelTimeoutSec: 1800, maxRepairCycles: 1,
	});
	for (const key of ['test', 'baseBranch', 'testTimeoutSec', 'language', 'setup', 'deny', 'remote', 'prDraft', 'review', 'custom']) {
		assert.deepEqual(legacy[key], original[key], key + ' survives an older form');
	}
	const next = o.mergeProjectSettings(original, {
		test: 'echo "$(untrusted)" && exit 1', baseBranch: 'release/v2', testTimeoutSec: 86400,
		language: '  Português (Brasil)  ', models: { claude: { cheap: '' } },
		setup: 'ignored', custom: 'ignored', review: false,
	});
	assert.equal(next.test, 'echo "$(untrusted)" && exit 1', 'commands remain plain data');
	assert.equal(next.baseBranch, 'release/v2');
	assert.equal(next.testTimeoutSec, 86400);
	assert.equal(next.language, 'Português (Brasil)');
	assert.deepEqual(next.models, { claude: { plan: 'opus' }, codex: original.models.codex });
	assert.equal(next.setup, original.setup);
	assert.deepEqual(next.custom, original.custom);
	assert.equal(next.review, false);
	assert.equal(JSON.stringify(original), before, 'the original is never mutated');
	const state = o.projectSettings({ testTimeoutSec: 900, language: 'English' });
	assert.deepEqual(state.saved, { testTimeoutSec: 900, language: 'English' });
	assert.equal(state.test, 'npm test');
	assert.ok(!Object.hasOwn(state.saved, 'test'));
	assert.deepEqual(o.mergeProjectSettings({}, { test: [''], testTimeoutSec: 1, language: '日本語' }),
		{ test: [''], testTimeoutSec: 1, language: '日本語' }, 'same command and language rules as parseProject');
	for (const [key, values] of Object.entries({
		test: ['', '   ', [], [1], null, 5], baseBranch: ['', null, 5],
		testTimeoutSec: [0, -1, 86401, 1.5, '900', null, Infinity, NaN],
		modelTimeoutSec: [0, 86401, 1.5], maxRepairCycles: [-1, 3, 1.5],
		language: ['', 'a', 'x'.repeat(41), '-English', 'English; shell', 'en\nUS', null, 7],
		defaultProvider: ['unknown', null], review: ['true', null], worktree: [0, null],
		models: [null, [], { other: {} }, { claude: [] }, { claude: { bogus: 'opus' } }, { claude: { plan: '-bad' } }],
	})) {
		for (const value of values) {
			assert.throws(() => o.mergeProjectSettings(original, { [key]: value }), Error, key + ': ' + JSON.stringify(value));
		}
	}
	for (const bad of [null, [], 'text', 1]) {
		assert.throws(() => o.projectSettings(bad));
		assert.throws(() => o.mergeProjectSettings({}, bad));
	}
	assert.equal(JSON.stringify(original), before, 'invalid patches never mutate the original');
	assert.deepEqual(o.mergeProjectSettings({}, { testTimeoutSec: undefined }), {});
});
