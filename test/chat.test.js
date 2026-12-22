// View Chat: os protocolos do Claude Code e do Codex contra processos de mentira, e o controlador da view.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const OUT = process.env.LAUNCHER_TEST_OUT || path.resolve(__dirname, '../out');
const agents = require(path.join(OUT, 'chat-agents.js'));
const { validateMessage } = require(path.join(OUT, 'history.js'));
// O processo de mentira é um script com `#!`, que o Windows não executa sem shell.
const skip = process.platform === 'win32';

const HEADER = `#!${process.execPath}
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const log = (m) => require('fs').appendFileSync(__dirname + '/log', JSON.stringify(m) + '\\n');
require('readline').createInterface({ input: process.stdin }).on('line', (line) => { const m = JSON.parse(line); log(m); receive(m); });
`;
const CLAUDE = HEADER + `
const ok = (m, response) => out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } });
function receive(m) {
  if (m.type === 'control_request') {
    const r = m.request;
    if (r.subtype === 'initialize') ok(m, { current_permission_mode: 'default', commands: [{ name: 'review', description: 'Revisa' }], models: [
      { value: 'default', resolvedModel: 'big-1', displayName: 'Default', supportedEffortLevels: ['low', 'high'], supportsAutoMode: true },
      { value: 'big', resolvedModel: 'big-1', displayName: 'Big', supportedEffortLevels: ['low', 'high'], supportsAutoMode: true },
      { value: 'small', resolvedModel: 'small-1', displayName: 'Small', overflow: true }] });
    else if (r.subtype === 'get_settings') ok(m, { applied: { model: 'big-1', effort: 'high' } });
    else if (r.subtype === 'set_permission_mode' && r.mode === 'auto') out({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'auto indisponível' } });
    else ok(m, {});
    return;
  }
  if (m.type === 'control_response') {
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'saída', is_error: false }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'Oi!' });
    return;
  }
  if (m.message.content.at(-1).text === 'cair') { process.stderr.write('quebrou'); process.exit(3); }
  if (m.message.content.at(-1).text === '/context') { out({ type: 'result', subtype: 'success', is_error: false, result: 'uso: 10%', uuid: 'u' }); return; }
  out({ type: 'system', subtype: 'init', session_id: 's-1' });
  out({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } });
  for (const text of ['O', 'i!']) out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
  out({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Oi!' }] } });
  out({ type: 'assistant', parent_tool_use_id: 'sub', message: { id: 'm2', content: [{ type: 'text', text: 'subagente' }] } });
  out({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'rm x' } }] } });
  out({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm x', dangerouslyDisableSandbox: true }, permission_suggestions: [
    { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm x' }], behavior: 'allow', destination: 'localSettings' }, { type: 'setMode', mode: 'acceptEdits', destination: 'session' }] } });
}`;
const CODEX = HEADER + `
const note = (method, params) => out({ method, params: { threadId: 'T', ...params } });
function receive(m) {
  if (m.method === 'initialize') out({ id: m.id, result: {} });
  if (m.method === 'model/list') out({ id: m.id, result: { data: [{ model: 'gpt', displayName: 'GPT', supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' }, { model: 'velho', hidden: true }] } });
  if (m.method === 'skills/list') out({ id: m.id, result: { data: [{ skills: [{ name: 'pdf', description: 'PDF', enabled: true }, { name: 'off', enabled: false }] }] } });
  if (m.method === 'thread/start') out({ id: m.id, result: { thread: { id: 'T' }, model: 'gpt', reasoningEffort: null } });
  if (m.method === 'turn/start') {
    out({ id: m.id, result: { turn: { id: 'U' } } });
    note('item/agentMessage/delta', { threadId: 'outra', itemId: 'x', delta: 'subagente' });
    note('item/agentMessage/delta', { itemId: 'a', delta: 'ok' });
    note('item/completed', { item: { type: 'agentMessage', id: 'a', text: 'ok' } });
    note('item/started', { item: { type: 'fileChange', id: 'f', changes: [{ path: 'a.txt', diff: '+oi' }] } });
    out({ id: 0, method: 'item/fileChange/requestApproval', params: { threadId: 'T', itemId: 'f' } });
  }
  if (m.id === 0 && m.result) {
    note('item/completed', { item: { type: 'fileChange', id: 'f', status: 'declined' } });
    out({ id: 9, method: 'item/tool/requestUserInput', params: { threadId: 'T' } });
    note('turn/completed', { turn: { status: 'failed', error: { message: 'sem cota' } } });
  }
}`;

