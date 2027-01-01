// Página da aba do orquestrador (media/orchestra.js) num DOM mínimo: o que a pessoa digita só sai da caixa
// quando a CLI de fato usou o texto.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ID = '20261202-a1b2c3';

/** Uma página nova. `memo` compartilhado imita a view recriada: o estado salvo pelo vscode volta, a memória da página não. */
function page(memo = new Map()) {
	class Element {
		constructor(tag) { this.tagName = tag; this.children = []; this.dataset = {}; this.attributes = {}; this.events = {}; this.className = ''; this.text = ''; this.parent = null; }
		get classList() {
			const parts = () => this.className.split(' ').filter(Boolean);
			return { contains: (name) => parts().includes(name), add: (name) => { if (!parts().includes(name)) { this.className = [...parts(), name].join(' '); } } };
		}
		set textContent(value) { this.text = String(value); this.children = []; }
		get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }
		set innerHTML(_) { throw new Error('the tab must not build HTML from job data'); }
		get parentElement() { return this.parent; }
		get lastElementChild() { return this.children[this.children.length - 1] || null; }
		append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
		replaceWith(node) { const list = this.parent.children; node.parent = this.parent; list[list.indexOf(this)] = node; }
		remove() { const list = this.parent.children; list.splice(list.indexOf(this), 1); }
		setAttribute(key, value) { this.attributes[key] = String(value); }
		addEventListener(name, handler) { (this.events[name] = this.events[name] || []).push(handler); }
		dispatch(name, event = {}) { for (const handler of this.events[name] || []) { handler({ stopPropagation() {}, preventDefault() {}, ...event }); } }
		focus() { if (!this.disabled) { focused = this; } }
		replaceChildren(...children) { for (const child of this.children) { child.parent = null; } this.children = []; this.append(...children); }
		closest(selector) { return selector.split(', ').some((name) => this.classList.contains(name.slice(1))) ? this : this.parent && this.parent.closest(selector); }
		setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
		querySelectorAll(selector) {
			const tags = selector.split(', ');
			return this.all().filter((node) => (selector === '[data-focus-key]' ? node.dataset.focusKey : tags.includes(node.tagName)));
		}
		all() { return this.children.flatMap((child) => [child, ...child.all()]); }
		querySelector(selector) {
			const key = /^\[data-focus-key="(.+)"\]$/.exec(selector);
			if (selector === '[data-focus-key]') { return this.querySelectorAll(selector)[0] || null; }
			return this.all().find((node) => (key ? node.dataset.focusKey === key[1] : node.classList.contains(selector.slice(1)))) || null;
		}
	}
	let host = new Element('main');
	let focused = null;
	const clock = { now: Date.parse('2026-12-02T12:00:00Z') };
	class FakeDate extends Date { static now() { return clock.now; } }
	const document = {
		documentElement: { lang: 'pt-BR' }, getElementById: (id) => (id === 'root' ? host : null), createElement: (tag) => new Element(tag),
		querySelector: (selector) => host.querySelector(selector), querySelectorAll: () => [], addEventListener() {},
		// Como no navegador: um elemento tirado da página perde o foco.
		get activeElement() { return host.all().includes(focused) ? focused : null; },
	};
	const window = {};
	const intervals = new Map();
	const context = vm.createContext({ window, document, Date: FakeDate, setInterval(fn, ms) { intervals.set(ms, fn); } });
	for (const name of ['l10n.js', 'orchestra.js']) { vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../media', name), 'utf8'), context); }
	const store = { get: (key) => memo.get(key), set: (key, value) => { if (value === undefined) { memo.delete(key); } else { memo.set(key, value); } } };
	const messages = [];
	const send = (command, extra) => messages.push([command, JSON.parse(JSON.stringify(extra || {}))]);
	return {
		clock, memo, messages,
		render(state) { host = new Element('main'); window.renderOrchestra(host, state, send, store); },
		/** A view inteira, com a home.js: devolve a função que entrega um estado da extensão. */
		home(tab = 'orchestra') {
			let deliver;
			Object.assign(window, { scrollY: 0, scrollTo() {}, addEventListener: (_, handler) => { deliver = handler; } });
			context.acquireVsCodeApi = () => ({ getState: () => ({ tab }), setState() {}, postMessage: ({ command }) => messages.push([command]) });
			vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../media/home.js'), 'utf8'), context);
			return (data) => deliver({ data });
		},
		root: () => host,
		tick: (ms) => intervals.get(ms)(),
		focused() { const node = document.activeElement; return node && (node.textContent || node.dataset.focusKey); },
		hasFocus(key) { return document.activeElement === this.field(key); },
		field(key) { const node = host.querySelector(`[data-focus-key="${key}"]`); assert.ok(node, key); return node; },
		type(key, text) { const area = this.field(key); area.value = text; area.dispatch('input'); },
		choose(key, value) { const select = this.field(key); assert.equal(select.tagName, 'select'); select.value = value; select.dispatch('change'); },
		button(label) { return host.all().find((node) => node.tagName === 'button' && node.textContent === label) || null; },
		click(label) {
			const button = host.all().find((node) => node.tagName === 'button' && node.textContent === label);
			assert.ok(button, label);
			assert.notEqual(button.disabled, true, `${label} is enabled`);
			button.dispatch('click');
		},
	};
}

