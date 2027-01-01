// Captura do turno: o que comandos e outras ferramentas mudaram entre o pedido e o fim da resposta.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const HOOK = path.join(__dirname, '..', 'hooks', 'record-change.js');
const hook = require(HOOK);
const SESSION = '5d2c3a4e-0000-4000-8000-000000000001';

function project(t) {
	const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-turn-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	return root;
}
function write(root, relative, text, time) {
	const file = path.join(root, relative);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
	// Data explícita: o teste não depende da resolução do relógio do sistema de arquivos.
	if (time) { fs.utimesSync(file, time, time); }
	return file;
}
const dir = (root) => path.join(root, '.claude', 'launcher-changes');
const sha1 = (text) => crypto.createHash('sha1').update(text, 'utf8').digest('hex');
const later = (seconds) => new Date(Date.now() + seconds * 1000);
function turn(root, phase, extra = {}) {
	return hook.runTurn(phase, { session_id: SESSION, cwd: root, transcript_path: path.join(root, 't.jsonl'), ...extra }, { env: { CLAUDE_PROJECT_DIR: root } });
}
function log(root) {
	const file = path.join(dir(root), 'log.jsonl');
	return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
}
const blob = (root, hash) => fs.readFileSync(path.join(dir(root), 'blobs', hash + '.txt'), 'utf8');

test('o fim do turno registra o que um comando criou, mudou e apagou, com antes e depois revisáveis', (t) => {
	const root = project(t);
	write(root, 'src/a.txt', 'antes\n'); write(root, 'velho.txt', 'vai sumir\n');
	assert.equal(turn(root, 'turn-start').state, 'prepared');
	write(root, 'src/a.txt', 'depois do formatador\n', later(5));
	write(root, 'novo.txt', 'gerado\n');
	fs.rmSync(path.join(root, 'velho.txt'));
	const result = turn(root, 'turn-end');
	assert.equal(result.state, 'recorded'); assert.equal(result.changes, 3);
	const byFile = Object.fromEntries(log(root).map((entry) => [path.relative(root, entry.file), entry]));
	assert.deepEqual(Object.keys(byFile).sort(), ['novo.txt', path.join('src', 'a.txt'), 'velho.txt']);
	for (const entry of Object.values(byFile)) {
		assert.equal(entry.tool, 'Command'); assert.equal(entry.session, SESSION); assert.equal(entry.toolUseId, null);
		assert.equal(entry.transcript, path.join(root, 't.jsonl')); assert.match(entry.id, /^[a-f0-9]{32}$/);
	}
	const changed = byFile[path.join('src', 'a.txt')];
	assert.equal(blob(root, changed.before.hash), 'antes\n'); assert.equal(blob(root, changed.after.hash), 'depois do formatador\n');
	assert.deepEqual(byFile['novo.txt'].before, { exists: false, text: null, large: false });
	assert.equal(blob(root, byFile['novo.txt'].after.hash), 'gerado\n');
	assert.equal(blob(root, byFile['velho.txt'].before.hash), 'vai sumir\n');
	assert.deepEqual(byFile['velho.txt'].after, { exists: false, text: null, large: false });
	// Um segundo Stop no mesmo turno só registra o que mudou depois do primeiro.
	assert.equal(turn(root, 'turn-end').state, 'unchanged');
	write(root, 'novo.txt', 'gerado de novo\n', later(9));
	const again = turn(root, 'turn-end');
	assert.equal(again.changes, 1);
	const last = log(root).at(-1);
	assert.equal(blob(root, last.before.hash), 'gerado\n'); assert.equal(blob(root, last.after.hash), 'gerado de novo\n');
});

