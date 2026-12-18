'use strict';
// Invariantes de segurança revisadas: hook de captura, escrita de estado e resultados de revisão.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const HOOK = path.join(__dirname, '..', 'hooks', 'record-change.js');
const { ReviewStore } = require('../out/review-store.js');
const { writeOwnedFile } = require('../out/owned-file.js');
const { reviewResultReason, blockedReviewResult } = require('../out/review-results.js');

async function fixture(t) {
	// No macOS o tmpdir passa por link simbólico (/var -> /private/var), que a extensão recusa como armazenamento.
	const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-audit-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	return root;
}

test('o hook só usa módulos nativos do Node, nunca importa src/ nem aprova ferramenta', () => {
	const source = fs.readFileSync(HOOK, 'utf8');
	const requires = [...source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((match) => match[1]);
	assert.ok(requires.length > 0);
	for (const name of requires) { assert.ok(name.startsWith('node:'), `import não nativo: ${name}`); }
	assert.equal(/src[\\/]/.test(source.replace(/^#![^\n]*/, '').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')), false, 'o hook não pode referenciar src/');
	assert.equal(/permissionDecision|"allow"|'allow'|hookSpecificOutput/.test(source), false, 'o hook não aprova ferramenta');
});

test('a escrita de arquivo próprio é atômica: troca por rename e recusa conteúdo concorrente', async (t) => {
	const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'owned-file.ts'), 'utf8');
	assert.match(source, /renameSync|rename\(/, 'a troca precisa ser um rename');
	const root = await fixture(t);
	const store = await ReviewStore.open(root);
	t.after(() => store.close());
	const file = path.join(root, 'owned.json');
	const none = () => false;
	await writeOwnedFile(store, file, 'one', undefined, { cancelled: none });
	await assert.rejects(writeOwnedFile(store, file, 'two', 'stale', { cancelled: none }), /stateChanged/);
	assert.equal(fs.readFileSync(file, 'utf8'), 'one');
	assert.deepEqual(fs.readdirSync(root).filter((name) => name.endsWith('.tmp')), [], 'sem temporário sobrando');
});

test('resultados de revisão rejeitam entrada inválida e não vazam motivos desconhecidos', () => {
	assert.equal(reviewResultReason('motivoInventado'), 'operationFailed');
	assert.equal(reviewResultReason(null), 'operationFailed');
	assert.equal(reviewResultReason({ code: 'EACCES' }), 'permissionDenied');
	assert.equal(reviewResultReason({ code: 'ENOSPC' }), 'storageFull');
	const result = blockedReviewResult('/x/a.txt', ['a'], 'accept', { code: 'ENOENT', message: '/segredo/caminho' });
	assert.equal(result.reason, 'operationFailed');
	assert.equal(result.outcome, 'blocked');
	assert.equal(result.content, 'unchanged');
	assert.equal(result.decision, 'notPersisted');
	assert.equal(JSON.stringify(result).includes('/segredo'), false);
});

test('o antes distingue texto sem cópia por orçamento de conteúdo ilegível', async (t) => {
	const hook = require(HOOK);
	for (const unreadable of [false, true]) {
		const root = await fixture(t), file = path.join(root, 'z-target.txt');
		const directory = path.join(root, '.claude', 'launcher-changes');
		fs.mkdirSync(directory, { recursive: true });
		fs.writeFileSync(path.join(directory, 'capture-policy.json'), JSON.stringify({ ...hook.DEFAULT_POLICY, maxStorageBytes: 4 * 1024 * 1024 }));
		if (!unreadable) {
			for (let i = 0; i < 4; i++) { fs.writeFileSync(path.join(root, `filler-${i}.txt`), 'a'.repeat(hook.MAX_FILE_BYTES)); }
		}
		fs.writeFileSync(file, 'b'.repeat(hook.MAX_FILE_BYTES));
		const input = { cwd: root, session_id: 'audit-turn' }, env = { CLAUDE_PROJECT_DIR: root };
		const io = { ...fs, openSync(name, ...args) {
			if (unreadable && String(name) === file) { throw Object.assign(new Error('fixture'), { code: 'EACCES' }); }
			return fs.openSync(name, ...args);
		} };
		const start = hook.runTurn('turn-start', input, { env, fs: io });
		assert.equal(start.state, 'prepared'); assert.equal(start.limited, true);
		const index = JSON.parse(fs.readFileSync(path.join(directory, 'turns', 'index.json'), 'utf8'));
		const previous = index.files['z-target.txt'];
		assert.equal(previous.mirrored, false);
		assert.equal(typeof previous.hash === 'string', !unreadable);
		fs.writeFileSync(file, 'changed\n');
		assert.equal(hook.runTurn('turn-end', input, { env }).state, 'recorded');
		const entries = fs.readFileSync(path.join(directory, 'log.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
		const entry = entries.find((item) => item.file === file);
		assert.ok(entry);
		assert.deepEqual(entry.before, unreadable ? null : { exists: true, text: null, large: false });
		assert.equal(fs.readFileSync(path.join(directory, 'blobs', `${entry.after.hash}.txt`), 'utf8'), 'changed\n');
	}
});