test('o cartão de limites consulta enquanto aberto e mantém o botão durante atualizações da lista', () => {
	const ui = page();
	const deliver = ui.home('chats');
	const state = { type: 'state', installed: true, hasFolder: true, sessions: [] };
	const report = (percent, manual = false) => ({ type: 'limits', manual,
		providers: [{ id: 'claude', name: 'Claude', windows: [{ label: '5 h', percent, reset: '' }] }] });
	deliver(state);
	deliver(report(25));
	const refresh = ui.button('Atualizar');
	assert.ok(refresh);
	ui.tick(60_000);
	assert.equal(ui.messages.at(-1)[0], 'readLimits');
	deliver(state);
	deliver(report(30));
	assert.equal(ui.button('Atualizar'), refresh);
	refresh.dispatch('click');
	assert.equal(ui.messages.at(-1)[0], 'refreshLimits');
	assert.equal(ui.button('Atualizando…'), refresh);
	deliver(report(40, true));
	assert.equal(ui.button('Atualizar'), refresh);
});

test('um acento em composição na busca segura o desenho até terminar, e trocar de aba não o deixa preso', () => {
	const ui = page();
	const deliver = ui.home('chats');
	const state = (title) => ({ type: 'state', installed: true, hasFolder: true, sessions: [title, 'Outra 1', 'Outra 2', 'Outra 3', 'Outra 4', 'Outra 5', 'Outra 6'].map((name, index) => ({ id: String(index), title: name, updated: 1 })) });
	deliver(state('Revisão'));
	const box = ui.field('filter');
	ui.root().dispatch('compositionstart');
	box.value = 'revis~'; box.dispatch('input');
	deliver(state('Revisão final'));
	assert.equal(ui.field('filter'), box, 'a caixa continua a mesma no meio do acento');
	box.value = 'revisã'; box.dispatch('input');
	ui.root().dispatch('compositionend');
	assert.notEqual(ui.field('filter'), box); assert.equal(ui.field('filter').value, 'revisã');
	assert.match(ui.root().textContent, /Revisão final/); assert.doesNotMatch(ui.root().textContent, /Outra/);
	ui.root().dispatch('compositionstart');
	deliver({ type: 'tab', tab: 'orchestra' }); deliver({ type: 'tab', tab: 'chats' });
	deliver(state('Revisão depois da troca'));
	assert.match(ui.root().textContent, /depois da troca/);
});

function job(extra = {}) {
	return {
		id: ID, state: 'needs_human', reason: 'the planner needs an answer', reasonCode: 'questions', request: 'improve the docs', branch: `orquestra/${ID}-improve`,
		baseBranch: 'main', createdAt: '2026-12-02T11:00:00.000Z', updatedAt: '2026-12-02T11:00:00.000Z', planConfirmed: false, questions: ['Which file?'],
		dialog: [], steps: [], repairCycles: 0, wantPr: false, timing: { modelMs: {}, testMs: 0, quotaWaitMs: 0 }, budget: { calls: 1 }, providers: [],
		actions: ['answer', 'planAnyway', 'drop'], hint: 'O planner precisa de respostas.', other: null, ...extra,
	};
}

function state(extra = {}) {
	return {
		type: 'orchestra', folders: ['repo'], folderIndex: 0, hasFolder: true, hasProject: true, cli: { found: true, source: 'workspace' }, providers: null,
		checkingProviders: false, running: null, lastError: null, planOutcome: null, jobs: [job()], ...extra,
	};
}

const running = (kind) => ({ label: 'Planejando…', kind, jobId: kind === 'plan' ? undefined : ID, startedAt: Date.parse('2026-12-02T12:00:00Z'), log: [], stopping: false });
const later = '2026-12-02T12:05:00.000Z';

