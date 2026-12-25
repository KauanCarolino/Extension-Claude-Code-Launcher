'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture, entry, writeLog, OUT } = require('./helpers/changes-fixture.cjs');
const { changesSummary } = require(path.join(OUT, 'changes-view.js'));

test('o resumo agrupa por pedido, soma edições do mesmo arquivo e cita a explicação do Claude', () => {
	const item = (file, fields = {}) => ({ file, dir: 'src', action: 'Editou', added: 1, removed: 0, status: null, requestId: 'r1', request: 'Corrija o login', reason: null, ...fields });
	const text = changesSummary([
		item('a.ts', { reason: 'Vou validar o token.\n\nDetalhes que não entram.' }),
		item('a.ts', { added: 2, removed: 3, status: 'accepted', reason: 'Vou validar o token.' }),
		item('b`x.ts', { action: 'Mudou por comando', status: 'rejected' }),
		item('c.ts', { requestId: null, request: null, dir: '' }),
	]);
	assert.equal(text, [
		'## Mudanças da IA', '',
		'### Pedido: Corrija o login', '',
		'- `src/a.ts` — Editou (2 edições) · +3 −3 · aceita',
		"- `src/b'x.ts` — Mudou por comando · +1 · recusada", '',
		'> Vou validar o token.', '',
		'### Outras mudanças', '',
		'- `c.ts` — Editou · +1 · pendente', '',
	].join('\n'));
});

