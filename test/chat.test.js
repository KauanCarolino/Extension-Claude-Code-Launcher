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
    // Como um Claude Code antigo: sem a barra dos plugins.
    else if (r.subtype.startsWith('ui_')) out({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'desconhecido' } });
    else ok(m, {});
    return;
  }
  if (m.type === 'control_response') {
    if (m.response.request_id !== 'p1') return;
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
    out({ id: 9, method: 'item/tool/call', params: { threadId: 'T' } });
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
  assert.deepEqual(requests.filter((request) => !request.subtype.startsWith('ui_')).slice(2), [{ subtype: 'apply_flag_settings', settings: { effortLevel: 'low' } }, { subtype: 'set_permission_mode', mode: 'plan' }], 'só o que mudou');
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

test('Claude: a barra dos plugins é redesenhada, e o clique usa o modo da página e começa um turno', { skip }, async (t) => {
  const source = CLAUDE.replace("else if (r.subtype.startsWith('ui_'))", `else if (r.subtype === 'ui_attach') ok(m, { surfaces: ['vscode'] });
    else if (r.subtype === 'ui_render') ok(m, { tree: { type: 'Box' }, drawn_by: ['ponytail'] });
    else if (r.subtype === 'ui_press') {
      ok(m, { handled: true });
      out({ type: 'system', subtype: 'ui_invalidate', instances: [{ component: 'Pane' }] });
      out({ type: 'system', subtype: 'ui_invalidate', instances: [{ component: 'AbovePrompt' }] });
      out({ type: 'system', subtype: 'ui_toast', plugin: 'ponytail', text: 'aviso' });
      out({ type: 'user', isReplay: true, message: { content: [{ type: 'text', text: 'eco da pessoa' }] } });
      out({ type: 'user', isReplay: true, origin: { kind: 'plugin', name: 'ponytail' }, message: { content: '<command-message>p:review</command-message>\\n<command-name>/p:review</command-name>' } });
      out({ type: 'control_request', request_id: 'c1', request: { subtype: 'ui_copy', text: 'copiado' } });
    }
    else if (r.subtype.startsWith('ui_'))`);
  const f = fake(t, source, agents.ClaudeAgent);
  const start = await f.agent.start();
  assert.deepEqual((await f.until('band')).band, { plugins: ['ponytail'], tree: { type: 'Box' } });
  f.events.length = 0;
  await f.agent.press('ponytail', 7, { ...start.choice, mode: 'plan' });
  await f.until('band');
  assert.deepEqual(f.events.filter((event) => event.type !== 'band'), [{ type: 'notice', text: 'aviso' }, { type: 'user', text: '/p:review' }, { type: 'copy', text: 'copiado' }]);
  const requests = f.sent().filter((line) => line.type === 'control_request').map((line) => line.request);
  const pressed = requests.findIndex((request) => request.subtype === 'ui_press');
  assert.deepEqual([requests[pressed - 1], requests[pressed].plugin, requests[pressed].handle], [{ subtype: 'set_permission_mode', mode: 'plan' }, 'ponytail', 7], 'o modo vai antes do clique');
  assert.equal(requests.filter((request) => request.subtype === 'ui_render').length, 2, 'a mudança em outra área não redesenha a barra');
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
  assert.deepEqual(f.events.map((event) => event.type), ['delta', 'tool', 'ask', 'toolDone', 'refused', 'done'], 'o pedido que a view não conhece é recusado, mas não em silêncio');
  assert.equal(f.agent.sessionId, 'T');
  const turn = f.sent().find((line) => line.method === 'turn/start').params;
  assert.deepEqual(turn.input, [{ type: 'localImage', path: '/x/a.png' }, { type: 'text', text: 'oi\n\n/x/b.txt', text_elements: [] }]);
  assert.deepEqual([turn.model, turn.effort, turn.approvalPolicy], ['gpt', 'low', 'untrusted']);
  assert.deepEqual(f.sent().find((line) => line.id === 0).result, { decision: 'decline' });
});

test('Codex: a barra do ponytail traz nível, tokens e tempo, e os botões viram skills', { skip }, async (t) => {
  const source = CODEX.replace("[{ name: 'pdf'", "[{ name: 'ponytail:ponytail', enabled: true }, { name: 'pdf'")
    .replace("note('item/agentMessage/delta', { threadId: 'outra'", "note('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: 11767 } } }); note('hook/completed', { run: { entries: [{ kind: 'context', text: 'PONYTAIL MODE ACTIVE — level: full\\\\n\\\\n# Ponytail' }] } });\n    $&")
    .replace("turn: { status: 'failed'", "turn: { durationMs: 65000, status: 'failed'");
  const f = fake(t, source, agents.CodexAgent), start = await f.agent.start();
  const words = (node) => typeof node === 'string' ? node : (node.children?.length ? node.children.map(words) : [node.props?.label ?? '']).filter(Boolean).join(' ');
  const shown = () => words(f.events.filter((event) => event.type === 'band').at(-1).band.tree);
  await f.until('band');
  assert.match(shown(), /^●  level 0 tokens 0s Review Audit (Board )?Details$/, 'antes do primeiro turno o nível é desconhecido');
  await f.agent.send({ text: 'oi', files: [] }, start.choice);
  await f.until('ask');
  f.agent.answer('0', 'deny');
  await f.until('done');
  assert.match(shown(), /^●  full 11\.8K tokens 1m 5s /);
  const press = (label) => { let found; const walk = (node) => { if (node.press && words(node) === label) { found = node.press; } (node.children ?? []).forEach((child) => typeof child === 'object' && walk(child)); }; walk(f.events.filter((event) => event.type === 'band').at(-1).band.tree); return f.agent.press(found.plugin, found.handle); };
  assert.equal(await press('Review'), '$ponytail:ponytail-review');
  assert.equal(await press('Details'), undefined);
  assert.match(shown(), /^off lite full ultra Review Audit (Board )?Compact tokens 11\.8K 1 turn agent time 1m 5s ⌀ 1m 5s \/ turn$/);
  assert.equal(await press('ultra'), '$ponytail:ponytail ultra');
  for (const [text, alone] of [['$ponytail:ponytail ultra', true], ['$ponytail lite', true], ['$ponytail:ponytail-review', false], ['use $ponytail', false]]) { assert.equal(agents.PONYTAIL_COMMAND.test(text), alone, text); }
});

test('Codex: ao retomar, os tokens que chegam junto da resposta entram na barra', { skip }, async (t) => {
  const source = CODEX.replace("[{ name: 'pdf'", "[{ name: 'ponytail:ponytail', enabled: true }, { name: 'pdf'").replace("if (m.method === 'turn/start') {", `if (m.method === 'thread/read') out({ id: m.id, result: {} });
  // Numa escrita só, como o Codex às vezes faz.
  if (m.method === 'thread/resume') process.stdout.write([{ id: m.id, result: { thread: { id: 'T' }, model: 'gpt' } }, { method: 'thread/tokenUsage/updated', params: { threadId: 'T', tokenUsage: { total: { totalTokens: 91015 } } } }].map((line) => JSON.stringify(line) + '\\n').join(''));
  $&`);
  const f = fake(t, source, agents.CodexAgent, { resume: 'T' });
  await f.agent.start();
  assert.match(JSON.stringify((await f.until('band')).band.tree), /91K tokens/);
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
function controller({ saved = {}, folder = '/p', bin = '/bin/x', failStart = false, editorCommands = [], tabs, folders } = {}) {
  const contexts = [], created = [], posted = [], state = { saved, tabs, warnings: [], failStart, folders: folders ?? (folder ? [{ uri: { scheme: 'file', fsPath: folder } }] : []), sessions: [], codexSessions: [], pick: () => undefined, confirm: undefined };
  class Fake {
    constructor(options) { this.options = options; this.calls = []; created.push(this); }
    async start() { if (state.gone && this.options.resume) { throw new Error(state.gone); } if (state.failStart) { throw new Error('sem login'); } if (this.options.resume) { state.history?.forEach((event) => this.options.emit(event)); } return { models: MODELS, commands: [], choice: { model: 'big', effort: 'low', mode: 'manual' } }; }
    async send(message, choice) { this.calls.push(['send', message.text, choice, message.context]); this.sessionId ??= this.options.resume ?? 's' + created.indexOf(this); }
    answer(...args) { this.calls.push(['answer', ...args]); }
    interrupt() { this.calls.push(['interrupt']); }
    dispose() { this.disposed = true; }
  }
  const disposable = () => ({ dispose() {} });
  const vscode = {
    env: { openExternal: async (target) => { state.opened = target; return true; } },
    Position: class { constructor(line) { this.line = line; } }, Range: class { constructor(start) { this.start = start; } },
    Uri: { joinPath: (...parts) => parts.join('/'), file: (fsPath) => ({ scheme: 'file', fsPath }) },
    RelativePattern: class { constructor(uri) { this.uri = uri; } },
    languages: { getDiagnostics: () => state.diagnostics ?? [] }, DiagnosticSeverity: { Warning: 1 },
    window: { get activeTextEditor() { return state.editor; }, showInputBox: async () => state.title, registerWebviewViewProvider: disposable, visibleTextEditors: [], onDidChangeActiveTextEditor: disposable, showOpenDialog: async () => [{ scheme: 'file', fsPath: '/p/a.txt' }], showWarningMessage: async (text) => { state.warnings.push(text); return state.confirm; }, showQuickPick: async (options) => state.pick(await options) },
    workspace: { findFiles: async () => [{ fsPath: '/p/a.js' }], getWorkspaceFolder: (uri) => state.folders.find((folder) => uri.fsPath.startsWith(folder.uri.fsPath + '/')), get workspaceFolders() { return state.folders; }, onDidChangeWorkspaceFolders: (fn) => { state.changed = fn; return disposable(); } },
    extensions: { getExtension: () => undefined, onDidChange: disposable }, commands: { getCommands: async () => editorCommands, executeCommand: async (...args) => { contexts.push(args); } },
  };
  const stubs = { vscode, './chat-agents': { ...agents, ClaudeAgent: Fake, CodexAgent: Fake, findCodex: async () => bin }, './plugins': { findClaude: async () => bin },
    './sessions': { listSessionsAsync: async () => ({ sessions: state.sessions }) },
    './codex-sessions': { CODEX_SESSION_PREFIX: 'codex:', localCodexHome: () => '/codex', listCodexSessionsAsync: async () => ({ sessions: state.codexSessions }) } };
  const logins = { signedOut: [], asked: [], onDidChange: (fn) => { logins.fire = fn; return disposable(); }, refresh: async () => {}, signIn: async (id) => { logins.asked.push(id); } };
  const module = { exports: {} }, filename = path.join(OUT, 'chat.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, Error, require: (id) => stubs[id] ?? require(id.startsWith('.') ? path.join(OUT, id) : id) }, { filename });
  const chat = new module.exports.ChatController({ extensionUri: '/ext', globalState: { get: () => state.saved, update: async (_key, value) => { state.saved = value; } },
    workspaceState: { get: () => state.tabs, update: async (_key, value) => { state.tabs = JSON.parse(JSON.stringify(value)); } } }, () => 'claude', logins);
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

test('a barra do plugin aparece na aba, o botão ocupa o chat e ela some na troca de agente', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  const agent = f.created[0], band = { plugins: ['ponytail'], tree: { type: 'Box' } };
  agent.press = async (...args) => { agent.calls.push(['press', ...args]); };
  agent.options.emit({ type: 'band', band });
  assert.deepEqual(f.last().band, band);
  await f.receive({ command: 'press', id: 'ponytail', key: '7' });
  assert.deepEqual(JSON.parse(JSON.stringify(agent.calls)), [['press', 'ponytail', 7, { model: 'big', effort: 'low', mode: 'manual' }]]);
  agent.options.emit({ type: 'user', text: '/ponytail:ponytail-review' });
  assert.equal(f.last().busy, true);
  await f.receive({ command: 'press', id: 'ponytail', key: '7' });
  await f.receive({ command: 'send', text: 'depois' });
  assert.equal(agent.calls.length, 1, 'ocupado: o clique não vale e a mensagem espera na fila');
  agent.options.emit({ type: 'message', id: 'r', text: 'ok' });
  assert.equal(f.items().at(-1).model, 'Big');
  agent.options.emit({ type: 'done' });
  await new Promise(setImmediate);
  assert.equal(agent.calls[1][1], 'depois');
  agent.options.emit({ type: 'done' });
  await f.receive({ command: 'provider', key: 'codex' });
  assert.equal(f.last().band, undefined);
});

test('no Codex o botão da barra vira mensagem; a troca de nível vai sozinha, sem gastar os anexos', async () => {
  const f = controller({ saved: { provider: 'codex' } });
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'attach' });
  f.created[0].press = async (_plugin, handle) => ['$ponytail:ponytail full', undefined][handle];
  await f.receive({ command: 'press', id: 'ponytail', key: '1' });
  assert.equal(f.created[0].calls.length, 0, 'Details não começa um turno');
  await f.receive({ command: 'press', id: 'ponytail', key: '0' });
  assert.deepEqual(JSON.parse(JSON.stringify(f.created[0].calls.map((call) => call.slice(0, 2)))), [['send', '$ponytail:ponytail full']]);
  assert.equal(f.items()[0].text, '$ponytail:ponytail full');
  assert.deepEqual([f.last().busy, f.last().files], [true, ['a.txt']]);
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
  assert.ok(context.length < 61_000 && context.endsWith('Claude Code: fim'), 'limita a conversa longa');
  assert.match(context, /User: x+\s+\[… middle of conversation omitted …\]/);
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

test('recarregar a janela reabre as abas com conversa; cada uma só abre o agente ao ser vista', async () => {
  const f = controller(), done = (index) => f.created[index].options.emit({ type: 'done' });
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'mode', key: 'plan' });
  await f.receive({ command: 'send', text: 'primeira' });
  done(0);
  await f.receive({ command: 'provider', key: 'codex' });
  assert.equal(f.state.tabs.tabs[0].provider, 'claude', 'o Codex assumiu, mas ainda não ouviu nada');
  await f.receive({ command: 'send', text: 'continue' });
  done(1);
  await f.receive({ command: 'new' });
  await f.receive({ command: 'new' });
  await f.receive({ command: 'mode', key: 'auto' });
  await f.receive({ command: 'send', text: 'terceira' });
  await f.receive({ command: 'provider', key: 'claude', tab: '1' });
  f.chat.dispose();
  assert.deepEqual([f.state.tabs.active, f.state.tabs.tabs.map((tab) => [tab.id, tab.provider, tab.name])], ['3', [['1', 'codex', 'primeira'], ['3', 'codex', 'terceira']]], 'a aba vazia fica de fora');

  const g = controller({ tabs: f.state.tabs, saved: f.state.saved });
  g.state.history = [{ type: 'user', text: 'anterior' }];
  await g.receive({ command: 'ready' });
  assert.deepEqual([g.last().tab, g.last().tabs.map((tab) => tab.title), g.created.map((agent) => agent.options.resume)], ['3', ['primeira', 'terceira'], ['s3']]);
  await g.receive({ command: 'selectTab', key: '1' });
  assert.deepEqual([g.created[1].options.resume, g.items().map((item) => item.text)], ['s1', ['anterior']]);
  await g.receive({ command: 'provider', key: 'claude' });
  assert.deepEqual([g.created[2].options.resume, g.last().choice.mode], ['s0', 'plan'], 'o outro agente retoma a sessão e o modo dele');
  await g.receive({ command: 'new' });
  assert.equal(g.last().tab, '4', 'uma aba nova não herda o rascunho de outra');

  const other = controller({ tabs: f.state.tabs, folder: '/outra' });
  await other.receive({ command: 'ready' });
  assert.deepEqual(other.last().tabs.map((tab) => tab.title), [''], 'a sessão é da pasta em que nasceu');
});

test('um arquivo citado abre na linha, só dentro da pasta do projeto', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-chat-'))), folder = path.join(dir, 'p');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(folder, 'src'), { recursive: true });
  for (const file of ['p/src/a b.ts', 'p/src/a.ts', 'fora.ts']) { fs.writeFileSync(path.join(dir, file), ''); }
  const open = async (f, key) => { f.contexts.length = 0; f.state.warnings.length = 0; await f.receive({ command: 'openLink', key }); const call = f.contexts.find(([name]) => name === 'vscode.open'); return call && [path.relative(dir, call[1].fsPath).replaceAll('\\', '/'), call[2]?.selection.start.line]; };
  const f = controller({ folder });
  assert.deepEqual(await open(f, 'src/a.ts'), ['p/src/a.ts', undefined]);
  for (const link of ['src/a.ts#L42', 'src/a.ts#L42-L51', 'src/a.ts#L42C3', 'src/a.ts:42', 'src/a.ts:42:7', 'src/a.ts:42-51', path.join(folder, 'src/a.ts') + ':42']) { assert.deepEqual(await open(f, link), ['p/src/a.ts', 41], link); }
  assert.deepEqual(await open(f, 'src/a%20b.ts#L1'), ['p/src/a b.ts', 0]);
  for (const link of ['../fora.ts', path.join(dir, 'fora.ts'), 'src', 'nada.ts:3', '%E0%A4%A']) { assert.equal(await open(f, link), undefined, link); assert.equal(f.state.warnings.length, 1, link); }
  if (skip) { return; }
  fs.symlinkSync(path.join(dir, 'fora.ts'), path.join(folder, 'atalho.ts'));
  assert.equal(await open(f, 'atalho.ts'), undefined, 'um link simbólico não leva para fora');
  fs.symlinkSync(folder, path.join(dir, 'alias'));
  assert.deepEqual(await open(controller({ folder: path.join(dir, 'alias') }), path.join(folder, 'src/a.ts')), ['alias/src/a.ts', undefined], 'o agente vê o caminho real; o editor, o da janela');
});

test('retomar mostra só o que foi dito na conversa, sem o contexto que os agentes juntam', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-chat-')), previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  t.after(() => { if (previous === undefined) { delete process.env.CLAUDE_CONFIG_DIR; } else { process.env.CLAUDE_CONFIG_DIR = previous; } fs.rmSync(dir, { recursive: true, force: true }); });
  const { sessionsDir } = require(path.join(OUT, 'sessions.js'));
  const user = (content, extra) => ({ type: 'user', message: { content }, ...extra }), text = (value) => ({ type: 'text', text: value });
  fs.mkdirSync(sessionsDir(dir), { recursive: true });
  fs.writeFileSync(path.join(sessionsDir(dir), 's.jsonl'), [
    user('<command-name>/clear</command-name>'), user([text('[Request interrupted by user]')]), user([text('<ide_opened_file>x</ide_opened_file>'), text('oi <b>você</b>')]), user('interno', { isMeta: true }), user('subagente', { isSidechain: true }),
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
  await agents.ClaudeAgent.prototype.send.call({ apply: async () => {}, write: (line) => sent.push(line) }, { text: 'oi', files: [], context: 'do Codex' }, { mode: 'manual' });
  await agents.CodexAgent.prototype.send.call({ thread: 'T', noteLevel() {}, call: async (_method, params) => { sent.push(params); return {}; } }, { text: 'oi', files: [], context: 'do Claude' }, { mode: 'manual' });
  assert.match(sent[0].message.content[0].text, /do Codex/);
  assert.match(sent[1].input[0].text, /do Claude/);
  fs.writeFileSync(path.join(sessionsDir(dir), 'h.jsonl'), JSON.stringify(sent[0]));
  assert.deepEqual(await replay(agents.ClaudeAgent, {}, 'h'), [['user', 'oi']]);
  assert.deepEqual(await replay(agents.CodexAgent, { usage: {}, thread: 'T', call: async () => ({ thread: { turns: [{ items: [{ type: 'userMessage', id: 'u', content: sent[1].input }] }] } }) }), [['user', 'oi']]);
  const turns = [{ items: [{ type: 'userMessage', id: 'u', content: [text('# Context from my IDE setup:\n\n## My request for Codex:\noi')] }, { type: 'agentMessage', id: 'a', text: 'olá' },
    { type: 'commandExecution', id: 'c', command: 'ls', aggregatedOutput: 'a.txt', status: 'completed' }, { type: 'webSearch', id: 'w', query: 'q' }] }];
  assert.deepEqual(await replay(agents.CodexAgent, { usage: {}, thread: 'T', edits: new Map(), call: async () => ({ thread: { turns } }) }),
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
  assert.deepEqual(agent.calls.slice(1).map((call) => call.slice(0, 3).join()), ['answer,1,deny']);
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
  assert.equal(validateMessage({ command: 'openLink' }, 'chat'), undefined);
});

test('parar durante a partida guarda o pedido e não envia quando a CLI fica pronta', async () => {
  const f = controller();
  const starting = f.receive({ command: 'send', text: 'antes da partida', id: '1' });
  assert.ok(f.posted.some((event) => event.type === 'accepted' && event.id === '1'));
  await f.receive({ command: 'stop' });
  await starting;
  assert.deepEqual(f.created[0].calls, []);
  assert.equal(f.last().busy, false);
  assert.equal(f.last().queue[0].paused, true);
  await f.receive({ command: 'queueToggle', id: f.last().queue[0].id });
  assert.equal(f.created[0].calls[0][1], 'antes da partida');
});

test('recupera a fila e o turno interrompido em pausa, sem guardar caminhos ou reenviar anexos', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'primeiro' });
  await f.receive({ command: 'paste', key: 'exemplo.txt', data: new Uint8Array([42]) });
  const [file] = f.chat.active.files;
  const long = 'texto'.repeat(300);
  await f.receive({ command: 'send', text: long });
  await f.receive({ command: 'send', text: 'fim' });
  assert.equal(JSON.stringify(f.state.tabs).includes(path.dirname(file)), false);
  f.chat.dispose();
  const g = controller({ tabs: f.state.tabs });
  await g.receive({ command: 'ready' });
  const [first, second, third] = g.last().queue;
  assert.ok(first.paused && first.interrupted && second.paused && third.paused);
  assert.equal(second.reattach, true);
  await g.receive({ command: 'queueToggle', id: second.id });
  assert.equal(g.created[0].calls.length, 0);
  await g.receive({ command: 'queueEdit', id: second.id });
  assert.equal(g.posted.at(-1).text, long);
  await g.receive({ command: 'queueTake', id: second.id });
  assert.match(g.state.warnings.at(-1), /exemplo.txt/);
  assert.deepEqual(g.last().queue.map((item) => item.text), ['primeiro', 'fim']);
  await g.receive({ command: 'queueToggle', id: third.id });
  assert.equal(g.created[0].calls[0][1], 'fim');
  g.created[0].options.emit({ type: 'done' });
  assert.deepEqual(g.state.tabs.tabs[0].pending.map((item) => item.text), ['primeiro']);
});