test('edições já capturadas pelo Edit/Write não se repetem; um comando depois delas parte do estado editado', (t) => {
	const root = project(t);
	write(root, 'b.txt', 'um\n'); write(root, 'c.txt', 'x\n');
	turn(root, 'turn-start');
	for (const [file, next] of [['b.txt', 'dois\n'], ['c.txt', 'y\n']]) {
		const input = { session_id: SESSION, cwd: root, tool_name: 'Write', tool_input: { file_path: path.join(root, file), content: next }, tool_use_id: 'toolu_' + file };
		hook.run('pre', input, { env: { CLAUDE_PROJECT_DIR: root } });
		write(root, file, next, later(3));
		hook.run('post', input, { env: { CLAUDE_PROJECT_DIR: root } });
	}
	// Um formatador mexe em c.txt depois da edição do Claude.
	write(root, 'c.txt', 'y formatado\n', later(6));
	assert.equal(turn(root, 'turn-end').changes, 1);
	const entries = log(root), command = entries.at(-1);
	assert.deepEqual(entries.map((entry) => entry.tool), ['Write', 'Write', 'Command']);
	assert.equal(path.basename(command.file), 'c.txt');
	assert.equal(blob(root, command.before.hash), 'y\n', 'o antes do comando é o depois da edição capturada');
	assert.equal(blob(root, command.after.hash), 'y formatado\n');
});

test('um comando antes de outra edição do mesmo arquivo não se perde: a linha do tempo fica completa', (t) => {
	const root = project(t); let clock = 0;
	const command = (relative, text) => write(root, relative, text, later(clock += 5));
	const edit = (relative, text, id) => {
		const input = { session_id: SESSION, cwd: root, tool_name: 'Write', tool_use_id: id, tool_input: { file_path: path.join(root, relative), content: text } };
		assert.equal(hook.run('pre', input, { env: { CLAUDE_PROJECT_DIR: root } }).state, 'prepared');
		command(relative, text);
		assert.equal(hook.run('post', input, { env: { CLAUDE_PROJECT_DIR: root } }).state, 'recorded');
	};
	const text = (side) => (side.exists ? blob(root, side.hash) : '(ausente)');
	const timeline = (relative) => log(root).filter((entry) => entry.file === path.join(root, relative)).map((entry) => [entry.tool, text(entry.before), text(entry.after)].join(' '));
	write(root, 'a.txt', 'original'); write(root, 'b.txt', 'b'); write(root, '.gitignore', 'fora.txt\n');
	assert.equal(turn(root, 'turn-start').state, 'prepared');
	command('a.txt', 'comando'); edit('a.txt', 'edit1', 'e1');
	edit('a.txt', 'edit2', 'e2');
	command('a.txt', 'comando2'); edit('a.txt', 'edit3', 'e3');
	command('novo.txt', 'gerado'); edit('novo.txt', 'editado', 'e4');
	fs.rmSync(path.join(root, 'b.txt')); edit('b.txt', 'b de novo', 'e5');
	command('fora.txt', 'ignorado'); edit('fora.txt', 'ignorado editado', 'e6');
	command('a.txt', 'comando3');
	turn(root, 'turn-end');
	assert.deepEqual(timeline('a.txt'), ['Command original comando', 'Write comando edit1', 'Write edit1 edit2', 'Command edit2 comando2', 'Write comando2 edit3', 'Command edit3 comando3']);
	assert.deepEqual(timeline('novo.txt'), ['Command (ausente) gerado', 'Write gerado editado']);
	assert.deepEqual(timeline('b.txt'), ['Command b (ausente)', 'Write (ausente) b de novo']);
	assert.deepEqual(timeline('fora.txt'), ['Write ignorado ignorado editado']);
});