function fake(t, source, Agent, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-chat-'));
  const bin = path.join(dir, 'agent.cjs'), events = [], waiters = [];
  fs.writeFileSync(bin, source, { mode: 0o755 });
  const agent = new Agent({ bin, cwd: dir, emit: (event) => { events.push(event); waiters.splice(0).forEach((check) => check()); }, ...extra });
  t.after(() => { agent.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  const until = (type) => new Promise((resolve) => { const check = () => { const found = events.find((event) => event.type === type); if (found) { resolve(found); } else { waiters.push(check); } }; check(); });
  const sent = () => fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  return { agent, events, until, sent, dir };
}

test('Claude: modelos, texto em pedaços, permissão só da sessão e comando local', { skip }, async (t) => {
  const f = fake(t, CLAUDE, agents.ClaudeAgent);
  const start = await f.agent.start();
  assert.deepEqual(start.choice, { model: 'big', effort: 'high', mode: 'manual' });
  assert.deepEqual(start.models.map((model) => [model.id, model.extra, model.auto]), [['default', false, true], ['big', false, true], ['small', true, false]]);
  assert.deepEqual(start.commands, [{ text: '/review', description: 'Revisa' }]);

  const image = path.join(f.dir, 'a.png'), spaced = path.join(f.dir, 'com espaço.txt');
  fs.writeFileSync(image, 'png');
  await f.agent.send({ text: 'oi', files: [image, spaced], openFile: '/p/aberto.ts' }, { model: 'big', effort: 'low', mode: 'plan' });
  const ask = await f.until('ask');
  assert.equal(ask.canRemember, true);
  assert.equal(ask.detail, 'rm x\n{"dangerouslyDisableSandbox":true}', 'a opção perigosa aparece no pedido');
  f.agent.answer('p1', 'always');
  f.agent.answer('p1', 'deny');
  await f.until('done');
  assert.equal(f.agent.sessionId, 's-1');
  assert.deepEqual(f.events.map((event) => event.type), ['delta', 'delta', 'tool', 'ask', 'toolDone', 'done'], 'sem repetir o texto nem mostrar o subagente');

  const sent = f.sent(), requests = sent.filter((line) => line.type === 'control_request').map((line) => line.request);
  assert.deepEqual(requests.slice(2), [{ subtype: 'apply_flag_settings', settings: { effortLevel: 'low' } }, { subtype: 'set_permission_mode', mode: 'plan' }], 'só o que mudou');
  const content = sent.find((line) => line.type === 'user').message.content;
  assert.deepEqual(content.map((block) => block.type), ['image', 'text', 'text']);
  assert.equal(content[2].text, `oi\n\n@"${spaced}"`);
  const answers = sent.filter((line) => line.type === 'control_response');
  assert.equal(answers.length, 1, 'um pedido recebe uma resposta só');
  assert.deepEqual(answers[0].response.response.updatedPermissions, [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm x' }], behavior: 'allow', destination: 'session' }]);

  f.events.length = 0;
  await f.agent.send({ text: '/context', files: [], openFile: '/p/aberto.ts' }, { model: 'big', effort: 'low', mode: 'plan' });
  await f.until('done');
  assert.equal(f.events[0].text, 'uso: 10%');
  assert.equal(f.sent().at(-1).message.content.length, 1, 'comando vai sozinho');
  await assert.rejects(f.agent.send({ text: 'x', files: [] }, { model: 'big', effort: 'low', mode: 'auto' }), /auto indisponível/);
});

test('o processo que cai avisa o motivo e recusa novas chamadas; fechar não avisa', { skip }, async (t) => {
  const f = fake(t, CLAUDE, agents.ClaudeAgent);
  await f.agent.start();
  await f.agent.send({ text: 'cair', files: [] }, { mode: 'manual' });
  assert.equal((await f.until('exit')).error, 'quebrou');
  await assert.rejects(f.agent.send({ text: 'x', files: [] }, { mode: 'plan' }));
  const missing = fake(t, CLAUDE, agents.ClaudeAgent, { bin: path.join(f.dir, 'nada') });
  await assert.rejects(missing.agent.start(), /ENOENT/);
  const closed = fake(t, CLAUDE, agents.ClaudeAgent), starting = closed.agent.start();
  closed.agent.dispose();
  await assert.rejects(starting);
  assert.deepEqual(closed.events, []);
});

test('Codex: skills, diff no pedido de edição, recusa e falha do turno', { skip }, async (t) => {
  const f = fake(t, CODEX, agents.CodexAgent);
  const start = await f.agent.start();
  assert.deepEqual([start.choice, start.models.map((model) => model.id), start.commands], [{ model: 'gpt', effort: 'low', mode: 'manual' }, ['gpt'], [{ text: '$pdf', description: 'PDF' }]]);
  await f.agent.send({ text: 'oi', files: ['/x/a.png', '/x/b.txt'] }, start.choice);
  const ask = await f.until('ask');
  assert.deepEqual([ask.id, ask.detail], ['0', 'a.txt\n+oi']);
  f.agent.answer('0', 'deny');
  assert.equal((await f.until('done')).error, 'sem cota');
  assert.deepEqual(f.events.map((event) => event.type), ['delta', 'tool', 'ask', 'toolDone', 'done']);
  assert.equal(f.agent.sessionId, 'T');
  const turn = f.sent().find((line) => line.method === 'turn/start').params;
  assert.deepEqual(turn.input, [{ type: 'localImage', path: '/x/a.png' }, { type: 'text', text: 'oi\n\n/x/b.txt', text_elements: [] }]);
  assert.deepEqual([turn.model, turn.effort, turn.approvalPolicy], ['gpt', 'low', 'untrusted']);
  assert.deepEqual(f.sent().find((line) => line.id === 0).result, { decision: 'decline' });
});

test('nenhum modo do Codex libera o disco inteiro nem deixa de perguntar', () => {
  for (const mode of agents.CHAT_MODES) {
    const policy = agents.codexPolicy(mode);
    assert.equal(policy.sandboxPolicy.type, mode === 'plan' ? 'readOnly' : 'workspaceWrite');
    assert.equal(policy.sandboxPolicy.networkAccess, false);
    assert.notEqual(policy.approvalPolicy, 'never');
    assert.equal(policy.approvalsReviewer, mode === 'auto' ? 'auto_review' : 'user');
  }
});

const MODELS = [{ id: 'big', name: 'Big', description: '', efforts: ['low', 'high'], defaultEffort: 'low', auto: true, extra: false }, { id: 'small', name: 'Small', description: '', efforts: [], auto: false, extra: false }];
function controller({ saved = {}, folder = '/p', bin = '/bin/x', failStart = false, editorCommands = [] } = {}) {
  const contexts = [], created = [], posted = [], state = { saved, failStart, folders: folder ? [{ uri: { scheme: 'file', fsPath: folder } }] : [], sessions: [], codexSessions: [], pick: () => undefined, confirm: undefined };
  class Fake {
    constructor(options) { this.options = options; this.calls = []; created.push(this); }
    async start() { if (state.failStart) { throw new Error('sem login'); } if (this.options.resume) { state.history?.forEach((event) => this.options.emit(event)); } return { models: MODELS, commands: [], choice: { model: 'big', effort: 'low', mode: 'manual' } }; }
    async send(message, choice) { this.calls.push(['send', message.text, choice, message.context]); this.sessionId ??= this.options.resume ?? 's' + created.indexOf(this); }
    answer(...args) { this.calls.push(['answer', ...args]); }
    interrupt() { this.calls.push(['interrupt']); }
    dispose() { this.disposed = true; }
  }
  const disposable = () => ({ dispose() {} });
  const vscode = {
    Uri: { joinPath: (...parts) => parts.join('/'), file: (fsPath) => ({ scheme: 'file', fsPath }) },
    window: { registerWebviewViewProvider: disposable, visibleTextEditors: [], onDidChangeActiveTextEditor: disposable, showOpenDialog: async () => [{ scheme: 'file', fsPath: '/p/a.txt' }], showWarningMessage: async () => state.confirm, showQuickPick: async (options) => state.pick(await options) },
    workspace: { get workspaceFolders() { return state.folders; }, onDidChangeWorkspaceFolders: disposable },
    extensions: { getExtension: () => undefined, onDidChange: disposable }, commands: { getCommands: async () => editorCommands, executeCommand: async (...args) => { contexts.push(args); } },
  };
  const stubs = { vscode, './chat-agents': { ...agents, ClaudeAgent: Fake, CodexAgent: Fake, findCodex: async () => bin }, './plugins': { findClaude: async () => bin },
    './sessions': { listSessionsAsync: async () => ({ sessions: state.sessions }) },
    './codex-sessions': { CODEX_SESSION_PREFIX: 'codex:', localCodexHome: () => '/codex', listCodexSessionsAsync: async () => ({ sessions: state.codexSessions }) } };
  const logins = { signedOut: [], asked: [], onDidChange: (fn) => { logins.fire = fn; return disposable(); }, refresh: async () => {}, signIn: async (id) => { logins.asked.push(id); } };
  const module = { exports: {} }, filename = path.join(OUT, 'chat.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, Error, require: (id) => stubs[id] ?? require(id.startsWith('.') ? path.join(OUT, id) : id) }, { filename });
  const chat = new module.exports.ChatController({ extensionUri: '/ext', globalState: { get: () => state.saved, update: async (_key, value) => { state.saved = value; } } }, () => 'claude', logins);
  let receive;
  chat.resolveWebviewView({ onDidDispose: disposable, webview: { cspSource: 'csp', asWebviewUri: String, postMessage: async (message) => { posted.push(JSON.parse(JSON.stringify(message))); }, onDidReceiveMessage: (fn) => { receive = fn; } } });
  return { logins, contexts, chat, created, state, receive: (message) => receive(message), last: () => posted.filter((message) => message.type === 'state').at(-1),
    posted, items: () => JSON.parse(JSON.stringify(chat.active.items)) };
}

test('sem login, a view oferece o botão; depois dele o agente é reaberto', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  f.logins.signedOut = ['claude', 'codex'];
  f.logins.fire();
  assert.deepEqual(f.last().signedOut, ['claude', 'codex']);
  await f.receive({ command: 'login', key: 'codex' });
  await f.receive({ command: 'login', key: 'outro' });
  assert.deepEqual(f.logins.asked, ['codex']);
  f.logins.signedOut = ['codex'];
  f.logins.fire();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([f.created.length, f.created[0].disposed, f.last().signedOut], [2, true, ['codex']]);
});

test('só a resposta explícita da CLI pede login', () => {
  assert.equal(agents.saysSignedOut('claude', '{"loggedIn": false}'), true);
  assert.equal(agents.saysSignedOut('codex', 'Not logged in'), true);
  for (const [provider, output] of [['claude', '{"loggedIn": true}'], ['claude', 'erro'], ['claude', ''], ['codex', 'Logged in using ChatGPT'], ['codex', '']]) {
    assert.equal(agents.saysSignedOut(provider, output), false, output);
  }
});

test('a escolha é guardada por agente, cabe no modelo e vai com a mensagem', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'effort', key: 'high' });
  await f.receive({ command: 'mode', key: 'auto' });
  await f.receive({ command: 'mode', key: 'bypassPermissions' });
  assert.deepEqual(f.last().choice, { model: 'big', effort: 'high', mode: 'auto' });
  await f.receive({ command: 'model', key: 'small' });
  assert.deepEqual(f.last().choice, { model: 'small', mode: 'manual' }, 'sem automático nem intensidade neste modelo');
  await f.receive({ command: 'attach' });
  await f.receive({ command: 'send', text: 'oi' });
  assert.equal(f.created.length, 1);
  assert.deepEqual([f.last().busy, f.last().files, f.items()[0]], [true, [], { kind: 'user', text: 'oi', files: ['a.txt'], by: 'claude' }]);
  assert.equal(f.state.saved.claude.model, 'small');
  await f.receive({ command: 'new' });
  await f.receive({ command: 'provider', key: 'codex' });
  assert.deepEqual([f.last().provider, f.last().tabs.length, f.last().choice.model, f.created[0].disposed], ['codex', 2, 'big', undefined]);
  await f.receive({ command: 'provider', key: 'claude' });
  assert.deepEqual([f.last().provider, f.last().tabs.length, f.last().choice.model, f.created[2].disposed], ['claude', 2, 'small', true], 'a troca usa a escolha guardada do agente');
  f.created[2].options.emit({ type: 'message', id: 'x', text: 'atrasada' });
  assert.deepEqual(f.items(), [], 'a conversa fechada não escreve na nova');
});

test('os dois agentes se revezam na mesma aba: cada um retoma a sua sessão e recebe só o que perdeu', async () => {
  const f = controller(), done = (index, ...events) => [...events, { type: 'done' }].forEach((event) => f.created[index].options.emit(event));
  const context = (index) => f.created[index].calls.filter(([name]) => name === 'send').at(-1)[3];
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'mode', key: 'plan' });
  await f.receive({ command: 'send', text: 'planeje' });
  await f.receive({ command: 'provider', key: 'codex' });
  assert.deepEqual([f.last().provider, f.created.length], ['claude', 1], 'não troca no meio de uma resposta');
  done(0, { type: 'tool', id: 't', name: 'ExitPlanMode', summary: '', detail: 'passo <b>1</b>' }, { type: 'message', id: 'a', text: 'plano pronto' });
  assert.equal(context(0), undefined);

  await f.receive({ command: 'provider', key: 'codex' });
  assert.deepEqual([f.last().provider, f.last().tabs.length, f.items().length, f.created[0].disposed, f.created[1].options.resume], ['codex', 1, 3, true, undefined]);
  await f.receive({ command: 'send', text: 'execute' });
  assert.match(context(1), /User: planeje[\s\S]*passo <b>1< \/b>[\s\S]*Claude Code: plano pronto/);
  assert.doesNotMatch(context(1), /execute/);
  done(1, { type: 'message', id: 'a', text: 'feito' });
  await f.receive({ command: 'send', text: 'mais' });
  assert.equal(context(1), undefined, 'o que já foi passado não se repete');
  done(1);

  // Outra aba muda a escolha guardada: a desta conversa não afrouxa junto.
  f.state.saved = { ...f.state.saved, claude: { model: 'big', mode: 'auto' } };
  await f.receive({ command: 'provider', key: 'claude' });
  assert.deepEqual([f.created[2].options.resume, f.last().choice.mode], ['s0', 'plan']);
  await f.receive({ command: 'send', text: '/context' });
  assert.equal(context(2), undefined, 'comando vai sozinho');
  done(2);
  await f.receive({ command: 'send', text: 'revise' });
  assert.match(context(2), /User: execute[\s\S]*Codex: feito[\s\S]*User: mais/);
  assert.doesNotMatch(context(2), /planeje/);
  assert.deepEqual(f.items().filter((item) => item.kind === 'user').map((item) => item.by), ['claude', 'codex', 'codex', 'claude', 'claude']);
});