test('home navigation exposes areas by name and restores selector focus after switching', () => {
	const ui = page();
	const deliver = ui.home();
	deliver(state());
	const areas = () => ui.field('tabbar:areas');
	assert.equal(areas().textContent, 'Orquestrador');
	ui.click('Conversas');
	assert.equal(areas().textContent, 'Mais áreas');
	assert.equal(ui.button('Configurações'), null);
	areas().dispatch('click');
	assert.ok(ui.hasFocus('tabbar:area:skills'));
	assert.equal(ui.field('tabbar:area:settings').textContent, 'Configurações');
	ui.field('tabbar:area:orchestra').dispatch('click');
	assert.equal(areas().textContent, 'Orquestrador');
	assert.equal(ui.button('Configurações'), null, 'escolher fecha o menu');
	assert.ok(ui.hasFocus('tabbar:areas'));
	areas().dispatch('click');
	deliver({ type: 'tabVisibility', tabs: { permissions: false, hooks: false } });
	assert.equal(ui.button('Permissões') || ui.button('Hooks'), null);
	ui.field('tabbar:area:orchestra').parent.parent.dispatch('keydown', { key: 'Escape' });
	assert.equal(ui.button('Configurações'), null);
	assert.ok(ui.hasFocus('tabbar:areas'));
});

test('long requests stay accessible in a disclosure that remembers its state on refresh', () => {
	const ui = page();
	const request = 'Improve the orchestrator sidebar.\n' + 'Keep the complete request accessible. '.repeat(20);
	const snapshot = state({ jobs: [job({ request })] });
	ui.render(snapshot);
	const card = () => ui.field(`oq-job:${ID}`).parent;
	const details = () => card().all().find((node) => node.tagName === 'details');
	assert.equal(details().open, false, 'the request does not push the plan out of view');
	assert.match(details().textContent, /Keep the complete request accessible/);
	details().open = true;
	details().dispatch('toggle');
	ui.render(snapshot);
	assert.equal(details().open, true, 'a job update keeps the request open');
	assert.equal(details().children.at(-1).textContent, request, 'the full text is preserved');
	details().open = false;
	details().dispatch('toggle');
	ui.render(snapshot);
	assert.equal(details().open, false);
});

test('an answer the CLI saved leaves the box; one it refused stays for another try', () => {
	const ui = page();
	ui.render(state());
	ui.type(`oq-reply:${ID}`, 'README.md');
	ui.click('Responder e planejar');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.replan', { id: ID, text: 'README.md' }]);
	ui.render(state({ running: running('replan') }));
	ui.render(state({ jobs: [job({ updatedAt: later, reasonCode: undefined, questions: [], goal: 'document add' })] }));
	assert.equal(ui.memo.get(`reply:${ID}`), undefined, 'the answer went into a new plan');

	const refused = page();
	refused.render(state());
	refused.type(`oq-reply:${ID}`, 'README.md');
	refused.click('Responder e planejar');
	refused.render(state({ running: running('replan') }));
	refused.render(state());
	refused.render(state({ jobs: [job({ updatedAt: later })] }));
	assert.equal(refused.memo.get(`reply:${ID}`), 'README.md', 'the CLI ended without saving the job (dirty tree, lock): the text stays');
});

test('an answer that never started a run is not wiped by a later change to the job', () => {
	const ui = page();
	ui.render(state());
	ui.type(`oq-reply:${ID}`, 'README.md');
	ui.click('Responder e planejar');
	ui.clock.now += 1000;
	ui.render(state());
	ui.render(state({ jobs: [job({ updatedAt: later })] }));
	assert.equal(ui.memo.get(`reply:${ID}`), undefined, 'within the first seconds a save is taken as the answer arriving');

	const ignored = page();
	ignored.render(state());
	ignored.type(`oq-reply:${ID}`, 'README.md');
	ignored.click('Responder e planejar');
	ignored.clock.now += 6000;
	ignored.render(state());
	ignored.render(state({ jobs: [job({ updatedAt: later })] }));
	assert.equal(ignored.memo.get(`reply:${ID}`), 'README.md', 'the extension dropped the request (another action was running): the text stays');
});

