// Testes das regras puras: chave de arquivo, snapshots e cópias citadas no log.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
	fileKey, referencedBlobs, resolveSnapshot,
} = require('../out/logic.js');

function snap(text) {
	return text === undefined ? { exists: false, text: null, large: false } : { exists: true, text, large: false };
}

test('fileKey ignora barras e, onde o disco não diferencia, maiúsculas', () => {
	assert.equal(fileKey('C:\\Proj\\A.ts', true), fileKey('c:/proj/a.ts', true));
});

test('fileKey diferencia maiúsculas em disco que diferencia (Linux)', () => {
	assert.notEqual(fileKey('/proj/A.ts', false), fileKey('/proj/a.ts', false));
	assert.equal(fileKey('/proj\\a.ts', false), fileKey('/proj/a.ts', false));
});

const HASH = 'a'.repeat(40);

test('resolveSnapshot preenche o texto a partir do blob', () => {
	const blobs = new Map([[HASH, 'conteúdo']]);
	const get = (hash) => blobs.get(hash);
	assert.deepEqual(resolveSnapshot({ exists: true, text: null, large: false, hash: HASH }, get), {
		exists: true, text: 'conteúdo', large: false, hash: HASH,
	});
	// Log antigo, com o texto dentro da linha: fica como está.
	assert.equal(resolveSnapshot(snap('inline'), get).text, 'inline');
	assert.equal(resolveSnapshot(null, get), null);
});

test('resolveSnapshot sem o blob deixa o snapshot desconhecido (recusar pula o arquivo)', () => {
	const before = resolveSnapshot({ exists: true, text: null, large: false, hash: HASH }, () => undefined);
	assert.equal(before.text, null);
});

test('resolveSnapshot ignora hash que não é sha1 (não monta caminho com texto do log)', () => {
	let asked = false;
	resolveSnapshot({ exists: true, text: null, large: false, hash: '../../segredo' }, () => {
		asked = true;
		return 'x';
	});
	assert.equal(asked, false);
});

test('referencedBlobs junta os hashes citados no log', () => {
	const other = 'b'.repeat(40);
	const lines = [
		JSON.stringify({ id: '1', before: { exists: true, text: null, large: false, hash: HASH }, after: null }),
		JSON.stringify({ id: '2', before: { exists: false, text: null, large: false }, after: { exists: true, hash: other } }),
		'{"id":"3","before":{"hash":"incomple',
		'',
	];
	assert.deepEqual([...referencedBlobs(lines)].sort(), [HASH, other]);
});

// Rótulo que o webview oficial (2.1.329) põe na aba: no máximo 25 caracteres, 24 + "…" acima disso.
const officialTabLabel = (summary) => !summary ? 'Claude Code' : summary.length > 25 ? summary.substring(0, 24) + '…' : summary;

test('matchChatSessions associa a aba às conversas pelo título, sem desempatar títulos repetidos', () => {
	const { matchChatSessions } = require('../out/logic.js');
	const sessions = [
		{ id: 'velha', title: 'Corrigir login', updated: 1 },
		{ id: 'nova', title: 'Corrigir login', updated: 3 },
		{ id: 'outra', title: 'Outra coisa', updated: 2 },
		{ id: 'nova', title: 'Corrigir login', updated: 3 },
	];
	assert.deepEqual(matchChatSessions('Corrigir login', sessions), { sessions: ['nova', 'velha'], title: 'Corrigir login', elsewhere: [] });
	assert.deepEqual(matchChatSessions('  Outra coisa ', sessions), { sessions: ['outra'], title: 'Outra coisa', elsewhere: [] });
	assert.equal(matchChatSessions('Corrigir', sessions), null, 'título parcial sem o "…" da aba não conta');
	assert.equal(matchChatSessions('', sessions), null);
	assert.equal(matchChatSessions('   ', [{ id: 'x', title: '   ', updated: 1 }]), null, 'aba sem título mostra tudo');
	assert.equal(matchChatSessions('Qualquer', []), null);
});

test('o rótulo cortado pela aba oficial ainda identifica a conversa, por qualquer título que ela já teve', () => {
	const { matchChatSessions, sessionsForTabLabel } = require('../out/logic.js');
	const long = 'Ajustar o painel de mudanças por conversa';
	assert.equal(officialTabLabel(long), 'Ajustar o painel de muda…');
	const sessions = [
		{ id: 'longa', title: long, updated: 2, aliases: [long, 'pode mexer no painel?'] },
		{ id: 'parecida', title: 'Ajustar o painel', updated: 3, aliases: ['Ajustar o painel'] },
		// Transcript ainda sem ai-title: o launcher a conhece pela 1ª mensagem; a aba já mostra o título gerado.
		{ id: 'cedo', title: 'oi', updated: 4, aliases: ['oi'] },
	];
	assert.deepEqual(sessionsForTabLabel(officialTabLabel(long), sessions), ['longa'], 'prefixo de 24 caracteres, só em títulos mais longos');
	assert.deepEqual(sessionsForTabLabel('pode mexer no painel?', sessions), ['longa'], 'a aba mostra a 1ª mensagem antes do título gerado');
	assert.deepEqual(sessionsForTabLabel('oi', sessions), ['cedo']);
	assert.deepEqual(sessionsForTabLabel('Claude Code', [{ id: 'x', title: 'Claude Code', updated: 1 }]), [], 'aba ainda vazia não identifica conversa');
	assert.deepEqual(sessionsForTabLabel('linha  com\nquebra', [{ id: 'q', title: 'x', updated: 1, aliases: ['linha com quebra'] }]), ['q']);
	assert.equal(matchChatSessions(officialTabLabel('Ajustar o painel'), sessions).sessions[0], 'parecida', 'título curto cabe inteiro e é comparado exatamente');
});

test('conversas de outras abas abertas formam elsewhere, sem incluir as da aba em foco', () => {
	const { matchChatSessions } = require('../out/logic.js');
	const sessions = [{ id: 'A', title: 'Conversa A', updated: 1 }, { id: 'B', title: 'Conversa B', updated: 2 }, { id: 'A2', title: 'Conversa A', updated: 3 }];
	assert.deepEqual(matchChatSessions('Conversa A', sessions, ['Conversa B', 'Conversa A', 'Claude Code', 'Desconhecida']),
		{ sessions: ['A2', 'A'], title: 'Conversa A', elsewhere: ['B'] });
	assert.equal(matchChatSessions('Desconhecida', sessions, ['Conversa B']), null);
});