test('uma conversa do histórico passa ao outro agente na mesma aba; falha ao ler mantém a aba original', async () => {
  const f = controller();
  f.state.sessions = [{ id: 'c1', title: 'Antiga', updated: 1 }];
  f.state.history = [{ type: 'user', text: 'x'.repeat(70_000) }, { type: 'message', id: 'a', text: 'fim' }];
  f.state.pick = (options) => options[0];
  await f.receive({ command: 'history' });
  await f.receive({ command: 'provider', key: 'codex' });
  await f.receive({ command: 'send', text: 'continue' });
  const [, , , context] = f.created.at(-1).calls[0];
  assert.ok(context.length < 61_000 && context.endsWith('Claude Code: fim'), 'só o fim de uma conversa longa');
  await f.receive({ command: 'history' });
  assert.equal(f.last().tabs.length, 2, 'a sessão do Claude continua nesta aba');
  const failed = controller({ failStart: true });
  failed.state.sessions = f.state.sessions; failed.state.pick = f.state.pick;
  await failed.receive({ command: 'history' });
  const original = failed.last().tab;
  await failed.receive({ command: 'provider', key: 'codex' });
  assert.deepEqual(failed.last().tabs.map((tab) => tab.title), ['', 'Antiga']);
  assert.equal(failed.last().tab, original);
  assert.equal(failed.last().provider, 'claude');
  assert.equal(failed.created.length, 2, 'tenta carregar a sessão original, sem abrir um agente sem contexto');
  failed.state.failStart = false;
  failed.state.history = [{ type: 'user', text: 'pedido anterior' }, { type: 'message', id: 'a', text: 'resposta anterior' }];
  await failed.receive({ command: 'provider', key: 'codex' });
  assert.equal(failed.last().tab, original);
  assert.equal(failed.last().tabs.length, 2);
  assert.equal(failed.last().provider, 'codex');
  await failed.receive({ command: 'send', text: 'continue' });
  assert.match(failed.created.at(-1).calls[0][3], /pedido anterior[\s\S]*resposta anterior/);
});