test('um pedido sem sessão sobrevive à falha de início e uma falha de envio permite tentar de novo', async () => {
  const f = controller({ failStart: true });
  await f.receive({ command: 'send', text: 'oi' });
  const g = controller({ tabs: f.state.tabs });
  await g.receive({ command: 'ready' });
  const agent = g.created[0], send = agent.send;
  agent.send = async () => { throw new Error('falhou'); };
  await g.receive({ command: 'queueToggle', id: g.last().queue[0].id });
  assert.ok(g.last().queue[0].paused);
  assert.equal(g.items().at(-1).text, 'falhou');
  agent.send = send;
  await g.receive({ command: 'queueToggle', id: g.last().queue[0].id });
  assert.equal(agent.calls[0][1], 'oi');
});

test('descarta temporários removidos e mantém o anexo da mensagem em edição', async (t) => {
  const f = controller();
  t.after(() => f.chat.dispose());
  const paste = async () => {
    await f.receive({ command: 'paste', key: 'a.txt', data: new Uint8Array([1]) });
    return f.chat.active.files[0];
  };
  const detached = await paste();
  await f.receive({ command: 'detach', key: '0' });
  assert.ok(!fs.existsSync(detached));
  await f.receive({ command: 'send', text: 'oi' });
  const canceled = await paste();
  await f.receive({ command: 'send', text: 'cancelar' });
  const edited = await paste();
  await f.receive({ command: 'send', text: 'editar' });
  const [a, b] = f.last().queue;
  await f.receive({ command: 'queueCancel', id: a.id });
  assert.ok(!fs.existsSync(canceled));
  await f.receive({ command: 'queueEdit', id: b.id });
  await f.receive({ command: 'queueTake', id: b.id });
  assert.ok(fs.existsSync(edited));
  assert.equal(f.chat.active.files[0], edited);
});