test('the request leaves the box only once a job came from it, and what was typed after sending stays', () => {
	const ui = page();
	const request = 'fix the sum in math.js so the test passes';
	ui.render(state({ jobs: [] }));
	ui.type('oq-request', request);
	ui.click('Planejar');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.plan', { text: request }]);
	ui.render(state({ jobs: [], running: running('plan') }));
	ui.render(state({ jobs: [], planOutcome: { seq: 1, created: false } }));
	assert.equal(ui.memo.get('draft'), request, 'no job (dirty tree): the request stays');

	ui.click('Planejar');
	ui.render(state({ planOutcome: { seq: 2, created: true } }));
	assert.equal(ui.memo.get('draft'), undefined, 'a job was created from it');

	ui.type('oq-request', request);
	ui.click('Planejar');
	ui.type('oq-request', `${request} and document it`);
	ui.render(state({ planOutcome: { seq: 3, created: true } }));
	assert.equal(ui.memo.get('draft'), `${request} and document it`, 'text typed after sending is not the request that was planned');
});

test('a view recreated while the CLI ran still clears what the CLI used', () => {
	const ui = page();
	const request = 'fix the sum in math.js so the test passes';
	ui.render(state({ jobs: [] }));
	ui.type('oq-request', request);
	ui.click('Planejar');
	ui.render(state({ jobs: [], running: running('plan') }));
	const reopened = page(ui.memo);
	reopened.render(state({ jobs: [], running: running('plan') }));
	reopened.render(state({ planOutcome: { seq: 1, created: true } }));
	assert.equal(reopened.memo.get('draft'), undefined, 'the request became a job while the view was hidden: planning it again would make a duplicate');

	reopened.type(`oq-reply:${ID}`, 'README.md');
	reopened.click('Responder e planejar');
	reopened.render(state({ running: running('replan') }));
	const again = page(ui.memo);
	again.render(state({ jobs: [job({ updatedAt: later, reasonCode: undefined, questions: [], goal: 'document add' })] }));
	assert.equal(again.memo.get(`reply:${ID}`), undefined, 'the answer went into a new plan');
	assert.equal(again.memo.get('pending'), undefined, 'nothing is left waiting');
});

test('a change request that gave no new plan stays in its box; one that did leaves it', () => {
	const ui = page();
	const ready = job({ state: 'planning', reason: undefined, reasonCode: undefined, questions: [], goal: 'document add', actions: ['confirm', 'replan', 'drop'], hint: null });
	ui.render(state({ jobs: [ready] }));
	ui.click('Pedir mudanças');
	ui.type(`oq-replan:${ID}`, 'only README.md');
	ui.click('Refazer o plano');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.replan', { id: ID, text: 'only README.md' }]);
	ui.render(state({ jobs: [ready], running: running('replan') }));
	const back = { ...ready, updatedAt: later, state: 'blocked_quota', reason: 'claude hit its quota during planning', reasonCode: 'quota', hint: 'O plano novo não saiu.' };
	ui.render(state({ jobs: [back] }));
	assert.equal(ui.memo.get(`replan:${ID}`), 'only README.md', 'the previous plan came back: the change can be asked again');
	assert.equal(ui.field(`oq-replan:${ID}`).value, 'only README.md', 'and its box is still open');

	ui.click('Refazer o plano');
	ui.render(state({ jobs: [back], running: running('replan') }));
	ui.render(state({ jobs: [{ ...ready, updatedAt: '2026-12-02T12:09:00.000Z', goal: 'document add in README.md' }] }));
	assert.equal(ui.memo.get(`replan:${ID}`), undefined, 'a new plan came out');
	assert.equal(ui.memo.get('pending'), undefined);
});

test('orchestrator settings stay open on refresh and can open the project even without the CLI', () => {
	const ui = page();
	ui.render(state({ hasProject: false, cli: { found: false } }));
	ui.click('Configurações do orquestrador');
	ui.click('Criar configuração do projeto');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.createProject', {}]);

	ui.render(state());
	assert.equal(ui.memo.get('showConfig'), true);
	ui.click('Abrir configuração do projeto');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.createProject', {}]);
	ui.click('Abrir configuração');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.settings', {}]);

	ui.click('Tarefas');
	assert.equal(ui.memo.get('showConfig'), undefined);
});

const settings = (extra = {}) => state({ project: { models: { claude: { plan: 'opus', cheap: 'haiku' }, codex: { full: 'gpt-5-codex' } },
	defaultProvider: 'claude', modelTimeoutSec: 1800, maxRepairCycles: 2, ...extra } });