test('trocar o modelo após uma resposta mantém a aba, a conversa e a sessão', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'comece o trabalho' });
  f.created[0].options.emit({ type: 'message', id: 'a', text: 'primeira resposta' });
  f.created[0].options.emit({ type: 'done' });
  const original = f.last().tab, items = f.items();
  await f.receive({ command: 'model', key: 'small' });
  assert.equal(f.last().tab, original);
  assert.equal(f.last().tabs.length, 1);
  assert.deepEqual(f.items(), items);
  await f.receive({ command: 'send', text: 'continue' });
  assert.equal(f.created.length, 1);
  assert.equal(f.created[0].calls.at(-1)[2].model, 'small');
  assert.equal(f.created[0].sessionId, 's0');
  f.created[0].options.emit({ type: 'message', id: 'b', text: 'segunda resposta' });
  assert.deepEqual(f.items().filter((item) => item.kind === 'assistant').map((item) => [item.by, item.model, item.effort]), [['claude', 'Big', 'low'], ['claude', 'Small', undefined]]);
});

test('cada aba tem a sua conversa: só a que está à vista escreve na página, e o clique vale para a aba em que foi dado', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'primeira' });
  await f.receive({ command: 'new' });
  await f.receive({ command: 'provider', key: 'codex' });
  await f.receive({ command: 'send', text: 'segunda' });
  assert.deepEqual(f.last().tabs.map((tab) => [tab.id, tab.provider, tab.title, tab.busy]), [['1', 'claude', 'primeira', true], ['2', 'codex', 'segunda', true]]);
  const ask = { type: 'ask', id: '0', name: 'Bash', detail: 'ls', reason: '', canRemember: false };
  f.posted.length = 0;
  f.created[0].options.emit(ask);
  assert.ok(f.posted.every((message) => message.type === 'state'), 'a aba de trás só atualiza a barra');
  assert.deepEqual([f.last().tab, f.last().tabs.map((tab) => tab.waiting)], ['2', [true, false]]);
  f.created[2].options.emit(ask);
  await f.receive({ command: 'answer', id: '0', key: 'allow', tab: '1' });
  await f.receive({ command: 'answer', id: '0', key: 'allow', tab: '9' });
  assert.deepEqual(f.created.map((agent) => agent.calls.filter(([name]) => name === 'answer').length), [1, 0, 0]);
  await f.receive({ command: 'selectTab', key: '1', tab: '2' });
  const shown = f.posted.filter((message) => message.type === 'items').at(-1);
  assert.deepEqual([shown.tab, shown.items[0].text, f.last().tab], ['1', 'primeira', '1']);

  await f.receive({ command: 'closeTab', key: '1' });
  assert.equal(f.last().tabs.length, 2, 'uma aba trabalhando só fecha com confirmação');
  f.state.confirm = 'Fechar aba';
  await f.receive({ command: 'closeTab', key: '1' });
  assert.deepEqual([f.created[0].disposed, f.last().tab, f.last().tabs.length], [true, '2', 1]);
  await f.receive({ command: 'closeTab', key: '2' });
  assert.deepEqual([f.last().tabs.map((tab) => tab.id), f.items()], [['3'], []], 'fechar a última abre uma vazia');
});