test('cada conversa conserva sua pasta, inclusive ao restaurar e reordenar o workspace', async () => {
  const folders = ['/p', '/segundo'].map((fsPath) => ({ uri: { scheme: 'file', fsPath } }));
  const f = controller({ folders });
  f.state.pick = (options) => options[1];
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'A' });
  await f.receive({ command: 'folder' });
  f.chat.openFile = '/p/secreto.ts';
  await f.receive({ command: 'send', text: 'B' });
  assert.equal(f.last().openFile, undefined);
  assert.deepEqual(f.created.map((agent) => agent.options.cwd), ['/p', '/segundo']);
  const g = controller({ tabs: f.state.tabs, folders: [...folders].reverse() });
  await g.receive({ command: 'ready' });
  await g.receive({ command: 'selectTab', key: '1' });
  assert.deepEqual(g.created.map((agent) => [agent.options.cwd, agent.options.resume]), [['/segundo', 's1'], ['/p', 's0']]);
  g.state.folders = folders.slice(1);
  g.state.changed();
  assert.ok(g.created[1].disposed);
  assert.equal(g.last().hasFolder, false);
  await g.receive({ command: 'new' });
  assert.equal(g.created.at(-1).options.cwd, '/segundo');
});

test('contexto com @ oferece a seleção e os erros da pasta da aba, sem enviar automaticamente', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  const uri = { scheme: 'file', fsPath: '/p/a.js' }, range = { start: { line: 2 }, isEmpty: false };
  f.state.editor = { document: { uri, getText: () => 'linha' }, selection: range };
  f.chat.openFile = uri.fsPath;
  f.state.diagnostics = [[uri, [{ range, message: 'erro', severity: 0 }]], [{ ...uri, fsPath: '/outro/x' }, [{ range, message: 'fora', severity: 0 }]]];
  for (const [label, expected] of [['@selection', 'a.js:3\nlinha'], ['@problems', 'a.js:3 erro'], ['a.js', null]]) {
    f.state.pick = (options) => options.find((item) => item.label === label);
    await f.receive({ command: 'mention' });
    if (expected) { assert.equal(f.posted.at(-1).text, expected); }
  }
  assert.deepEqual(f.last().files, ['a.js']);
  assert.deepEqual(f.created[0].calls, []);
  f.state.title = 'Minha conversa';
  await f.receive({ command: 'rename' });
  assert.equal(f.state.tabs.tabs[0].name, f.state.title);
});

