// Página do chat (media/chat.js) num DOM mínimo: o que a pessoa digita, clica ou foca não se perde a cada estado.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/** `div.a[data-x="y"]`, ou várias separadas por vírgula. É só o que a página usa nos caminhos testados. */
function matches(node, selector) {
	return selector.split(', ').some((one) => {
		const [, tag, rest] = /^([a-z]*)(.*)$/.exec(one);
		return (!tag || node.tagName === tag) && (rest.match(/\.[\w-]+|\[[^\]]+\]/g) || []).every((part) => {
			if (part.startsWith('.')) { return node.classList.contains(part.slice(1)); }
			const [, name, value] = /^\[([\w-]+)(?:="(.*)")?\]$/.exec(part);
			const found = name.startsWith('data-') ? node.dataset[name.slice(5)] : name === 'type' ? node.type : name === 'open' ? (node.open ? '' : undefined) : node.attributes[name];
			return found !== undefined && (value === undefined || found === value);
		});
	});
}

function page() {
	let focused = null, listener, memo;
	class Element {
		constructor(tag) { Object.assign(this, { tagName: tag, children: [], dataset: {}, attributes: {}, events: {}, className: '', own: '', value: '', parentElement: null, hidden: false, disabled: false, selectionStart: 0, selectionEnd: 0 }); this.style = { setProperty() {} }; }
		get classList() {
			const parts = () => this.className.split(' ').filter(Boolean);
			const toggle = (name, on) => { this.className = [...parts().filter((part) => part !== name), ...(on ? [name] : [])].join(' '); };
			return { contains: (name) => parts().includes(name), add: (name) => toggle(name, true), remove: (name) => toggle(name, false), toggle };
		}
		set textContent(value) { this.replaceChildren(); this.own = String(value); }
		get textContent() { return this.own + this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join(''); }
		set innerHTML(_) { throw new Error('the chat must not build HTML from what the agent writes'); }
		get elements() { return this.children.filter((child) => typeof child !== 'string'); }
		get childElementCount() { return this.elements.length; }
		get lastElementChild() { return this.elements.at(-1) || null; }
		all() { return this.elements.flatMap((child) => [child, ...child.all()]); }
		contains(node) { return node === this || this.all().includes(node); }
		querySelectorAll(selector) { return this.all().filter((node) => matches(node, selector)); }
		querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
		matches(selector) { return matches(this, selector); }
		/** Como no navegador: o que sai da página perde o foco, mesmo que volte em seguida. */
		detach() { if (this.parentElement) { if (this.contains(focused)) { focused = null; } this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1); this.parentElement = null; } }
		adopt(node) { if (typeof node !== 'string') { node.detach(); node.parentElement = this; } return node; }
		append(...nodes) { for (const node of nodes) { this.children.push(this.adopt(node)); } }
		prepend(...nodes) { this.children.unshift(...nodes.map((node) => this.adopt(node))); }
		insertBefore(node, before) { this.adopt(node); this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node); }
		replaceChildren(...nodes) { for (const child of [...this.elements]) { child.detach(); } this.own = ''; this.children = []; this.append(...nodes); }
		replaceWith(node) { this.parentElement.insertBefore(node, this); this.detach(); }
		remove() { this.detach(); }
		setAttribute(key, value) { this.attributes[key] = String(value); }
		removeAttribute(key) { delete this.attributes[key]; }
		addEventListener(name, handler) { (this.events[name] ||= []).push(handler); }
		dispatch(name, event = {}) { for (const handler of this.events[name] || []) { handler({ preventDefault() {}, target: this, ...event }); } }
		dispatchEvent(event) { this.dispatch(event.type); }
		focus() { if (!this.disabled) { focused = this; this.dispatch('focus'); } }
		setRangeText(text) { this.value = text + this.value; }
		scrollIntoView() {}
	}
	const root = new Element('main'), messages = [], intervals = new Map();
	const document = {
		documentElement: { lang: 'pt-BR' }, body: new Element('body'), getElementById: (id) => (id === 'root' ? root : null),
		createElement: (tag) => new Element(tag), createElementNS: (_, tag) => new Element(tag), addEventListener() {},
		get activeElement() { return focused; },
	};
	const window = { addEventListener(name, handler) { if (name === 'message') { listener = handler; } } };
	const context = vm.createContext({ window, document, Intl, Event: class { constructor(type) { this.type = type; } }, setInterval(fn, ms) { intervals.set(ms, fn); }, setTimeout() {},
		HTMLDetailsElement: { [Symbol.hasInstance]: (node) => node.tagName === 'details' },
		acquireVsCodeApi: () => ({ getState: () => memo, setState: (value) => { memo = JSON.parse(JSON.stringify(value)); }, postMessage: (message) => messages.push(JSON.parse(JSON.stringify(message))) }) });
	for (const name of ['l10n.js', 'chat.js']) { vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../media', name), 'utf8'), context); }
	const send = (data) => listener({ data: JSON.parse(JSON.stringify(data)) });
	const find = (selector) => root.querySelector(selector);
	return { root, messages, send, find, tick: (ms) => intervals.get(ms)(), input: find('textarea'), drafts: () => memo?.drafts, focused: () => focused,
		state: (extra) => send({ type: 'state', tab: '1', tabs: [{ id: '1', title: '', provider: 'claude' }], provider: 'claude', models: [], commands: [], modes: [], choice: { mode: 'manual' },
			files: [], queue: [], signedOut: [], hasFolder: true, folder: 'p', ...extra }),
		items: (items = [], tab = '1') => send({ type: 'items', tab, items }),
		button: (title) => root.querySelectorAll('button').find((node) => node.title === title || node.textContent === title) };
}