test('mensagens enviadas durante um turno esperam na fila, que se reordena, pausa e cancela', async () => {
  const f = controller();
  const sent = () => f.created[0].calls.filter(([name]) => name === 'send').map(([, text]) => text);
  const waiting = () => f.last().queue.map((message) => message.text + (message.paused ? ' (pausada)' : ''));
  const act = async (command, text) => f.receive({ command, id: f.last().queue.find((message) => message.text === text).id });
  const finish = async (event = {}) => { f.created[0].options.emit({ type: 'done', ...event }); await new Promise(setImmediate); };
  await f.receive({ command: 'ready' });
  for (const text of ['um', 'dois', 'três', 'quatro', 'cinco']) { await f.receive({ command: 'send', text }); }
  assert.deepEqual([sent(), waiting()], [['um'], ['dois', 'três', 'quatro', 'cinco']]);
  await act('queueUp', 'três');
  await act('queueUp', 'três');
  await act('queueCancel', 'quatro');
  await act('queueToggle', 'três');
  assert.deepEqual(waiting(), ['três (pausada)', 'dois', 'cinco']);
  await finish();
  assert.deepEqual([sent(), waiting(), f.last().busy], [['um', 'dois'], ['três (pausada)', 'cinco'], true], 'a pausada fica e a seguinte vai');
  await f.receive({ command: 'stop' });
  await finish();
  assert.deepEqual([sent().length, waiting(), f.last().busy], [2, ['três (pausada)', 'cinco (pausada)'], false], 'parar segura a fila');
  await act('queueToggle', 'três');
  await act('queueToggle', 'cinco');
  assert.deepEqual([sent().at(-1), waiting()], ['três', ['cinco']], 'liberar com o agente parado envia na hora');
  await finish({ error: 'sem cota' });
  assert.deepEqual([sent().length, waiting()], [3, ['cinco (pausada)']], 'um erro não gasta o resto da fila');
});