test('o registro antes da edição não toma por comando a edição que outro subagente ainda não terminou', (t) => {
	const root = project(t), env = { env: { CLAUDE_PROJECT_DIR: root } };
	const input = (relative, text) => ({ session_id: SESSION, cwd: root, tool_name: 'Write', tool_use_id: relative, tool_input: { file_path: path.join(root, relative), content: text } });
	write(root, 'a.txt', 'a'); write(root, 'b.txt', 'b'); write(root, 'c.txt', 'c'); turn(root, 'turn-start');
	hook.run('pre', input('b.txt', 'b editado'), env); write(root, 'b.txt', 'b editado', later(5));
	write(root, 'a.txt', 'a comando', later(5)); write(root, 'c.txt', 'c comando', later(5));
	hook.run('pre', input('a.txt', 'a editado'), env); write(root, 'a.txt', 'a editado', later(10));
	hook.run('post', input('b.txt', 'b editado'), env); hook.run('post', input('a.txt', 'a editado'), env);
	turn(root, 'turn-end');
	assert.deepEqual(log(root).map((entry) => `${entry.tool} ${path.basename(entry.file)}`), ['Command a.txt', 'Write b.txt', 'Write a.txt', 'Command c.txt']);
});

test('sem comando entre as edições, ou sem o início do turno, nada além da edição é registrado', (t) => {
	const root = project(t), file = write(root, 'a.txt', 'original');
	const edit = (text, id) => { const input = { session_id: SESSION, cwd: root, tool_name: 'Write', tool_use_id: id, tool_input: { file_path: file, content: text } };
		hook.run('pre', input, { env: { CLAUDE_PROJECT_DIR: root } }); write(root, 'a.txt', text, later(5)); hook.run('post', input, { env: { CLAUDE_PROJECT_DIR: root } }); };
	write(root, 'a.txt', 'antes do turno', later(2)); edit('sem turno', 's1');
	assert.deepEqual(log(root).map((entry) => entry.tool), ['Write']);
	turn(root, 'turn-start');
	edit('um', 's2'); edit('dois', 's3'); turn(root, 'turn-end');
	assert.deepEqual(log(root).map((entry) => entry.tool), ['Write', 'Write', 'Write']);
});

test('controle de versão, dependências, .gitignore da raiz, exclusões de privacidade e binários ficam de fora', (t) => {
	const root = project(t);
	write(root, '.gitignore', '# saída\ndist/\n*.log\n/raiz-apenas.txt\n!importante.log\n');
	for (const relative of ['.git/HEAD', 'node_modules/pkg/index.js', 'dist/app.js', 'logs/run.log', 'raiz-apenas.txt', '.env', 'keep.txt']) { write(root, relative, 'v1\n'); }
	write(root, 'imagem.bin', Buffer.from([0xff, 0xfe, 0x00, 0x81]));
	turn(root, 'turn-start');
	const time = later(5);
	for (const relative of ['.git/HEAD', 'node_modules/pkg/index.js', 'dist/app.js', 'logs/run.log', 'raiz-apenas.txt', '.env', 'keep.txt']) { write(root, relative, 'v2\n', time); }
	write(root, 'imagem.bin', Buffer.from([0xff, 0xfe, 0x00, 0x82, 0x90]), time);
	write(root, 'sub/raiz-apenas.txt', 'fora da raiz conta\n', time);
	turn(root, 'turn-end');
	assert.deepEqual(log(root).map((entry) => path.relative(root, entry.file)).sort(), ['keep.txt', path.join('sub', 'raiz-apenas.txt')]);
	assert.equal(JSON.stringify(log(root)).includes('.env'), false);
});