test('aceitar um pedido mantém só os arquivos cujas mudanças vieram todas dele, e o resumo vai para a área de transferência', async (t) => {
	const f = fixture(t);
	const items = [entry(f.root, 'one'), entry(f.root, 'two'), entry(f.root, 'mixed-old', 'mixed.txt', '2026-11-19T11:00:00.000Z'), entry(f.root, 'mixed-new', 'mixed.txt')];
	items[3].before = { exists: true, text: 'after', large: false };
	for (const item of items) { fs.writeFileSync(item.file, 'after'); }
	writeLog(f, items); await f.store(); f.controller.entries = await f.controller.loadEntries();
	for (const id of ['one', 'two', 'mixed-new']) { f.controller.meta.requestCache.set(id, { id: 'r1', text: 'Pedido um' }); }
	f.controller.meta.requestCache.set('mixed-old', { id: 'r0', text: 'Pedido antigo' });
	await f.controller.handleMessage({ command: 'acceptRequest', request: 'r1' }, { postMessage: async () => undefined }, false);
	assert.equal(f.controller.status.get('one'), 'accepted'); assert.equal(f.controller.status.get('two'), 'accepted');
	assert.equal(f.controller.status.has('mixed-new'), false, 'mixed.txt tem mudança de outro pedido e fica pendente');
	assert.equal(fs.readFileSync(path.join(f.root, 'one.txt'), 'utf8'), 'after');
	let copied;
	f.vscode.env = { clipboard: { writeText: async (text) => { copied = text; } } };
	await f.controller.handleMessage({ command: 'copySummary' }, { postMessage: async () => undefined }, false);
	assert.match(copied, /^## Mudanças da IA\n/);
	assert.match(copied, /### Pedido: Pedido um[\s\S]*`one\.txt`[\s\S]*aceita/);
	assert.match(f.messages.at(-1), /Resumo de 3 arquivos copiado/);
});

test('voltar a conversa desfaz só o que veio depois dela, e deixa o que foi aceito, editado à mão ou mudado por outra conversa', async (t) => {
	const f = fixture(t), at = (minute) => `2026-11-19T12:0${minute}:00.000Z`, snap = (text) => ({ exists: true, text, large: false });
	const make = (id, name, minute, before, after, fields) => ({ ...entry(f.root, id, name, at(minute)), before: snap(before), after: snap(after), session: 's', ...fields });
	writeLog(f, [make('m1', 'mix.txt', 1, 'v0', 'v1'), make('m2', 'mix.txt', 5, 'v1', 'v2'), make('old', 'old.txt', 1, 'v0', 'v1'),
		make('tool', 'tool.txt', 5, 'v0', 'v1', { session: 'anterior', toolUseId: 'toolu_1' }), make('ok', 'ok.txt', 5, 'v0', 'v1'), make('hand', 'hand.txt', 5, 'v0', 'v1'),
		make('x1', 'other.txt', 5, 'v0', 'v1'), make('x2', 'other.txt', 6, 'v1', 'v2', { session: 'outra' })]);
	const file = (name) => path.join(f.root, name), read = (name) => fs.readFileSync(file(name), 'utf8');
	for (const [name, text] of Object.entries({ 'mix.txt': 'v2', 'old.txt': 'v1', 'tool.txt': 'v1', 'ok.txt': 'v1', 'hand.txt': 'meu', 'other.txt': 'v2' })) { fs.writeFileSync(file(name), text); }
	const content = async (name) => ({ kind: 'text', text: fs.readFileSync(name, 'utf8') });
	f.controller.resourceAdapter = () => ({ read: content, readPersisted: content, write: async (name, target) => fs.writeFileSync(name, target.text) });
	await f.store(); f.controller.entries = await f.controller.loadEntries();
	await f.controller.executeReviewDecision(file('ok.txt'), { action: 'accept' });
	const names = (list) => list.map((name) => path.basename(name)).sort();
	const plan = await f.controller.rewindPlan('s', { time: Date.parse(at(3)), tools: ['toolu_1'] });
	assert.deepEqual([names(plan.ready.map((item) => item.file)), names(plan.blocked), names(plan.accepted)], [['mix.txt', 'tool.txt'], ['hand.txt', 'other.txt'], ['ok.txt']]);
	await f.controller.rewindFiles(plan);
	assert.deepEqual(['mix.txt', 'old.txt', 'tool.txt', 'ok.txt', 'hand.txt', 'other.txt'].map(read), ['v1', 'v1', 'v0', 'v1', 'meu', 'v2']);
	assert.deepEqual(['m1', 'm2', 'old', 'tool'].map((id) => f.controller.status.get(id)), [undefined, 'rejected', undefined, 'rejected']);
});

test('o resumo mantém "Criou" quando o pedido criou o arquivo e depois o editou, mas não se ele foi apagado', () => {
	const step = (action, fields = {}) => ({ file: 'a.ts', dir: '', action, created: action === 'Criou', deleted: action === 'Apagou', added: 0, removed: 0, status: null, requestId: 'r', request: 'Pedido', reason: null, ...fields });
	const line = (...actions) => changesSummary(actions.map((action) => step(action))).split('\n').find((text) => text.startsWith('- ')).split(' — ')[1];
	assert.equal(line('Criou', 'Editou', 'Reescreveu'), 'Criou (3 edições) · pendente');
	assert.equal(line('Editou', 'Reescreveu'), 'Reescreveu (2 edições) · pendente');
	assert.equal(line('Criou', 'Editou', 'Apagou'), 'Apagou (3 edições) · pendente');
	assert.equal(line('Criou', 'Apagou', 'Criou', 'Editou'), 'Criou (4 edições) · pendente');
});

test('copiar o resumo de um arquivo criado e depois editado diz que ele foi criado', async (t) => {
	const f = fixture(t), snap = (text) => ({ exists: text !== undefined, text: text ?? null, large: false }); let copied;
	f.controller.entries = [{ ...entry(f.root, 'edit', 'new.txt'), tool: 'Edit', before: snap('v1'), after: snap('v2') }, { ...entry(f.root, 'create', 'new.txt'), tool: 'Write', before: snap(), after: snap('v1') }];
	f.vscode.env = { clipboard: { writeText: async (text) => { copied = text; } } };
	await f.controller.copySummary(); assert.match(copied, /`new\.txt` — Criou \(2 edições\)/);
	f.controller.entries.unshift({ ...entry(f.root, 'delete', 'new.txt'), tool: 'Command', before: snap('v2'), after: snap() });
	await f.controller.copySummary(); assert.match(copied, /`new\.txt` — Mudou por comando \(3 edições\)/);
});

test('desfazer um pedido sem nenhum arquivo só dele avisa, sem pedir confirmação', async (t) => {
	const f = fixture(t), snap = (text) => ({ exists: true, text, large: false });
	const items = [{ ...entry(f.root, 'old', 'mixed.txt'), before: snap('v0'), after: snap('v1') }, { ...entry(f.root, 'new', 'mixed.txt', '2026-11-19T12:01:00.000Z'), before: snap('v1'), after: snap('v2') }];
	fs.writeFileSync(items[0].file, 'v2'); writeLog(f, items); await f.store(); f.controller.entries = await f.controller.loadEntries();
	f.controller.meta.requestCache.set('old', { id: 'r0', text: 'Pedido antigo' }); f.controller.meta.requestCache.set('new', { id: 'r1', text: 'Pedido um' });
	await f.controller.handleMessage({ command: 'rejectRequest', request: 'r1' }, { postMessage: async () => undefined }, false);
	assert.deepEqual(f.warnings, []); assert.match(f.messages.at(-1), /mudanças de outros pedidos/);
	assert.equal(fs.readFileSync(items[0].file, 'utf8'), 'v2');
});