test('o histórico abre a conversa em outra aba, com o que já foi dito, e não a abre duas vezes', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  f.state.sessions = [{ id: 'c1', title: 'Do Claude', updated: 1 }];
  f.state.codexSessions = [{ id: 'codex:x1', title: 'Do Codex', updated: 2, provider: 'codex' }];
  f.state.history = [{ type: 'user', text: 'oi' }, { type: 'message', id: 'a', text: 'olá' }, { type: 'tool', id: 't', name: 'Bash', summary: '', detail: '' }];
  f.state.pick = (options) => options[0];
  await f.receive({ command: 'history' });
  assert.deepEqual([f.created[1].options.resume, f.last().provider, f.last().tabs.map((tab) => tab.title)], ['x1', 'codex', ['', 'Do Codex']]);
  assert.deepEqual(f.items().map((item) => item.text ?? item.status), ['oi', 'olá', 'stopped']);
  await f.receive({ command: 'selectTab', key: '1' });
  await f.receive({ command: 'history' });
  assert.deepEqual([f.last().tab, f.last().tabs.length], ['2', 2]);
  f.created[1].sessionId = 'x1';
  f.created[1].options.emit({ type: 'exit', error: 'caiu' });
  const before = f.items().length;
  await f.receive({ command: 'send', text: 'de novo' });
  assert.deepEqual([f.created[2].options.resume, f.items().length], ['x1', before + 1], 'retomar depois de uma queda não repete a conversa');
});