test('models of both providers and execution limits are sent for each route', () => {
	const ui = page();
	ui.render(settings());
	ui.click('Configurações do orquestrador');
	assert.equal(ui.field('oq-model-plan').tagName, 'select');
	assert.equal(ui.field('oq-model-plan').value, 'opus');
	assert.deepEqual(ui.field('oq-model-full').children.map((option) => option.value), ['', 'haiku', 'sonnet', 'opus']);
	assert.equal(ui.field('oq-codex-model-full').value, 'gpt-5-codex');
	ui.choose('oq-model-full', 'sonnet');
	ui.choose('oq-model-repair', 'opus');
	ui.type('oq-codex-model-plan', ' gpt-5 ');
	ui.type('oq-modelTimeoutSec', '900');
	ui.choose('oq-maxRepairCycles', '1');
	ui.click('Salvar configurações');
	const [command, payload] = ui.messages.at(-1);
	assert.equal(command, 'orchestra.saveProject');
	assert.deepEqual(JSON.parse(payload.text), {
		models: { claude: { plan: 'opus', cheap: 'haiku', full: 'sonnet', repair: 'opus', review: '' }, codex: { plan: 'gpt-5', cheap: '', full: 'gpt-5-codex', repair: '', review: '' } },
		defaultProvider: 'claude', modelTimeoutSec: 900, maxRepairCycles: 1, review: false, worktree: false });
});

test('Codex models come from the list the Codex CLI shows, with "Other model…" for a typed name', () => {
	const codexModels = [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', description: 'Fast, go-to model.' }, { id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra' }];
	const snapshot = { ...settings(), codexModels };
	const ui = page();
	ui.render(snapshot);
	ui.click('Configurações do orquestrador');
	const select = (key) => ui.field('oq-codex-select-' + key);
	assert.deepEqual(select('plan').children.map((option) => option.value), ['', 'gpt-6.2-sol', 'gpt-6.2-astra', ' other']);
	assert.deepEqual(select('plan').children.map((option) => option.textContent), ['Padrão da CLI', 'GPT-6.2-Sol', 'GPT-6.2-Astra', 'Outro modelo…']);
	assert.equal(select('plan').children[1].title, 'Fast, go-to model.');
	assert.equal(select('plan').value, '');
	assert.equal(ui.field('oq-codex-model-plan').hidden, true, 'no text box while a listed model or the default is chosen');
	// Um nome do arquivo que não está na lista aparece em "Outro modelo…", com o campo de texto à vista.
	assert.equal(select('full').value, ' other');
	assert.equal(ui.field('oq-codex-model-full').hidden, false);
	assert.equal(ui.field('oq-codex-model-full').value, 'gpt-5-codex');

	ui.choose('oq-codex-select-plan', 'gpt-6.2-astra');
	ui.choose('oq-codex-select-review', ' other');
	assert.equal(ui.field('oq-codex-model-review').hidden, false);
	ui.render(snapshot);
	ui.click('Configurações do orquestrador');
	assert.equal(select('review').value, ' other', '"Other model…" survives a redraw before a name is typed');
	assert.equal(ui.field('oq-codex-model-review').hidden, false);
	ui.type('oq-codex-model-review', 'gpt-6.1-terra');
	ui.click('Salvar configurações');
	const [command, payload] = ui.messages.at(-1);
	assert.equal(command, 'orchestra.saveProject');
	assert.deepEqual(JSON.parse(payload.text).models.codex, { plan: 'gpt-6.2-astra', cheap: '', full: 'gpt-5-codex', repair: '', review: 'gpt-6.1-terra' });

	// Sem o cache do Codex, a etapa volta a ser um campo de texto.
	const plain = page();
	plain.render(settings());
	plain.click('Configurações do orquestrador');
	assert.equal(plain.field('oq-codex-model-plan').tagName, 'input');
	assert.equal(plain.field('oq-codex-model-plan').hidden, undefined);
});

