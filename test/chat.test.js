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
  const contexts = [], created = [], posted = [], state = { saved, folders: folder ? [{ uri: { scheme: 'file', fsPath: folder } }] : [] };
  class Fake {
    constructor(options) { this.options = options; this.calls = []; created.push(this); }
    async start() { if (failStart) { throw new Error('sem login'); } return { models: MODELS, commands: [], choice: { model: 'big', effort: 'low', mode: 'manual' } }; }
    async send(message, choice) { this.calls.push(['send', message.text, choice]); this.sessionId = 's'; }
    answer(...args) { this.calls.push(['answer', ...args]); }
    interrupt() { this.calls.push(['interrupt']); }
    dispose() { this.disposed = true; }
  }
  const disposable = () => ({ dispose() {} });
  const vscode = {
    Uri: { joinPath: (...parts) => parts.join('/'), file: (fsPath) => ({ scheme: 'file', fsPath }) },
    window: { registerWebviewViewProvider: disposable, visibleTextEditors: [], onDidChangeActiveTextEditor: disposable, showOpenDialog: async () => [{ scheme: 'file', fsPath: '/p/a.txt' }], showWarningMessage: async () => undefined },
    workspace: { get workspaceFolders() { return state.folders; }, onDidChangeWorkspaceFolders: disposable },
    extensions: { getExtension: () => undefined, onDidChange: disposable }, commands: { getCommands: async () => editorCommands, executeCommand: async (...args) => { contexts.push(args); } },
  };
  const stubs = { vscode, './chat-agents': { ...agents, ClaudeAgent: Fake, CodexAgent: Fake, findCodex: async () => bin }, './plugins': { findClaude: async () => bin } };
  const module = { exports: {} }, filename = path.join(OUT, 'chat.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, Error, require: (id) => stubs[id] ?? require(id.startsWith('.') ? path.join(OUT, id) : id) }, { filename });
  const chat = new module.exports.ChatController({ extensionUri: '/ext', globalState: { get: () => state.saved, update: async (_key, value) => { state.saved = value; } } }, () => 'claude');
  let receive;
  chat.resolveWebviewView({ onDidDispose: disposable, webview: { cspSource: 'csp', asWebviewUri: String, postMessage: async (message) => { posted.push(JSON.parse(JSON.stringify(message))); }, onDidReceiveMessage: (fn) => { receive = fn; } } });
  return { contexts, chat, created, state, receive: (message) => receive(message), last: () => posted.filter((message) => message.type === 'state').at(-1),
    items: () => JSON.parse(JSON.stringify(chat.items)) };
}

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
  assert.deepEqual([f.last().busy, f.last().files, f.items()[0]], [true, [], { kind: 'user', text: 'oi', files: ['a.txt'] }]);
  await f.receive({ command: 'provider', key: 'codex' });
  assert.equal(f.last().provider, 'claude', 'não troca no meio de um turno');
  f.created[0].options.emit({ type: 'done' });
  await f.receive({ command: 'provider', key: 'codex' });
  assert.deepEqual([f.last().provider, f.last().choice.model, f.items().length, f.created[0].disposed], ['codex', 'big', 0, true]);
  assert.equal(f.state.saved.claude.model, 'small');
  f.created[0].options.emit({ type: 'message', id: 'x', text: 'atrasada' });
  assert.deepEqual(f.items(), [], 'a conversa fechada não escreve na nova');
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
  assert.equal(f.created[1].options.resume, 's');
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
});
