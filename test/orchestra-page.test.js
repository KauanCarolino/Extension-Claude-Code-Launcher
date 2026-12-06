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
		focus() {}
		all() { return this.children.flatMap((child) => [child, ...child.all()]); }
		querySelector(selector) {
			const key = /^\[data-focus-key="(.+)"\]$/.exec(selector);
			return this.all().find((node) => (key ? node.dataset.focusKey === key[1] : node.classList.contains(selector.slice(1)))) || null;
		}
	}
	let host = new Element('main');
	const clock = { now: Date.parse('2026-12-02T12:00:00Z') };
	class FakeDate extends Date { static now() { return clock.now; } }
	const document = {
		documentElement: { lang: 'pt-BR' }, getElementById: () => null, createElement: (tag) => new Element(tag),
		querySelector: (selector) => host.querySelector(selector), querySelectorAll: () => [],
	};
	const window = {};
	const context = vm.createContext({ window, document, Date: FakeDate, setInterval() {} });
	for (const name of ['l10n.js', 'orchestra.js']) { vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../media', name), 'utf8'), context); }
	const store = { get: (key) => memo.get(key), set: (key, value) => { if (value === undefined) { memo.delete(key); } else { memo.set(key, value); } } };
	const messages = [];
	const send = (command, extra) => messages.push([command, JSON.parse(JSON.stringify(extra || {}))]);
	return {
		clock, memo, messages,
		patch(state) { return window.patchOrchestra(host, state); },
		node(selector) { return host.querySelector(selector); },
		render(state) { host = new Element('main'); window.renderOrchestra(host, state, send, store); },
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
	ui.click('Gerar plano');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.plan', { text: request }]);
	ui.render(state({ jobs: [], running: running('plan') }));
	ui.render(state({ jobs: [], planOutcome: { seq: 1, created: false } }));
	assert.equal(ui.memo.get('draft'), request, 'no job (dirty tree): the request stays');

	ui.click('Gerar plano');
	ui.render(state({ planOutcome: { seq: 2, created: true } }));
	assert.equal(ui.memo.get('draft'), undefined, 'a job was created from it');

	ui.type('oq-request', request);
	ui.click('Gerar plano');
	ui.type('oq-request', `${request} and document it`);
	ui.render(state({ planOutcome: { seq: 3, created: true } }));
	assert.equal(ui.memo.get('draft'), `${request} and document it`, 'text typed after sending is not the request that was planned');
});