test('the default provider comes first and the model tab follows it', () => {
	const ui = page();
	ui.render(settings());
	ui.click('Configurações do orquestrador');
	const order = ['oq-defaultProvider', 'oq-model-plan', 'oq-modelTimeoutSec'].map((key) => ui.field(key));
	const all = ui.field('oq-defaultProvider').parent.parent.all();
	assert.deepEqual(order.map((node) => all.indexOf(node)), [...order.map((node) => all.indexOf(node))].sort((a, b) => a - b), 'provider, then models, then limits');
	const claudeGroup = ui.field('oq-model-plan').parent.parent;
	const codexGroup = ui.field('oq-codex-model-plan').parent.parent;
	assert.equal(claudeGroup.hidden, false);
	assert.equal(codexGroup.hidden, true);
	ui.choose('oq-defaultProvider', 'codex');
	assert.equal(claudeGroup.hidden, true, 'the Claude models are not the ones that apply now');
	assert.equal(codexGroup.hidden, false);
	assert.equal(ui.field('oq-model-tab-codex').attributes['aria-pressed'], 'true');
	ui.field('oq-model-tab-claude').dispatch('click');
	assert.equal(claudeGroup.hidden, false, 'the other provider\'s models can still be edited');
	assert.deepEqual(ui.field('oq-maxRepairCycles').children.map((option) => option.value), ['0', '1', '2']);
});

test('an invalid value is flagged at its field and keeps Save off', () => {
	const ui = page();
	ui.render(settings());
	ui.click('Configurações do orquestrador');
	for (const bad of ['', '1.5', '0', '86401']) {
		ui.type('oq-modelTimeoutSec', bad);
		assert.equal(ui.field('oq-modelTimeoutSec').attributes['aria-invalid'], 'true', JSON.stringify(bad));
		assert.equal(ui.button('Salvar configurações').disabled, true, JSON.stringify(bad));
	}
	assert.match(ui.field('oq-error-modelTimeoutSec').textContent, /86400/);
	ui.type('oq-modelTimeoutSec', '600');
	assert.equal(ui.field('oq-modelTimeoutSec').attributes['aria-invalid'], 'false');
	ui.type('oq-codex-model-cheap', 'gpt 5');
	assert.equal(ui.field('oq-codex-model-cheap').attributes['aria-invalid'], 'true', 'a space is not a model name');
	assert.equal(ui.button('Salvar configurações').disabled, true);
	assert.equal(ui.field('oq-settings-status').textContent, 'Corrija os campos marcados para salvar.');
	ui.type('oq-codex-model-cheap', 'gpt-5-mini');
	assert.equal(ui.button('Salvar configurações').disabled, false);
});

test('Save works only with changes, Discard goes back to the file, and a save the file confirms is reported', () => {
	const ui = page();
	ui.render(settings());
	ui.click('Configurações do orquestrador');
	assert.equal(ui.button('Salvar configurações').disabled, true, 'nothing changed');
	assert.equal(ui.button('Descartar alterações').hidden, true);
	ui.choose('oq-model-plan', 'sonnet');
	assert.equal(ui.button('Salvar configurações').disabled, false);
	assert.equal(ui.button('Descartar alterações').hidden, false);
	assert.equal(ui.field('oq-settings-status').textContent, 'Alterações não salvas.');
	ui.click('Descartar alterações');
	assert.equal(ui.field('oq-model-plan').value, 'opus', 'back to what the file has');
	assert.equal(ui.memo.get('projectDraft:0'), undefined);
	assert.equal(ui.button('Salvar configurações').disabled, true);

	ui.choose('oq-model-plan', 'sonnet');
	ui.click('Salvar configurações');
	ui.render(settings());
	assert.equal(ui.field('oq-model-plan').value, 'sonnet', 'the draft waits for the file');
	assert.equal(ui.field('oq-settings-status').textContent, 'Alterações não salvas.');
	ui.render(settings({ models: { claude: { plan: 'sonnet', cheap: 'haiku' }, codex: { full: 'gpt-5-codex' } } }));
	assert.equal(ui.memo.get('projectDraft:0'), undefined);
	assert.match(ui.field('oq-settings-status').textContent, /^Configurações salvas\./);
	assert.equal(ui.button('Salvar configurações').disabled, true);
	ui.choose('oq-model-cheap', 'opus');
	assert.equal(ui.field('oq-settings-status').textContent, 'Alterações não salvas.', 'a new change replaces the saved note');
});

test('a draft from before the per-provider models is dropped', () => {
	const ui = page(new Map([['projectDraft:0', { plan: 'haiku', cheap: '', full: '', repair: '', defaultProvider: 'claude', modelTimeoutSec: 1800, maxRepairCycles: 2 }]]));
	ui.render(settings());
	assert.equal(ui.field('oq-model-plan').value, 'opus');
	assert.equal(ui.memo.get('projectDraft:0'), undefined);
});