test('retomar mostra só o que foi dito na conversa, sem o contexto que os agentes juntam', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-chat-')), previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  t.after(() => { if (previous === undefined) { delete process.env.CLAUDE_CONFIG_DIR; } else { process.env.CLAUDE_CONFIG_DIR = previous; } fs.rmSync(dir, { recursive: true, force: true }); });
  const { sessionsDir } = require(path.join(OUT, 'sessions.js'));
  const user = (content, extra) => ({ type: 'user', message: { content }, ...extra }), text = (value) => ({ type: 'text', text: value });
  fs.mkdirSync(sessionsDir(dir), { recursive: true });
  fs.writeFileSync(path.join(sessionsDir(dir), 's.jsonl'), [
    user([text('<ide_opened_file>x</ide_opened_file>'), text('oi <b>você</b>')]), user('interno', { isMeta: true }), user('subagente', { isSidechain: true }),
    user('<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>12</command-args>'),
    { type: 'assistant', message: { id: 'm', content: [text('olá'), { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }] } },
    user([{ type: 'tool_result', tool_use_id: 't', content: 'a.txt' }]),
  ].map((line) => JSON.stringify(line)).join('\n'));
  // Sem processo: só a leitura do que está gravado.
  const replay = async (Agent, fields, ...args) => { const events = []; await Object.assign(Object.create(Agent.prototype), { cwd: dir, streamed: new Set(), emit: (event) => events.push(event), ...fields }).replay(...args); return events.map((event) => [event.type, event.text ?? event.output ?? event.summary]); };
  assert.deepEqual(await replay(agents.ClaudeAgent, { spoke: '' }, 's'), [['user', 'oi <b>você</b>'], ['user', '/review 12'], ['message', 'olá'], ['tool', 'ls'], ['toolDone', 'a.txt']]);
  assert.deepEqual(await replay(agents.ClaudeAgent, {}, 'não-existe'), []);
  // O contexto passado de um agente ao outro também não aparece.
  const sent = [];
  await agents.ClaudeAgent.prototype.send.call({ applied: { mode: 'manual' }, write: (line) => sent.push(line) }, { text: 'oi', files: [], context: 'do Codex' }, { mode: 'manual' });
  await agents.CodexAgent.prototype.send.call({ thread: 'T', call: async (_method, params) => { sent.push(params); return {}; } }, { text: 'oi', files: [], context: 'do Claude' }, { mode: 'manual' });
  assert.match(sent[0].message.content[0].text, /do Codex/);
  assert.match(sent[1].input[0].text, /do Claude/);
  fs.writeFileSync(path.join(sessionsDir(dir), 'h.jsonl'), JSON.stringify(sent[0]));
  assert.deepEqual(await replay(agents.ClaudeAgent, {}, 'h'), [['user', 'oi']]);
  assert.deepEqual(await replay(agents.CodexAgent, { thread: 'T', call: async () => ({ thread: { turns: [{ items: [{ type: 'userMessage', id: 'u', content: sent[1].input }] }] } }) }), [['user', 'oi']]);
  const turns = [{ items: [{ type: 'userMessage', id: 'u', content: [text('# Context from my IDE setup:\n\n## My request for Codex:\noi')] }, { type: 'agentMessage', id: 'a', text: 'olá' },
    { type: 'commandExecution', id: 'c', command: 'ls', aggregatedOutput: 'a.txt', status: 'completed' }, { type: 'webSearch', id: 'w', query: 'q' }] }];
  assert.deepEqual(await replay(agents.CodexAgent, { thread: 'T', edits: new Map(), call: async () => ({ thread: { turns } }) }),
    [['user', 'oi'], ['message', 'olá'], ['tool', 'ls'], ['toolDone', 'a.txt'], ['tool', 'q'], ['toolDone', '']]);
});