/** Um agente que faz `requests` ao receber a mensagem e só termina o turno quando todos tiverem resposta. */
function asking(requests, claude) {
  return HEADER + `
const requests = ${JSON.stringify(requests)};
let left = requests.length;
function receive(m) {
  if (${claude} ? m.type === 'control_request' : m.method) out(${claude} ? { type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } } : { id: m.id, result: { thread: { id: 'T' }, turn: { id: 'U' } } });
  if (${claude} ? m.type === 'user' : m.method === 'turn/start') requests.forEach((request, id) => out(${claude} ? { type: 'control_request', request_id: String(id), request } : { id, ...request }));
  if ((${claude} ? m.type === 'control_response' : !m.method) && !--left) {
    if (${claude}) for (const line of [{ type: 'conversation_reset' }, { type: 'system', subtype: 'init', session_id: 's-2' }, { type: 'result', result: '' }]) out(line);
    else out({ method: 'turn/completed', params: { threadId: 'T', turn: {} } });
  }
}`;
}

test('Claude: perguntas, formulários e endereços voltam no formato que ele espera, e o /clear troca a sessão', { skip }, async (t) => {
  const form = { type: 'object', required: ['nome'], properties: { idade: { type: 'integer', default: 3 }, nome: { type: 'string', title: 'Nome', description: 'Como chamar' }, avisar: { type: 'boolean' },
    cor: { type: 'string', oneOf: [{ const: 'v', title: 'Verde' }] }, tags: { type: 'array', items: { type: 'string', enum: ['x', 'z'] } }, vazio: { type: 'string' } } };
  const f = fake(t, asking([
    { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Qual cor?', options: [{ label: 'Azul', description: 'fria' }] }, { question: 'Quais?', options: [{ label: 'Um' }, { label: 'Dois' }], multiSelect: true }] } },
    { subtype: 'elicitation', mcp_server_name: 'loja', message: 'Dados', requested_schema: form, property_order: ['nome', 'idade'] },
    { subtype: 'elicitation', mcp_server_name: 'loja', message: 'Entre', mode: 'url', url: 'https://exemplo.com/a?volta=b%26c' },
    { subtype: 'elicitation', mcp_server_name: 'loja', message: 'Entre', mode: 'url', url: 'file:///etc/passwd' },
    { subtype: 'novidade' }], true), agents.ClaudeAgent);
  await f.agent.start();
  await f.agent.send({ text: 'oi', files: [] }, { mode: 'manual' });
  await f.until('refused');
  const [question, data, link] = f.events.filter((event) => event.type === 'ask');
  assert.deepEqual(question.fields.map((field) => [field.title, field.options.map((option) => option.label), field.multiple, field.other]), [['Qual cor?', ['Azul'], false, true], ['Quais?', ['Um', 'Dois'], true, true]]);
  assert.deepEqual(data.fields.map((field) => [field.id, field.required, field.number, field.value, field.options.map((option) => option.label)]), [['nome', true, false, [], []], ['idade', false, true, ['3'], []],
    ['avisar', false, false, [], ['Sim', 'Não']], ['cor', false, false, [], ['Verde']], ['tags', false, false, [], ['x', 'z']], ['vazio', false, false, [], []]]);
  assert.deepEqual([link.link, link.detail], [true, 'https://exemplo.com/a?volta=b%26c']);
  f.agent.answer('0', 'allow', { 0: ['roxo'], 1: ['Um', 'Dois'] });
  f.agent.answer('1', 'allow', { nome: ['Ana'], idade: ['4'], avisar: ['false'], cor: ['v'], tags: ['x', 'z'], vazio: [] });
  f.agent.answer('2', 'deny');
  await f.until('done');
  const replies = f.sent().filter((line) => line.type === 'control_response').map((line) => line.response);
  const reply = (id) => replies.find((item) => item.request_id === id);
  assert.deepEqual(reply('0').response.updatedInput.answers, { 'Qual cor?': 'roxo', 'Quais?': 'Um, Dois' });
  assert.deepEqual(reply('1').response, { action: 'accept', content: { nome: 'Ana', idade: 4, avisar: false, cor: 'v', tags: ['x', 'z'] } });
  assert.deepEqual(reply('2').response, { action: 'decline' });
  assert.deepEqual(['3', '4'].map((id) => reply(id).subtype), ['error', 'error'], 'só abre páginas da web');
  assert.deepEqual(f.events.filter((event) => event.type === 'refused').map((event) => event.request), ['elicitation', 'novidade']);
  assert.ok(f.events.some((event) => event.type === 'reset'));
  assert.equal(f.agent.sessionId, 's-2');
});

test('Codex: ferramenta de servidor MCP, pergunta e acesso extra esperam a pessoa', { skip }, async (t) => {
  const tool = { method: 'mcpServer/elicitation/request', params: { serverName: 'loja', mode: 'form', message: 'Allow?', requestedSchema: { type: 'object', properties: {} }, _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'apagar', tool_params: { alvo: 'x' }, persist: ['session', 'always'] } } };
  const f = fake(t, asking([tool, tool,
    { method: 'item/tool/requestUserInput', params: { questions: [{ id: 'senha', question: 'Senha?', isSecret: true, options: null }] } },
    { method: 'item/permissions/requestApproval', params: { reason: 'instalar', permissions: { network: { enabled: true }, fileSystem: null } } },
    { ...tool, params: { ...tool.params, _meta: { codex_approval_kind: 'outra' } } }]), agents.CodexAgent);
  await f.agent.start();
  await f.agent.send({ text: 'oi', files: [] }, { mode: 'manual' });
  await f.until('refused');
  const asks = f.events.filter((event) => event.type === 'ask');
  assert.deepEqual(asks.map((ask) => [ask.name, ask.canRemember, ask.fields?.length]), [['loja.apagar', true, undefined], ['loja.apagar', true, undefined], ['Codex', false, 1], ['acesso extra', true, undefined]]);
  assert.match(asks[0].detail, /"alvo": "x"/);
  assert.equal(asks[2].fields[0].secret, true);
  f.agent.answer('0', 'always');
  f.agent.answer('1', 'deny');
  f.agent.answer('2', 'allow', { senha: ['123'] });
  f.agent.answer('3', 'always');
  await f.until('done');
  const result = (id) => f.sent().find((line) => line.id === id && !line.method).result;
  assert.deepEqual(result(0), { content: {}, _meta: { persist: 'session' }, action: 'accept' });
  assert.deepEqual(result(1), { content: null, _meta: null, action: 'decline' });
  assert.deepEqual(result(2), { answers: { senha: { answers: ['123'] } } });
  assert.deepEqual(result(3), { permissions: { network: { enabled: true } }, scope: 'session' });
});