test('a configured model version remains selectable until replaced by a tier or the CLI default', () => {
	const ui = page();
	ui.render(state({ project: { models: { claude: { plan: 'claude-opus-5-5' } },
		defaultProvider: 'claude', modelTimeoutSec: 1800, maxRepairCycles: 2 } }));
	ui.click('Configurações do orquestrador');
	const plan = ui.field('oq-model-plan');
	assert.equal(plan.value, 'claude-opus-5-5');
	assert.equal(plan.children.at(-1).value, 'claude-opus-5-5');
	ui.choose('oq-model-plan', '');
	ui.click('Salvar configurações');
	assert.equal(JSON.parse(ui.messages.at(-1)[1].text).models.claude.plan, '');
});

test('context files: the extension picks them, the page shows their names, removes one by position and lists them on the job', () => {
	const ui = page();
	ui.render(state());
	ui.click('Anexar arquivos');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.attach', {}]);
	ui.render(state({ contextFiles: [{ name: 'docs/spec.md', outside: false }, { name: 'notes.txt', outside: true }] }));
	const remove = ui.field('oq-request').parent.all().filter((node) => node.attributes['aria-label'] === 'Tirar notes.txt');
	assert.equal(remove.length, 1);
	remove[0].dispatch('click');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.detach', { key: '1' }]);
	ui.render(state({ contextFiles: Array.from({ length: 10 }, (_, i) => ({ name: `f${i}.md`, outside: false })) }));
	assert.equal(ui.button('Anexar arquivos').disabled, true, 'no more than the CLI takes');

	ui.render(state({ jobs: [job({ attachments: [{ name: 'docs/spec.md', outside: false }, { name: 'notes.txt', outside: true }] })] }));
	assert.match(ui.field(`oq-job:${ID}`).parent.textContent, /docs\/spec\.md, notes\.txt \(fora do repositório\)/);
});

test('a job paused by quota says when it comes back; a review with problems holds the PR in view; the worktree opens in a new window', () => {
	const ui = page();
	const paused = job({ state: 'blocked_quota', reasonCode: 'quota', hint: 'Cota esgotada.', actions: ['resume', 'archive'], resumeAt: '2026-12-02T15:00:00.000Z' });
	ui.render(state({ jobs: [paused], autoResume: true }));
	assert.match(ui.field(`oq-job:${ID}`).parent.textContent, /A cota volta às .+; a tarefa retoma sozinha\./);
	ui.render(state({ jobs: [paused], autoResume: false }));
	assert.doesNotMatch(ui.field(`oq-job:${ID}`).parent.textContent, /retoma sozinha/, 'with the setting off, only the time');

	const wt = 'C:\wt\job';
	const passed = (review) => job({ state: 'passed', reasonCode: undefined, hint: undefined, reason: undefined, questions: [], actions: ['pr', 'archive'], planConfirmed: true, goal: 'g', worktree: wt, review });
	ui.render(state({ jobs: [passed({ provider: 'codex', approved: false, problems: ['a leak in add'], current: true })] }));
	const card = ui.field(`oq-job:${ID}`).parent;
	assert.match(card.textContent, /A revisão de codex apontou problemas:a leak in add/);
	const open = card.all().filter((node) => node.attributes['aria-label'] === 'Abrir a worktree numa janela nova');
	assert.equal(open.length, 1);
	open[0].dispatch('click');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.openWorktree', { id: ID }]);
	ui.render(state({ jobs: [passed({ provider: 'codex', approved: false, problems: ['a leak in add'], current: false })] }));
	assert.doesNotMatch(ui.field(`oq-job:${ID}`).parent.textContent, /apontou problemas/, 'a review of an older commit is not shown as open');
	ui.render(state({ jobs: [passed({ provider: 'claude', approved: true, problems: [], current: true })] }));
	assert.match(ui.field(`oq-job:${ID}`).parent.textContent, /aprovada por claude/);
});

test('cross review and one worktree per job are saved with the project', () => {
	const ui = page();
	ui.render(settings());
	ui.click('Configurações do orquestrador');
	assert.equal(ui.field('oq-review').checked, false);
	const review = ui.field('oq-review');
	review.checked = true;
	review.dispatch('change');
	const tree = ui.field('oq-worktree');
	tree.checked = true;
	tree.dispatch('change');
	ui.click('Salvar configurações');
	const saved = JSON.parse(ui.messages.at(-1)[1].text);
	assert.equal(saved.review, true);
	assert.equal(saved.worktree, true);
});