test('os indicadores de uma execução persistem durante atualizações e saem ao concluir', () => {
	const ui = page();
	const tool = { kind: 'tool', by: 'claude', name: 'Bash', status: 'running', summary: 'sleep 1' };
	const tabs = [{ id: '1', title: 'Cliente', provider: 'claude', busy: true }];
	ui.items([tool]);
	ui.state({ tabs, busy: true });
	const marks = () => ['.tab-open', '.call', '.working'].map((selector) =>
		ui.find(selector).querySelector('.codicon-modifier-spin'));
	const running = marks();
	assert.ok(running.every(Boolean));
	ui.state({ tabs, busy: true, folder: 'projeto' });
	marks().forEach((mark, index) => assert.equal(mark, running[index]));
	ui.send({ type: 'item', index: 0, item: { ...tool, status: 'done' } });
	ui.state({ tabs: [{ ...tabs[0], busy: false }], busy: false });
	assert.equal(ui.find('.working'), null);
	assert.equal(ui.find('.codicon-modifier-spin'), null);
	assert.ok(ui.find('.call.done').querySelector('.codicon-check'));
});

test('o filtro de comandos continua com o texto e o foco quando os comandos do agente chegam', () => {
	const ui = page();
	ui.items(); ui.state();
	ui.button('Comandos (/)').dispatch('click');
	const filter = () => ui.find('input[type="text"]');
	filter().value = 'rev';
	filter().dispatch('input');
	ui.state({ commands: [{ text: '/review', description: '' }] });
	assert.equal(filter().value, 'rev');
	assert.equal(ui.focused(), filter());
	assert.match(ui.find('.popup').textContent, /\/review/);
	assert.doesNotMatch(ui.find('.popup').textContent, /Anexar/, 'a lista já abre filtrada');
});

test('o anexo abre direto do chat com os limites ou o compartilhamento visíveis', () => {
	const ui = page();
	ui.items(); ui.state();
	ui.send({ type: 'limits', open: true });
	ui.button('Anexar arquivos').dispatch('click');
	assert.equal(ui.messages.at(-1).command, 'attach');
	assert.equal(ui.find('.popup').hidden, true);

	ui.button('Compartilhar contexto').dispatch('click');
	ui.find('[data-key="share:import"]').dispatch('click');
	assert.equal(ui.messages.at(-1).command, 'import');
	ui.button('Compartilhar contexto').dispatch('click');
	ui.button('Anexar arquivos').dispatch('click');
	assert.equal(ui.messages.at(-1).command, 'attach');
	assert.equal(ui.find('.popup').hidden, true);
});