test('arquivo colado vira anexo com nome seguro, fica na aba dele e some ao fechá-la', async () => {
  const f = controller(), data = new Uint8Array([1, 2]);
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'paste', key: '../a:b.png', data });
  await f.receive({ command: 'paste', key: 'image.png', data });
  await f.receive({ command: 'paste', key: 'image.png', data });
  await f.receive({ command: 'paste', key: 'pasta' });
  assert.deepEqual(f.last().files, ['.._a_b.png', 'image.png', 'image.png']);
  const files = [...f.chat.active.files];
  assert.deepEqual([...fs.readFileSync(files[0])], [1, 2]);
  await f.receive({ command: 'new' });
  assert.deepEqual(f.last().files, []);
  await f.receive({ command: 'send', text: '', tab: '1' });
  f.created[0].options.emit({ type: 'done' });
  assert.ok(files.every((file) => fs.existsSync(file)), 'o agente ainda pode ler o arquivo');
  await f.receive({ command: 'closeTab', key: '1' });
  assert.ok(files.every((file) => !fs.existsSync(path.dirname(file))));
  await f.receive({ command: 'paste', key: 'b.txt', data });
  const [last] = f.chat.active.files;
  f.chat.dispose();
  assert.equal(fs.existsSync(last), false);
});

test('permissão respondida uma vez; queda do processo encerra pendências e retoma a conversa', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'oi' });
  const [agent] = f.created, { emit } = agent.options;
  emit({ type: 'tool', id: 't', name: 'Bash', summary: 'ls', detail: 'ls' });
  emit({ type: 'ask', id: '1', name: 'Bash', detail: 'ls', reason: '', canRemember: false });
  await f.receive({ command: 'answer', id: '1', key: 'sim' });
  await f.receive({ command: 'answer', id: '1', key: 'deny' });
  await f.receive({ command: 'answer', id: '1', key: 'allow' });
  assert.deepEqual(agent.calls.slice(1).map((call) => [...call]), [['answer', '1', 'deny']]);
  emit({ type: 'ask', id: '2', name: 'Edit', detail: '', reason: '', canRemember: false });
  emit({ type: 'exit', error: 'caiu' });
  assert.deepEqual(f.items().slice(1).map((item) => item.status ?? item.answer ?? item.text), ['stopped', 'deny', 'closed', 'caiu']);
  assert.equal(f.last().busy, false);
  await f.receive({ command: 'send', text: 'de novo' });
  assert.equal(f.created[1].options.resume, 's0');
});

test('sem pasta, sem binário ou com falha na partida, a view não fica presa em andamento', async () => {
  const none = controller({ folder: '' });
  await none.receive({ command: 'ready' });
  assert.deepEqual([none.last().hasFolder, none.last().starting], [false, false]);
  const missing = controller({ bin: '' });
  await missing.receive({ command: 'ready' });
  assert.deepEqual([missing.last().missing, missing.last().starting], [true, false]);
  const failed = controller({ failStart: true });
  await failed.receive({ command: 'send', text: 'oi' });
  assert.deepEqual([failed.last().busy, failed.items().at(-1).text], [false, 'sem login']);
});

test('a view fica na barra secundária e só vai para a de atividades onde o editor recusa a outra', async () => {
  for (const [editorCommands, inSidebar] of [[['workbench.view.extension.claude-code-launcher-chat'], false], [[], true]]) {
    const f = controller({ editorCommands });
    await new Promise(setImmediate);
    assert.deepEqual(f.contexts, [['setContext', 'claudeCodeLauncher.chatInSidebar', inSidebar]]);
  }
});

test('a view só aceita os comandos dela', () => {
  assert.ok(validateMessage({ command: 'send', text: 'x'.repeat(9000) }, 'chat'));
  assert.equal(validateMessage({ command: 'send', text: 'x'.repeat(400_001) }, 'chat'), undefined);
  assert.equal(validateMessage({ command: 'settings.set', key: 'language', text: 'en' }, 'chat'), undefined);
  assert.equal(validateMessage({ command: 'send', text: 'x' }, 'home'), undefined);
  assert.equal(validateMessage({ command: 'paste', key: 'a', data: new Uint8Array(20 * 1024 * 1024 + 1) }, 'chat'), undefined);
  assert.equal(validateMessage({ command: 'paste', key: 'a', data: 'texto' }, 'chat'), undefined);
  assert.equal(validateMessage({ command: 'paste', data: new Uint8Array(1) }, 'chat'), undefined);
});