test('captura pausada, manutenção, sessão sem início e manifesto adulterado não gravam nada', (t) => {
	const root = project(t);
	write(root, 'a.txt', '1\n');
	assert.equal(turn(root, 'turn-end').state, 'ignored', 'sem turn-start não há com o que comparar');
	fs.mkdirSync(dir(root), { recursive: true });
	const policy = { schemaVersion: 1, generation: 'g1', paused: true, excludedPatterns: [], maxStorageBytes: 64 * 1024 * 1024, retentionDays: 30 };
	fs.writeFileSync(path.join(dir(root), 'capture-policy.json'), JSON.stringify(policy));
	assert.equal(turn(root, 'turn-start').code, 'capturePaused');
	assert.equal(fs.existsSync(path.join(dir(root), 'turns')), false);
	fs.writeFileSync(path.join(dir(root), 'capture-policy.json'), JSON.stringify({ ...policy, paused: false }));
	fs.writeFileSync(path.join(dir(root), hook.CAPTURE_MAINTENANCE_FILE), '{}');
	assert.equal(turn(root, 'turn-start').code, 'captureMaintenance');
	fs.rmSync(path.join(dir(root), hook.CAPTURE_MAINTENANCE_FILE));
	assert.equal(turn(root, 'turn-start').state, 'prepared');
	const manifest = fs.readdirSync(path.join(dir(root), 'turns')).find((name) => name !== 'index.json');
	const file = path.join(dir(root), 'turns', manifest);
	const value = JSON.parse(fs.readFileSync(file, 'utf8'));
	value.files['../fora.txt'] = { size: 1, mtimeMs: 1, hash: null, mirrored: false };
	fs.writeFileSync(file, JSON.stringify(value));
	write(root, 'a.txt', '2\n', later(5));
	assert.deepEqual(turn(root, 'turn-end'), { state: 'blocked', code: 'invalidPending' });
	assert.deepEqual(log(root), []);
	assert.deepEqual(fs.readdirSync(path.join(dir(root), 'active')), [], 'a lease sai mesmo quando o turno é recusado');
	assert.equal(hook.runTurn('turn-start', { cwd: root }).state, 'ignored', 'sem session_id não há turno');
	assert.equal(hook.runTurn('pre', { session_id: SESSION, cwd: root }).state, 'ignored');
});

test('as cópias do início do turno respeitam o orçamento e as antigas sem referência são recolhidas', (t) => {
	const root = project(t);
	write(root, 'a.txt', 'atual\n');
	fs.mkdirSync(path.join(dir(root), 'turn-blobs'), { recursive: true });
	const stale = path.join(dir(root), 'turn-blobs', sha1('sem uso\n') + '.txt');
	const recent = path.join(dir(root), 'turn-blobs', sha1('recente\n') + '.txt');
	fs.writeFileSync(stale, 'sem uso\n'); fs.utimesSync(stale, new Date(1000), new Date(1000));
	fs.writeFileSync(recent, 'recente\n');
	turn(root, 'turn-start');
	assert.equal(fs.existsSync(stale), false); assert.equal(fs.existsSync(recent), true, 'cópia recente fica: outro turno pode estar gravando');
	assert.equal(fs.readFileSync(path.join(dir(root), 'turn-blobs', sha1('atual\n') + '.txt'), 'utf8'), 'atual\n');
	// A coleta relê o manifesto de cada conversa: no pedido seguinte ela espera; uma hora depois, roda de novo.
	fs.writeFileSync(stale, 'sem uso\n'); fs.utimesSync(stale, new Date(1000), new Date(1000));
	turn(root, 'turn-start');
	assert.equal(fs.existsSync(stale), true, 'sem coleta dentro da mesma hora');
	const index = path.join(dir(root), 'turns', 'index.json'), saved = JSON.parse(fs.readFileSync(index, 'utf8'));
	fs.writeFileSync(index, JSON.stringify({ ...saved, collectedAt: saved.collectedAt - 60 * 60 * 1000 }));
	turn(root, 'turn-start');
	assert.equal(fs.existsSync(stale), false);
	// Orçamento de 2 MiB: metade fica para as cópias do turno; o terceiro arquivo já não cabe nela.
	const small = project(t);
	for (const name of ['a.txt', 'b.txt', 'c.txt']) { write(small, name, name[0].repeat(400 * 1024)); }
	fs.mkdirSync(dir(small), { recursive: true });
	fs.writeFileSync(path.join(dir(small), 'capture-policy.json'), JSON.stringify({ schemaVersion: 1, generation: 'g', paused: false, excludedPatterns: [], maxStorageBytes: 2 * 1024 * 1024, retentionDays: 30 }));
	assert.equal(turn(small, 'turn-start').limited, true);
	write(small, 'c.txt', 'mudou\n', later(5));
	assert.equal(turn(small, 'turn-end').changes, 1);
	assert.deepEqual(log(small)[0].before, { exists: true, text: null, large: false }, 'sem cópia, o antes fica desconhecido em vez de inventado');
});