test('o popup dos limites abre com as barras, pede releitura e não reabre depois de fechado', () => {
	const ui = page();
	ui.items(); ui.state();
	ui.send({ type: 'limits', open: true });
	assert.match(ui.find('.popup').textContent, /Carregando/);
	const providers = [{ id: 'claude', name: 'Claude', windows: [{ label: '5 h', percent: 85, reset: 'volta 18:00', high: true }] }];
	ui.send({ type: 'limits', providers });
	assert.match(ui.find('.popup').textContent, /Claude5 h85%volta 18:00/);
	assert.equal(ui.find('progress').value, 85);
	assert.equal(ui.focused(), ui.button('Atualizar'));
	ui.tick(60_000);
	assert.equal(ui.messages.at(-1).command, 'readLimits');
	ui.button('Atualizar').dispatch('click');
	assert.equal(ui.messages.at(-1).command, 'refreshLimits');
	assert.equal(ui.button('Atualizando…').attributes['aria-disabled'], 'true');
	const sent = ui.messages.length;
	ui.button('Atualizando…').dispatch('click');
	ui.tick(60_000);
	assert.equal(ui.messages.length, sent);
	ui.send({ type: 'limits', providers, manual: false });
	assert.ok(ui.button('Atualizando…'));
	ui.send({ type: 'limits', providers, manual: true });
	assert.ok(ui.button('Atualizar'));
	ui.input.focus();
	ui.send({ type: 'limits', providers });
	assert.equal(ui.find('.popup').hidden, true);
	ui.tick(60_000);
	assert.equal(ui.messages.filter((message) => message.command === 'readLimits').length, 1);
});

test('o Markdown do agente vira títulos, citação, listas aninhadas, tarefas e tabela, sem tocar em caminhos', () => {
	const ui = page();
	ui.items([{ kind: 'assistant', by: 'claude', text: [
		'## Card', '', '> **O problema**', '> *Antes: a **Mesa** de 2026*', 'continua a citação', '>', '> 1. Entre', '> 2. Saia', '',
		'- um', '  - dentro', '- [x] feito', '', '| Ano | Total |', '|:----|------:|', '| 2026 | a \\| b |', '', '---', '',
		'~~velho~~ em https://x.org/a. Ficam src/**/*.ts, pages/_app.tsx e __init__',
	].join('\n') }]);
	const all = (tag) => ui.root.querySelectorAll(tag).map((node) => node.textContent);
	assert.deepEqual([ui.find('.md-heading').tagName, ui.find('.md-heading').textContent], ['h2', 'Card']);
	assert.equal(ui.find('blockquote').querySelector('strong').textContent, 'O problema');
	assert.deepEqual(all('em'), ['Antes: a Mesa de 2026']);
	assert.match(ui.find('blockquote').textContent, /continua a citação/);
	assert.equal(ui.find('blockquote').querySelector('ol').children.length, 2);
	assert.equal(ui.find('ul').children.length, 2);
	assert.equal(ui.find('ul').children[0].querySelector('ul').textContent, 'dentro');
	assert.equal(ui.find('li.task').querySelector('input').checked, true);
	assert.deepEqual([all('th'), all('td')], [['Ano', 'Total'], ['2026', 'a | b']]);
	assert.equal(ui.find('td.right').textContent, 'a | b');
	assert.equal(all('hr').length, 1);
	assert.deepEqual(all('del'), ['velho']);
	assert.equal(ui.find('a').href, 'https://x.org/a');
	assert.match(ui.root.textContent, /src\/\*\*\/\*\.ts, pages\/_app\.tsx e __init__/);
});

test('links com parênteses e colchetes no caminho abrem o caminho inteiro', () => {
	const ui = page();
	const paths = ['app/(auth)/login/page.tsx#L10', 'app/[id]/page.tsx#L10', 'app/[[...slug]]/page.tsx'];
	ui.items([{ kind: 'assistant', by: 'claude', text: paths.map((item) => `[${item}](${item})`).join(' e ') + ' (ver [a](b.ts)) [w](https://x.org/A_(b))' }]);
	for (const item of [...paths, 'b.ts']) {
		ui.button(`Abrir ${item}`).dispatch('click');
		assert.equal(ui.messages.at(-1).key, item);
	}
	assert.equal(ui.find('a').href, 'https://x.org/A_(b)');
});