test('a resposta do formulário chega ao agente sem deixar a senha na tela; o endereço abre como veio', async () => {
  const f = controller(), plain = (value) => JSON.parse(JSON.stringify(value));
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'oi' });
  const [agent] = f.created, { emit } = agent.options, link = 'https://exemplo.com/a?volta=b%26c';
  emit({ type: 'ask', id: '1', name: 'loja', detail: '', reason: '', canRemember: false, fields: [{ id: 'cor', title: 'Cor', options: [] }, { id: 'senha', title: 'Senha', options: [], secret: true }] });
  emit({ type: 'ask', id: '2', name: 'loja', detail: link, reason: '', canRemember: false, link: true });
  emit({ type: 'refused', request: 'novidade' });
  await f.receive({ command: 'answer', id: '1', key: 'allow', text: JSON.stringify({ cor: ['azul', 3], senha: ['123'], outro: ['x'] }) });
  assert.deepEqual(plain(agent.calls.at(-1)), ['answer', '1', 'allow', { cor: ['azul'], senha: ['123'] }]);
  assert.deepEqual(plain(f.items()[1].answers), { cor: ['azul'], senha: ['••••••'] });
  assert.equal(JSON.stringify([f.posted, f.state.tabs]).includes('123'), false);
  await f.receive({ command: 'answer', id: '2', key: 'allow' });
  assert.equal(f.state.opened, link);
  assert.match(f.items().at(-1).text, /novidade/);
  emit({ type: 'done' });
  await f.receive({ command: 'provider', key: 'codex' });
  await f.receive({ command: 'send', text: 'e agora?' });
  assert.match(f.created[1].calls[0][3], /Cor User answered: azul/, 'quem assume a aba sabe o que foi respondido');
});