test('a coleta de uma conversa não leva a cópia que só o turno de outra conversa cita', (t) => {
	const root = project(t), mirror = path.join(dir(root), 'turn-blobs');
	write(root, 'a.txt', 'antes\n'); turn(root, 'turn-start');
	write(root, 'a.txt', 'comando\n', later(5));
	for (const name of fs.readdirSync(mirror)) { fs.utimesSync(path.join(mirror, name), new Date(1000), new Date(1000)); }
	const index = path.join(dir(root), 'turns', 'index.json'), saved = JSON.parse(fs.readFileSync(index, 'utf8'));
	fs.writeFileSync(index, JSON.stringify({ ...saved, collectedAt: saved.collectedAt - 60 * 60 * 1000 }));
	assert.equal(turn(root, 'turn-start', { session_id: 'outra-conversa' }).state, 'prepared');
	turn(root, 'turn-end');
	assert.equal(blob(root, log(root)[0].before.hash), 'antes\n');
});

test('como processo, o hook do turno não escreve nada na saída (o UserPromptSubmit a mandaria ao Claude)', (t) => {
	const root = project(t);
	write(root, 'a.txt', '1\n');
	for (const phase of hook.TURN_PHASES) {
		const result = spawnSync(process.execPath, [HOOK, phase], { input: JSON.stringify({ session_id: SESSION, cwd: root, prompt: 'faça algo' }),
			encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
		assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout, ''); assert.equal(result.stderr, '');
	}
	assert.equal(fs.readdirSync(path.join(dir(root), 'turns')).length, 2, 'manifesto da conversa e índice');
});

test('as regras do .gitignore seguem o git: âncoras, só pastas, negação, classes, ** e escapes', () => {
	const rules = hook.gitignoreRules('dist/\n/build\na/b\n*.log\n!x.log\n[ab].txt\nfoo[!0-9]\ndocs/**/*.tmp\n\\#literal\n\\!bang\ntrail \\ \n# c\n../fora\n\n');
	const layers = [{ base: '', rules }];
	const ignored = (relative, isDirectory = false) => hook.gitignored(relative, isDirectory, layers);
	assert.equal(rules.length, 11, 'comentário, linha vazia e ../ ficam de fora');
	assert.equal(ignored('dist', true), true); assert.equal(ignored('dist'), false, 'dist/ vale só para pastas');
	assert.equal(ignored('sub/dist', true), true, 'sem barra no meio, vale em qualquer nível');
	assert.equal(ignored('build'), true); assert.equal(ignored('sub/build'), false, '/build só na pasta do .gitignore');
	assert.equal(ignored('a/b'), true); assert.equal(ignored('x/a/b'), false, 'barra no meio prende à pasta');
	assert.equal(ignored('logs/run.log'), true); assert.equal(ignored('x.log'), false, 'a negação depois reinclui');
	assert.equal(ignored('a.txt'), true); assert.equal(ignored('c.txt'), false);
	assert.equal(ignored('foox'), true); assert.equal(ignored('foo1'), false);
	assert.equal(ignored('docs/a.tmp'), true); assert.equal(ignored('docs/x/y/a.tmp'), true); assert.equal(ignored('a.tmp'), false);
	assert.equal(ignored('#literal'), true); assert.equal(ignored('!bang'), true); assert.equal(ignored('trail  '), true);
	assert.deepEqual(hook.gitignoreRules('[sem-fim\n'), hook.gitignoreRules('\\[sem-fim\n'), 'colchete sem fim é literal');
});

test('cada pasta usa o próprio .gitignore, e o mais fundo decide (inclusive reincluindo)', (t) => {
	const root = project(t);
	write(root, '.gitignore', '*.gen.ts\ncache/\n');
	write(root, 'packages/web/.gitignore', '.next/\n!keep.gen.ts\n/local.txt\n');
	const paths = ['a.gen.ts', 'packages/web/.next/out.js', 'packages/web/keep.gen.ts', 'packages/web/other.gen.ts',
		'packages/web/local.txt', 'packages/web/src/local.txt', 'packages/api/.next/out.js', 'packages/api/cache/x.txt', 'keep.txt'];
	for (const relative of paths) { write(root, relative, 'v1\n'); }
	turn(root, 'turn-start');
	const time = later(5);
	for (const relative of paths) { write(root, relative, 'v2\n', time); }
	turn(root, 'turn-end');
	assert.deepEqual(log(root).map((entry) => path.relative(root, entry.file).split(path.sep).join('/')).sort(),
		['keep.txt', 'packages/api/.next/out.js', 'packages/web/keep.gen.ts', 'packages/web/src/local.txt']);
});

/** Espera passar a folga entre o relógio do processo e o do disco: o que veio antes fica "antes do turno". */
const settle = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
const UNKNOWN = { exists: true, text: null, large: false };

test('um arquivo que já existia fora da lista do início nunca conta como criado pelo turno', (t) => {
	// Um .gitignore que muda no meio do turno passa a mostrar arquivos que a lista do início não tinha.
	const root = project(t);
	write(root, '.gitignore', 'data/\n'); write(root, 'data/intocado.txt', 'meu\n'); write(root, 'data/mudado.txt', 'meu\n');
	settle(); turn(root, 'turn-start');
	write(root, '.gitignore', '\n', later(5)); write(root, 'data/mudado.txt', 'do comando\n', later(5)); write(root, 'data/novo.txt', 'gerado\n');
	turn(root, 'turn-end');
	const byFile = Object.fromEntries(log(root).map((entry) => [path.basename(entry.file), entry.before]));
	assert.deepEqual(Object.keys(byFile).sort(), ['.gitignore', 'mudado.txt', 'novo.txt'], 'o intocado não é deste turno');
	assert.deepEqual(byFile['mudado.txt'], UNKNOWN, 'recusar não pode mandar para a lixeira um arquivo que já existia');
	assert.deepEqual(byFile['novo.txt'], { exists: false, text: null, large: false });

	// Com a lista do início cortada por um limite, nem um arquivo recente prova que foi criado no turno.
	const cut = project(t); let calls = 0;
	for (const name of ['a', 'b', 'c']) { write(cut, name + '/x.txt', name + '\n'); }
	settle(); const started = Date.now();
	const input = { session_id: SESSION, cwd: cut }, env = { CLAUDE_PROJECT_DIR: cut };
	assert.equal(hook.runTurn('turn-start', input, { env, now: () => (++calls > 3 ? started + hook.TURN_LIMITS.millis + 1 : started) }).limited, true);
	assert.equal(turn(cut, 'turn-end').changes, 0, 'nada mudou');
	write(cut, 'novo.txt', 'gerado\n', later(20));
	const fresh = path.join(cut, 'novo.txt');
	const io = { ...fs, lstatSync: (file) => { const stat = fs.lstatSync(file); if (file === fresh) { stat.ctimeMs += 10000; stat.birthtimeMs += 10000; } return stat; } };
	assert.equal(hook.runTurn('turn-end', input, { env, fs: io }).changes, 1);
	assert.deepEqual(log(cut)[0].before, UNKNOWN);
});

test('a edição de outra conversa, ou com o caminho escrito de outro jeito, não vira comando desta', (t) => {
	const other = '5d2c3a4e-0000-4000-8000-000000000002';
	const spellings = [(file) => file, (file) => file.split(path.sep).join('/')];
	if (process.platform === 'win32') { spellings.push((file) => file[0].toLowerCase() + file.slice(1)); }
	for (const spell of spellings) {
		const root = project(t), file = write(root, 'a.txt', '1\n');
		turn(root, 'turn-start'); turn(root, 'turn-start', { session_id: other });
		const input = { session_id: other, cwd: root, tool_name: 'Write', tool_input: { file_path: spell(file) }, tool_use_id: 'toolu_1' };
		hook.run('pre', input, { env: { CLAUDE_PROJECT_DIR: root } });
		write(root, 'a.txt', '2\n', later(5));
		hook.run('post', input, { env: { CLAUDE_PROJECT_DIR: root } });
		for (const session_id of [SESSION, other]) { assert.equal(turn(root, 'turn-end', { session_id }).changes, 0, spell(file)); }
		assert.deepEqual(log(root).map((entry) => [entry.tool, entry.file]), [['Write', file]]);
	}
});

test('uma cópia gravada pela metade é refeita em vez de travar os próximos turnos', (t) => {
	const root = project(t); write(root, 'a.txt', 'inteiro\n');
	const copy = path.join(dir(root), 'turn-blobs', sha1('inteiro\n') + '.txt');
	write(root, path.relative(root, copy), 'int');
	assert.equal(turn(root, 'turn-start').state, 'prepared');
	assert.equal(fs.readFileSync(copy, 'utf8'), 'inteiro\n');
	// Disco cheio no meio da gravação: nada com o nome final fica para trás, e o turno seguinte volta a capturar.
	const full = project(t); write(full, 'a.txt', 'inteiro\n');
	const io = { ...fs, writeFileSync: (fd, text, encoding) => {
		if (text !== 'inteiro\n') { return fs.writeFileSync(fd, text, encoding); }
		fs.writeSync(fd, 'int'); throw Object.assign(new Error('cheio'), { code: 'ENOSPC' });
	} };
	assert.equal(hook.runTurn('turn-start', { session_id: SESSION, cwd: full }, { env: { CLAUDE_PROJECT_DIR: full }, fs: io }).code, 'storageFull');
	assert.deepEqual(fs.readdirSync(path.join(dir(full), 'turn-blobs')), []);
	// O temporário de um hook morto sai na coleta depois da folga.
	const orphan = path.join(dir(full), 'turn-blobs', `${'a'.repeat(40)}.txt.123-${'b'.repeat(12)}.tmp`);
	fs.writeFileSync(orphan, 'x'); fs.utimesSync(orphan, new Date(1000), new Date(1000));
	assert.equal(turn(full, 'turn-start').state, 'prepared');
	assert.equal(fs.existsSync(orphan), false);
});

test('um BOM no .gitignore não desliga a primeira regra', () => {
	assert.equal(hook.gitignored('dist', true, [{ base: '', rules: hook.gitignoreRules('\uFEFFdist/\n') }]), true);
});

test('nome inválido ignorado pelo .gitignore não marca a varredura como incompleta', { skip: process.platform === 'win32' }, (t) => {
	const root = project(t);
	write(root, '.gitignore', '*.log\n'); write(root, '10:00.log', 'x\n'); write(root, 'velho.txt', 'vai sumir\n');
	turn(root, 'turn-start');
	fs.rmSync(path.join(root, 'velho.txt'));
	turn(root, 'turn-end');
	assert.deepEqual(log(root).map((entry) => path.basename(entry.file)), ['velho.txt']);

	// Sem estar ignorado, o nome que o formato recusa continua deixando a lista incompleta.
	const other = project(t);
	write(other, '10:00.txt', 'x\n'); write(other, 'velho.txt', 'vai sumir\n');
	turn(other, 'turn-start');
	fs.rmSync(path.join(other, 'velho.txt'));
	turn(other, 'turn-end');
	assert.deepEqual(log(other), []);
});