test('o link do trecho colado substitui o texto e abre a linha, na caixa e na mensagem enviada', () => {
	const ui = page();
	ui.items(); ui.state();
	ui.input.value = 'veja `src/a.js#L2-L3`';
	ui.input.dispatch('input');
	ui.button('Abrir src/a.js#L2-L3').dispatch('click');
	assert.equal(ui.messages.at(-1).key, 'src/a.js#L2-L3');
	ui.input.value = '';
	ui.input.dispatch('input');
	assert.equal(ui.button('Abrir src/a.js#L2-L3'), undefined);
	ui.items([{ kind: 'user', text: 'veja `src/b.js#L7` aqui', files: [] }]);
	ui.button('Abrir src/b.js#L7').dispatch('click');
	assert.equal(ui.messages.at(-1).key, 'src/b.js#L7');
});

test('um estado igual não troca os botões da barra, e o diferente mantém o foco no chip', () => {
	const ui = page();
	ui.items();
	const extra = { chooseFolder: true, files: ['a.txt'], openFile: 'b.txt' };
	ui.state(extra);
	const bar = () => [ui.find('.mode'), ui.find('.model-name'), ui.find('.chip-name'), ui.button('Remover a.txt')].map((node) => node.children[0]);
	const before = bar();
	ui.state(extra);
	assert.ok(bar().every((node, index) => node === before[index]));
	for (const title of ['Remover a.txt', 'Não citar o arquivo aberto', 'Nova conversa em outra pasta (atual: p)']) {
		ui.button(title).focus();
		ui.state({ ...extra, files: ['a.txt', title] });
		assert.equal(ui.focused(), ui.button(title), title);
		ui.state(extra);
	}
});

test('o agente escolhido na tela vazia e a ferramenta que termina não perdem o foco', () => {
	const ui = page();
	ui.items(); ui.state();
	ui.button('Codex').focus();
	ui.state({ provider: 'codex' });
	assert.equal(ui.focused(), ui.button('Codex'));
	const tool = { kind: 'tool', by: 'claude', id: 't', name: 'Bash', summary: 'ls', detail: 'ls', status: 'running' };
	ui.items([tool]);
	ui.find('summary').focus();
	ui.send({ type: 'item', index: 0, item: { ...tool, status: 'done' } });
	assert.equal(ui.focused(), ui.find('summary'));
});

test('Local aparece com o Ollama parado e permite adicionar modelos quando ele responde', () => {
	const ui = page();
	ui.items(); ui.state();
	assert.ok(ui.button('Local'));
	ui.button('Agente, modelo e intensidade').dispatch('click');
	assert.equal(ui.messages.at(-1).command, 'localModels');
	ui.find('.popup').querySelector('[data-key="provider:local"]').dispatch('click');
	assert.equal(ui.messages.at(-1).key, 'local');
	ui.state({ provider: 'local', localAvailable: false });
	assert.match(ui.find('.popup').textContent, /Instale e inicie o Ollama.*OLLAMA_CONTEXT_LENGTH=64000/);
	assert.equal(ui.find('.popup').querySelector('[data-key="local:add"]'), null);
	ui.state({ provider: 'local', localAvailable: true });
	assert.match(ui.find('.popup').textContent, /OLLAMA_CONTEXT_LENGTH=64000/);
	ui.find('.popup').querySelector('[data-key="local:add"]').dispatch('click');
	assert.equal(ui.messages.at(-1).command, 'pullLocalModel');
	const model = { id: 'qwen3:4b', name: 'qwen3:4b', efforts: [], auto: false };
	ui.state({ provider: 'local', localAvailable: true, models: [model], modes: ['manual', 'acceptEdits', 'plan', 'auto'],
		choice: { mode: 'manual', model: model.id }, signedOut: ['codex'] });
	assert.ok(ui.find('.popup').querySelector('[data-key="model:qwen3:4b"]'));
	assert.equal(ui.find('[data-key="login:codex"]'), null);
	ui.find('.mode').dispatch('click');
	assert.ok(ui.find('[data-key="mode:plan"]'));
	assert.equal(ui.find('[data-key="mode:auto"]'), null);
});

test('o digitado antes da primeira resposta vira o rascunho da aba, e o texto devolvido a outra aba também', () => {
	const ui = page();
	ui.input.value = 'oi';
	ui.input.dispatch('input');
	ui.items();
	assert.equal(ui.input.value, 'oi');
	ui.state({ tabs: [{ id: '1' }, { id: '2' }] });
	ui.send({ type: 'edit', tab: '2', text: 'voltou', files: [] });
	assert.equal(ui.input.value, 'oi');
	ui.items([], '2');
	assert.equal(ui.input.value, 'voltou');
});