test('a held PR shows the validation files and can open the tested diff', () => {
	const ui = page();
	ui.render(state({ jobs: [job({ state: 'passed', planConfirmed: true, validationFiles: ['math.test.js', 'package.json'], actions: ['pr'] })] }));
	const card = ui.field(`oq-job:${ID}`).parent;
	assert.match(card.textContent, /Arquivos de validação alteradosmath\.test\.jspackage\.json/);
	ui.click('Ver diff');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.diff', { id: ID }]);
});

test('text pasted from a terminal loses its control characters in the box too, so what is sent is what is shown', () => {
	const ui = page(new Map([['draft', 'saved \u001b[1mbefore']]));
	ui.render(state({ jobs: [job()] }));
	assert.equal(ui.field('oq-request').value, 'saved [1mbefore', 'a draft kept from before is cleaned as well');
	const paste = (key, text, caret) => { ui.field(key).selectionEnd = caret; ui.type(key, text); };
	paste('oq-request', 'fix \u001b[31mred\u001b[0m\n\tnow', 17);
	assert.equal(ui.field('oq-request').value, 'fix [31mred[0m\n\tnow', 'line breaks and tabs stay');
	assert.equal(ui.field('oq-request').selectionEnd, 15, 'the caret stays after the pasted text');
	ui.click('Planejar');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.plan', { text: ui.field('oq-request').value }]);
	paste(`oq-reply:${ID}`, 'README\u0007.md', 10);
	ui.click('Responder e planejar');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.replan', { id: ID, text: 'README.md' }]);
	assert.equal(ui.field(`oq-reply:${ID}`).value, 'README.md');
});

test('the chosen model survives the view being recreated', () => {
	const ui = page();
	ui.render(state({ jobs: [] }));
	ui.choose('oq-provider', 'codex');
	const again = page(ui.memo);
	again.render(state({ jobs: [] }));
	assert.deepEqual(again.field('oq-provider').children.filter((option) => option.selected).map((option) => option.value), ['codex']);
	again.type('oq-request', 'fix the sum in math.js');
	again.click('Planejar');
	assert.equal(again.messages.at(-1)[1].key, 'codex');
	again.choose('oq-provider', '');
	assert.equal(again.memo.get('provider'), undefined);
});

test('every control has a key of its own, so a redraw gives the keyboard focus back to the same one', () => {
	const ui = page();
	const plan = { state: 'planning', reasonCode: undefined, questions: [], goal: 'g', actions: ['confirm', 'replan', 'drop'], request: 'improve the docs\nall of them',
		steps: ['1', '2'].map((id) => ({ id, title: 't', files: [], context: [], status: 'pending', confidence: 1 })) };
	const snapshot = { ...settings(), folders: ['a', 'b'], contextFiles: [{ name: 'spec.md', outside: false }], running: running('plan'),
		jobs: [job(plan), job({ ...plan, id: '20261202-d4e5f6' })] };
	ui.render(snapshot);
	ui.field('oq-job:20261202-d4e5f6').dispatch('click');
	const all = ui.field('oq-job:20261202-d4e5f6').parent.parent.parent.parent.all();
	const controls = all.filter((node) => ['button', 'input', 'select', 'textarea', 'summary'].includes(node.tagName));
	const keys = controls.map((node) => node.dataset.focusKey);
	assert.ok(controls.length > 30, String(controls.length));
	assert.deepEqual(controls.filter((node) => !node.dataset.focusKey).map((node) => node.textContent), []);
	assert.equal(new Set(keys).size, keys.length, 'the same button of another job is another key');
});

test('a full redraw keeps the keyboard focus on the control, or on its card when the control is off or gone', () => {
	const ui = page();
	const deliver = ui.home();
	const stopped = job({ reasonCode: 'worker_failed', questions: [], planConfirmed: true, actions: ['resume', 'archive'] });
	const other = { ...stopped, id: '20261202-d4e5f6' };
	deliver(state({ jobs: [other, stopped] }));
	const mine = () => ui.field(`oq-in-job:${ID}:oq-btn:Retomar`);
	mine().focus();
	deliver(state({ jobs: [other, stopped], lastError: 'x' }));
	assert.equal(ui.focused(), 'Retomar');
	mine().dispatch('click');
	deliver(state({ jobs: [other, stopped], running: running('resume') }));
	assert.equal(mine().disabled, true);
	assert.match(ui.focused(), /em andamento/, 'the CLI started: the focus waits on the same card, not at the top of the page');
	ui.field('tabbar:areas').focus();
	deliver(state({ jobs: [other, stopped] }));
	assert.ok(ui.hasFocus('tabbar:areas'));
});