test('o /clear esvazia a aba e as sessões dos dois agentes, mas não a fila', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'oi' });
  f.created[0].options.emit({ type: 'done' });
  await f.receive({ command: 'send', text: '/clear' });
  await f.receive({ command: 'send', text: 'depois' });
  f.created[0].sessionId = undefined;
  f.created[0].options.emit({ type: 'reset' });
  assert.deepEqual([f.items().length, f.last().tabs[0].title, f.last().queue.length], [0, '', 1]);
  f.created[0].sessionId = 'nova';
  f.created[0].options.emit({ type: 'done' });
  await new Promise(setImmediate);
  assert.deepEqual([f.items()[0].text, f.state.tabs.tabs[0].sessions.claude], ['depois', 'nova']);
});

test('uma aba cuja conversa foi apagada avisa, segue como nova e entrega o que estava na fila', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'antiga' });
  const g = controller({ tabs: f.state.tabs });
  g.state.gone = 'No conversation found with session ID: s0';
  await g.receive({ command: 'ready' });
  assert.deepEqual(g.created.map((agent) => agent.options.resume), ['s0', undefined]);
  assert.match(g.items()[0].text, /"antiga" não está mais/);
  await g.receive({ command: 'queueToggle', id: g.last().queue[0].id });
  assert.equal(g.created[1].calls[0][1], 'antiga');
  assert.equal(g.state.tabs.tabs[0].sessions.claude, 's1');
  for (const [text, gone] of [['no rollout found for thread id 0', true], ['not logged in', false], ['spawn ENOENT', false]]) { assert.equal(agents.saysGone(text), gone, text); }
});
