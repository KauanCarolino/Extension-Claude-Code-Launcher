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
		render(state) { host = new Element('main'); window.renderOrchestra(host, state, send, store); },
		field(key) { const node = host.querySelector(`[data-focus-key="${key}"]`); assert.ok(node, key); return node; },
		type(key, text) { const area = this.field(key); area.value = text; area.dispatch('input'); },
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