test('a view recreated while the CLI ran still clears what the CLI used', () => {
	const ui = page();
	const request = 'fix the sum in math.js so the test passes';
	ui.render(state({ jobs: [] }));
	ui.type('oq-request', request);
	ui.click('Gerar plano');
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

test('first-task examples fill only an empty request and preserve drafts without sending', () => {
	const examples = [
		'Corrija a soma em math.js e confira o resultado com os testes existentes.',
		'Atualize o README com instruções para instalar e executar o projeto.',
		'Melhore as mensagens de erro do formulário de login e explique como verificar.',
	];
	const snapshot = state({ jobs: [], contextFiles: [{ name: 'docs/spec.md', outside: false }] });
	for (const text of examples) {
		const ui = page();
		ui.render(snapshot);
		const area = ui.field('oq-request');
		assert.ok(area.parent.all().some((node) => node.tagName === 'label' && node.attributes.for === area.id && node.textContent === 'Pedido para o orquestrador'));
		assert.match(area.parent.textContent, /Descrever → Revisar plano → Executar → Conferir resultado/);
		assert.match(area.parent.textContent, /Nada é editado antes de você confirmar o plano/);
		assert.equal(ui.button('Gerar plano').disabled, true);
		ui.click(text);
		assert.equal(area.value, text);
		assert.equal(ui.memo.get('draft'), text);
		assert.equal(ui.messages.length, 0, 'an example never submits or changes attachments');
		assert.equal(ui.memo.get('pending'), undefined);
		assert.equal(ui.button('Gerar plano').disabled, false);
		for (const example of examples) { assert.equal(ui.button(example).disabled, true); }
		ui.button(examples[0]).dispatch('click');
		assert.equal(area.value, text, 'the handler also guards against replacing a draft');

		const reopened = page(ui.memo);
		reopened.render(snapshot);
		assert.equal(reopened.field('oq-request').value, text);
		assert.match(reopened.field('oq-request').parent.textContent, /docs\/spec\.md/);
		assert.equal(reopened.button(text).disabled, true);
		reopened.type('oq-request', 'Meu rascunho com alterações');
		reopened.button(text).dispatch('click');
		assert.equal(reopened.memo.get('draft'), 'Meu rascunho com alterações');
		reopened.type('oq-request', '   ');
		assert.equal(reopened.button(text).disabled, true, 'even whitespace is an existing draft');
		reopened.type('oq-request', '');
		assert.equal(reopened.button(text).disabled, false);
		reopened.click(text);
		reopened.field('oq-request').dispatch('keydown', { key: 'Enter', ctrlKey: true });
		assert.deepEqual(reopened.messages, [['orchestra.plan', { text }]], 'the existing submit shortcut still works');
	}
	const busy = page();
	busy.render({ ...snapshot, running: running('plan') });
	assert.equal(busy.button(examples[0]).disabled, true);
	busy.button(examples[0]).dispatch('click');
	assert.equal(busy.memo.get('draft'), undefined);
	const existing = page();
	existing.render(state());
	assert.equal(existing.button(examples[0]), null, 'onboarding is limited to the empty task list');
});


test('provider availability is accessible and blocks only a confirmed unavailable choice', () => {
	const ui = page();
	const snapshot = (claude, codex, extra = {}) => state({ jobs: [], providers: {
		providers: [{ id: 'claude', ok: claude, reason: claude ? undefined : 'Claude login required' }, { id: 'codex', ok: codex, reason: codex ? undefined : 'Codex missing' }],
		gh: { ok: false, reason: 'GitHub login required' }, defaultProvider: 'claude',
	}, ...extra });
	const status = (id) => ui.field('oq-status-' + id);
	ui.render(state({ jobs: [], checkingProviders: true }));
	for (const id of ['claude', 'codex', 'gh']) {
		assert.match(status(id).textContent, /\? .*Em verificação/);
		assert.doesNotMatch(status(id).textContent, /Indisponível/);
	}
	ui.type('oq-request', 'Meu rascunho de tarefa');
	assert.equal(ui.button('Gerar plano').disabled, false, 'unknown does not claim a failure');
	ui.render(state({ jobs: [], lastError: 'A conferência falhou' }));
	assert.match(status('claude').textContent, /Ainda não conferido/);
	assert.equal(ui.field('oq-request').value, 'Meu rascunho de tarefa');
	const refresh = status('claude').parent.parent.all().find((node) => node.attributes['aria-label'] === 'Conferir de novo');
	assert.ok(refresh);
	refresh.dispatch('click');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.refresh', { key: 'providers' }]);

	ui.render(snapshot(false, true));
	assert.match(status('claude').textContent, /✕ Claude: Indisponível/);
	assert.equal(status('claude').tagName, 'summary', 'native details supports keyboard disclosure');
	assert.match(status('claude').parent.textContent, /Claude login required/);
	assert.match(status('gh').parent.textContent, /GitHub login required/);
	assert.match(status('gh').parent.parent.textContent, /GitHub é opcional.*abrir PRs/);
	assert.equal(ui.button('Gerar plano').disabled, true);
	assert.match(ui.field('oq-request').parent.textContent, /Escolha outro modelo disponível ou use Conferir de novo/);
	const sent = ui.messages.length;
	ui.field('oq-request').dispatch('keydown', { key: 'Enter', ctrlKey: true });
	ui.button('Gerar plano').dispatch('click');
	assert.equal(ui.messages.length, sent, 'handlers also reject a blocked choice');
	ui.choose('oq-task-provider', 'codex');
	assert.equal(ui.button('Gerar plano').disabled, false);
	ui.click('Gerar plano');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.plan', { text: 'Meu rascunho de tarefa', key: 'codex' }]);

	ui.render(snapshot(true, false));
	assert.equal(ui.field('oq-task-provider').value, 'codex', 'the selected provider never silently changes');
	assert.equal(ui.button('Gerar plano').disabled, true);
	ui.choose('oq-task-provider', 'claude');
	assert.equal(ui.button('Gerar plano').disabled, false, 'one provider suffices even without GitHub');
	assert.match(status('claude').textContent, /✓ Claude: Disponível/);
	ui.render(snapshot(false, false));
	assert.equal(ui.button('Gerar plano').disabled, true);
	assert.equal(ui.field('oq-request').value, 'Meu rascunho de tarefa');
	ui.render(snapshot(false, false, { checkingProviders: true }));
	assert.equal(ui.button('Gerar plano').disabled, true, 'retry keeps a previous conclusive block');
	ui.render(snapshot(true, false));
	assert.equal(ui.button('Gerar plano').disabled, false);
});

test('guided setup covers initial creation, drafts, field errors, advanced options and confirmed saves', () => {
	const ui = page();
	const defaults = { test: 'npm test', baseBranch: 'main', language: null, models: {}, defaultProvider: 'claude',
		modelTimeoutSec: 1800, maxRepairCycles: 2, review: false, worktree: false };
	const initial = state({ hasProject: false, jobs: [], project: defaults });
	ui.render(initial);
	assert.match(ui.field('oq-setup-notice').textContent, /npm test; branch base main/);
	ui.click('Revisar configurações');
	assert.equal(ui.memo.get('showConfig'), true);
	assert.equal(ui.field('oq-test').value, 'npm test');
	assert.equal(ui.field('oq-baseBranch').value, 'main');
	assert.equal(ui.field('oq-language').value, '');
	assert.equal(ui.field('oq-defaultProvider').value, 'claude');
	assert.match(ui.field('oq-test').parent.parent.textContent, /Salvar alterações cria/);
	assert.equal(ui.button('Salvar configurações').disabled, true);
	ui.click('Tarefas');
	assert.equal(ui.memo.get('showConfig'), undefined, 'defaults need no registration');
	ui.click('Configurações do orquestrador');
	const advanced = ui.field('oq-advanced');
	assert.equal(advanced.open, false);
	advanced.open = true; advanced.dispatch('toggle');
	assert.equal(ui.field('oq-model-plan').parent.parent.parent.parent, advanced);
	assert.match(advanced.textContent, /chamadas adicionais.*custo/);
	assert.match(advanced.textContent, /fora da sua árvore/);
	for (const [key, bad] of [['test', ' '], ['baseBranch', ''], ['language', 'x!']]) {
		ui.type('oq-' + key, bad);
		assert.equal(ui.field('oq-' + key).attributes['aria-invalid'], 'true');
		assert.equal(ui.field('oq-' + key).attributes['aria-describedby'], 'oq-error-' + key);
		assert.equal(ui.field('oq-error-' + key).hidden, false);
		assert.equal(ui.button('Salvar configurações').disabled, true);
		ui.type('oq-' + key, { test: 'npm run check', baseBranch: 'develop', language: 'Português' }[key]);
	}
	ui.choose('oq-defaultProvider', 'codex');
	ui.render(initial);
	assert.equal(ui.field('oq-advanced').open, true);
	assert.equal(ui.field('oq-test').value, 'npm run check');
	ui.click('Salvar configurações');
	const sent = JSON.parse(ui.messages.at(-1)[1].text);
	assert.equal(sent.test, 'npm run check');
	assert.equal(sent.baseBranch, 'develop');
	assert.equal(sent.language, 'Português');
	assert.equal(sent.defaultProvider, 'codex');
	ui.render(initial);
	assert.doesNotMatch(ui.field('oq-settings-status').textContent, /Configurações salvas/);
	const confirmed = state({ jobs: [], project: { ...defaults, ...sent } });
	ui.render({ ...confirmed, project: { ...confirmed.project, language: 'English' } });
	assert.doesNotMatch(ui.field('oq-settings-status').textContent, /Configurações salvas/);
	ui.render(confirmed);
	assert.match(ui.field('oq-settings-status').textContent, /^Configurações salvas/);
	assert.equal(ui.button('Salvar configurações').disabled, true);
	ui.type('oq-test', 'npm test -- --watch');
	ui.render(confirmed);
	assert.equal(ui.field('oq-test').value, 'npm test -- --watch');
	ui.click('Descartar alterações');
	assert.equal(ui.field('oq-test').value, 'npm run check');
	assert.equal(ui.field('oq-advanced').open, true);
	ui.render({ ...confirmed, project: { ...confirmed.project, test: ['npm', 'run', 'check', '--', 'two words'] } });
	assert.doesNotMatch(ui.field('oq-settings-status').textContent, /Configurações salvas/);
	assert.equal(ui.field('oq-test').value, "npm run check -- 'two words'");
	ui.type('oq-baseBranch', 'release');
	ui.click('Salvar configurações');
	assert.equal(JSON.parse(ui.messages.at(-1)[1].text).test, undefined, 'an unchanged argv command stays intact');
});


test('task progress covers confirmation, partial execution, skips, failure, quota and pending review', () => {
	const ui = page();
	const step = (id, status) => ({ id, status, title: 'Etapa ' + id, files: ['src/' + id + '.js'], context: [],
		doneWhen: 'Verificado', confidence: 0.9, risk: 'low', route: { path: 'cheap', maxTurns: 4 } });
	const planned = job({ state: 'planning', reason: undefined, reasonCode: undefined, hint: undefined, questions: [],
		goal: 'Melhorar tarefas', steps: [step('1', 'pending'), step('2', 'skipped')], actions: ['confirm', 'replan', 'drop'] });
	const snapshot = (task, extra = {}) => state({ jobs: [task], project: { test: 'npm run check' }, ...extra });
	const card = () => ui.field(`oq-job:${ID}`).parent;
	const collapse = () => { const head = ui.field(`oq-job:${ID}`); if (head.attributes['aria-expanded'] === 'true') { head.dispatch('click'); } };
	ui.render(snapshot(planned));
	assert.match(card().textContent, /Confirmação pendente/);
	assert.match(card().textContent, /0 de 2 passos concluídos; 1 pulados/);
	const technical = card().all().filter((n) => n.tagName === 'details' && n.textContent.includes('confiança'));
	assert.equal(technical[0].open, false);
	assert.match(technical[0].textContent, /confiança 0.90/);
	collapse();
	assert.match(card().textContent, /Confira o plano e confirme para executar/);
	assert.match(card().textContent, /npm run check/);
	assert.match(card().textContent, /orquestra\//);
	assert.match(card().textContent, /Arquivos envolvidossrc\/1.js/);
	assert.doesNotMatch(card().textContent, /src\/2.js/);
	assert.match(card().textContent, /Cria o branch, executa cada passo, commita e roda o teste/);
	assert.match(card().textContent, /sem enviar o branch nem abrir PR/);
	const checkbox = card().all().find((n) => n.type === 'checkbox');
	checkbox.checked = true; checkbox.dispatch('change');
	assert.match(card().textContent, /envia o branch e abre um PR/);

	const partial = { ...planned, state: 'running', planConfirmed: true,
		steps: [step('1', 'done'), step('2', 'skipped'), step('3', 'running')], actions: ['resume'] };
	const active = snapshot(partial, { running: { ...running('confirm'), label: 'Executando…', log: ['first line'] } });
	ui.render(active);
	assert.match(card().textContent, /Execução em andamento · Passo 3: Etapa 3/);
	assert.match(card().textContent, /1 de 3 passos concluídos; 1 pulados/);
	assert.match(card().textContent, /Acompanhe o andamento ou use Parar/);
	assert.ok(ui.button('Parar'));
	assert.ok(ui.node('.oq-elapsed'));
	const log = ui.node('.oq-log');
	assert.equal(log.attributes['aria-live'], 'off');
	assert.equal(log.parent.open, false);
	const live = ui.node('.oq-announcements');
	assert.equal(live.attributes['role'], 'status');
	const before = live.textContent;
	assert.equal(ui.patch({ ...active, running: { ...active.running, log: ['first line', 'second line'] } }), true);
	assert.equal(ui.node('.oq-log'), log, 'incremental updates preserve the collapsed log');
	assert.match(log.textContent, /second line/);
	assert.equal(live.textContent, before, 'log lines never change the announcement');
	assert.doesNotMatch(before, /first line|second line/);

	const failed = { ...partial, state: 'blocked_test', reasonCode: 'test_failed', hint: 'Corrija o teste.', reason: 'exit 1',
		lastTest: { passed: false, command: 'npm run check', exitCode: 1, durationMs: 1000 }, actions: ['chat', 'resume'] };
	ui.render(snapshot(failed)); collapse();
	assert.match(card().textContent, /Teste falhou/);
	assert.match(card().textContent, /Corrija o teste.*exit 1/);
	assert.match(card().textContent, /Próxima ação: Rodar o teste de novo/);
	ui.click('Rodar o teste de novo');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.resume', { id: ID }]);
	const blocked = { ...partial, state: 'blocked_quota', reasonCode: 'quota', hint: 'Cota esgotada.', actions: ['resume'], resumeAt: '2026-12-02T15:00:00Z' };
	ui.render(snapshot(blocked)); collapse();
	assert.match(card().textContent, /Aguardando cota/);
	assert.match(card().textContent, /Cota esgotada/);
	assert.match(card().textContent, /Aguarde a cota ou tente Retomar/);
	assert.match(card().textContent, /retoma sozinha/);

	const passed = { ...partial, state: 'passed', actions: ['pr', 'archive'],
		lastTest: { passed: true, command: 'npm run check', exitCode: 0, durationMs: 1000 } };
	ui.render(snapshot(passed)); collapse();
	assert.match(card().textContent, /Resultado: teste passou/);
	assert.match(card().textContent, /Revisãosem aprovação atual registrada/);
	assert.doesNotMatch(card().textContent, /aprovada por/);
	ui.render(snapshot({ ...passed, review: { approved: true, provider: 'codex', current: false, problems: [] } }));
	assert.match(card().textContent, /Revisãosem aprovação atual registrada/);
	ui.render(snapshot({ ...passed, review: { approved: false, provider: 'codex', current: true, problems: ['Corrigir vazamento'] } }));
	assert.match(card().textContent, /Revisãocom problemas/);
	assert.match(card().textContent, /Corrigir vazamento/);
	assert.match(card().textContent, /Confira os problemas da revisão antes de abrir o PR/);
	ui.render(snapshot({ ...passed, review: { approved: true, provider: 'codex', current: true, problems: [] } }));
	assert.match(card().textContent, /Revisãoaprovada por codex/);
});

test('recent task search and filters combine states, empty results, running visibility and preserved drafts', () => {
	const ui = page();
	const jobs = [
		job(),
		job({ id: 'confirm', request: 'Review login', goal: 'Improve ACCESS', reasonCode: undefined, questions: [], state: 'planning', actions: ['confirm', 'replan', 'drop'] }),
		job({ id: 'recover', request: 'Repair login', state: 'blocked_test', planConfirmed: true, reasonCode: 'test_failed', questions: [], actions: ['resume', 'discard', 'archive'] }),
		job({ id: 'quota', request: 'Wait for quota', state: 'blocked_quota', planConfirmed: true, reasonCode: 'quota', questions: [], actions: ['resume', 'discard', 'archive'] }),
		job({ id: 'passed', request: 'Login done', state: 'passed', planConfirmed: true, reasonCode: undefined, questions: [], actions: ['pr', 'archive'] }),
		job({ id: 'pr', request: 'Docs published', state: 'pr_open', planConfirmed: true, reasonCode: undefined, questions: [], actions: ['openPr', 'archive'] }),
		job({ id: 'stale', request: 'Recover saved execution', state: 'running', planConfirmed: true, reasonCode: undefined, questions: [], actions: ['resume', 'archive'] }),
	];
	const snapshot = state({ jobs });
	const visible = (pageUi = ui) => jobs.filter((j) => !pageUi.field('oq-job:' + j.id).parent.hidden).map((j) => j.id);
	ui.render(snapshot);
	assert.deepEqual(visible(), jobs.map((j) => j.id));
	assert.match(ui.node('.oq-task-controls').textContent, /até 20/);
	assert.ok(ui.button('Todas (7)'));
	assert.ok(ui.button('Em andamento (1)'));
	assert.ok(ui.button('Aguardando ação (4)'));
	assert.ok(ui.button('Concluídas (2)'));
	for (const id of [ID, 'confirm', 'recover', 'stale']) {
		assert.ok(ui.field('oq-job:' + id).parent.classList.contains('oq-needs-action'));
	}
	assert.equal(ui.field('oq-job:passed').parent.classList.contains('oq-needs-action'), false);
	ui.type('oq-request', 'New task draft');
	ui.type(`oq-reply:${ID}`, 'Keep this response');
	ui.field('oq-job:' + ID).dispatch('click');
	assert.equal(ui.field('oq-job:' + ID).attributes['aria-expanded'], 'false');
	for (const [filter, query, expected] of [
		['Aguardando ação (4)', 'LOGIN', ['confirm', 'recover']],
		['Concluídas (2)', 'LOGIN', ['passed']],
		['Em andamento (1)', 'LOGIN', []],
		['Todas (7)', ' access ', ['confirm']],
		['Todas (7)', 'improve the docs', [ID]],
	]) {
		ui.click(filter);
		ui.type('oq-task-search', query);
		assert.deepEqual(visible(), expected, filter + ': ' + query);
		assert.equal(ui.node('.oq-task-empty').hidden, expected.length > 0);
	}
	assert.equal(ui.field('oq-job:' + ID).attributes['aria-expanded'], 'false', 'filters preserve manual collapse');
	assert.equal(ui.field(`oq-reply:${ID}`).value, 'Keep this response');
	ui.click('Aguardando ação (4)');
	ui.type('oq-task-search', 'not found');
	assert.match(ui.node('.oq-task-empty').textContent, /Nenhuma tarefa corresponde/);
	ui.render({ ...snapshot, running: { ...running('run'), jobId: 'passed' } });
	assert.deepEqual(visible(), ['passed'], 'the running task bypasses both search and category');
	assert.equal(ui.button('Retomar descartando sobras').disabled, true, 'existing busy protection remains');

	assert.equal(ui.node('.oq-task-empty').hidden, false, 'zero matches still explains the filter');
	assert.equal(ui.node('.oq-jobs').children.find((n) => n.textContent.startsWith('A tarefa em execução')).hidden, false);
	assert.equal(ui.field('oq-task-search').value, 'not found');
	assert.equal(ui.field('oq-task-filter:waiting').attributes['aria-pressed'], 'true');
	assert.equal(ui.field('oq-request').value, 'New task draft');
	assert.equal(ui.field(`oq-reply:${ID}`).value, 'Keep this response');
	assert.equal(ui.field('oq-job:' + ID).attributes['aria-expanded'], 'false');
	assert.equal(ui.patch({ ...snapshot, running: { ...running('run'), jobId: 'passed', log: ['new output'] } }), true);
	const reopened = page(ui.memo);
	reopened.render(snapshot);
	assert.equal(reopened.field('oq-task-search').value, 'not found');
	assert.equal(reopened.field('oq-task-filter:waiting').attributes['aria-pressed'], 'true');
	ui.click('Limpar filtros');
	assert.deepEqual(visible(), jobs.map((j) => j.id));
	assert.equal(ui.field('oq-task-search').value, '');
	assert.equal(ui.field('oq-job:' + ID).attributes['aria-expanded'], 'false');
	ui.render(snapshot);
	assert.equal(ui.field('oq-task-search').value, '');
	assert.equal(ui.field('oq-job:' + ID).attributes['aria-expanded'], 'false');
	assert.deepEqual(ui.messages, [], 'filtering sends no commands');
	ui.render(snapshot);
	ui.click('Retomar descartando sobras');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.discard', { id: 'recover' }]);
	ui.click('Arquivar');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.archive', { id: 'recover' }]);
	ui.click('Descartar plano');
	assert.deepEqual(ui.messages.at(-1), ['orchestra.drop', { id: ID }]);
	ui.type('oq-task-search', 'missing');
	ui.render(state({ jobs: [] }));
	assert.equal(ui.node('.oq-task-empty').hidden, false);
	assert.match(ui.node('.oq-task-empty').textContent, /Nenhuma tarefa recente/);
	assert.ok(ui.button('Todas (0)'));
	ui.click('Limpar filtros');
	assert.match(ui.node('.oq-task-empty').textContent, /Nenhuma tarefa recente/);
});
