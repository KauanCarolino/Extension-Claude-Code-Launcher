// View Chat: os protocolos do Claude Code e do Codex contra processos de mentira, e o controlador da view.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const OUT = process.env.LAUNCHER_TEST_OUT || path.resolve(__dirname, '../out');
const agents = require(path.join(OUT, 'chat-agents.js'));
const { ollamaModels, pullOllamaModel, validOllamaModel } = require(path.join(OUT, 'ollama.js'));
const { ChatPonytail } = require(path.join(OUT, 'chat-ponytail.js'));
const { ChatTasks, RestartNeeded, ClaudeTaskReader, CodexTaskReader } = require(path.join(OUT, 'chat-tasks.js'));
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

test('Ollama lista modelos locais no loopback e exclui os modelos de nuvem', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/tags');
    assert.equal(options.redirect, 'error');
    return { ok: true, json: async () => ({ models: [
      { name: 'qwen3:4b' }, { name: 'qwen3:4b' }, { name: 'qwen:cloud' },
      { name: 'alias', remote_host: 'https://ollama.com' }, { name: 'copied', remote_model: 'remote' },
      { name: 'nomic-embed-text:latest', details: { family: 'nomic-bert' } }, { name: 'bge-m3:latest', details: { family: 'bert' } },
    ] }) };
  });
  assert.deepEqual(await ollamaModels(), ['qwen3:4b']);
  fetch.mock.mockImplementation(async () => { throw Error('offline'); });
  assert.equal(await ollamaModels(), undefined);
});

test('Ollama baixa apenas o modelo solicitado e espera confirmação mesmo com linhas divididas', async (t) => {
  let answer, asked = 0;
  const server = http.createServer((request, response) => {
    let body = ''; request.on('data', (chunk) => { body += chunk; }).on('end', () => { asked += 1; assert.equal(request.method, 'POST'); answer(response, JSON.parse(body)); });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const request = http.request;
  t.mock.method(http, 'request', (url, ...rest) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/pull');
    return request(`http://127.0.0.1:${server.address().port}/`, ...rest);
  });
  const abort = new AbortController(), messages = [];
  const pull = (name = 'qwen2.5:1.5b', signal = abort.signal) => pullOllamaModel(name, signal, (message) => messages.push(message));
  answer = (response, body) => {
    assert.deepEqual(body, { model: 'qwen2.5:1.5b', stream: true });
    response.write('{"status":"pulling","total":10,"completed":5}\n{"status":');
    setTimeout(() => response.end('"success"}\n'), 20);
  };
  await pull();
  assert.match(messages[0], /50%/);
  assert.ok(validOllamaModel('hf.co/org/model:Q4_K_M'));
  assert.equal(validOllamaModel('example.com/org/model'), false);
  await assert.rejects(pull('qwen:cloud'));
  assert.equal(asked, 1);
  answer = (response) => response.end('{"status":"success"}');
  await pull();
  answer = (response) => response.end('{"error":"model not found"}\n');
  await assert.rejects(pull(), /model not found/);
  answer = (response) => response.end('{"status":"pulling"}\n');
  await assert.rejects(pull(), /sem confirmação/);
  answer = (response) => response.writeHead(500).end('{"error":"disk full"}');
  await assert.rejects(pull(), /disk full/);
  answer = (response) => response.writeHead(302, { Location: 'https://example.com/' }).end();
  await assert.rejects(pull(), /HTTP 302/);
  answer = (response) => response.write('{"status":"pulling"}\n', () => abort.abort());
  await assert.rejects(pull(), { name: 'AbortError' });
});

test('Local abre e retoma com Ollama e recusa um provedor divergente', { skip }, async (t) => {
  const source = HEADER + `
function receive(m) {
  if (m.method === 'model/list') throw new Error('catalog should come from Ollama');
  if (!m.id) return;
  // Como o Codex: sem provedor no pedido, a conversa retomada volta com o provedor e o modelo dela.
  const result = m.method === 'thread/start' ? { thread: { id: 'T', modelProvider: m.params.modelProvider }, model: m.params.model }
    : m.method === 'thread/resume' ? { thread: { id: 'T', modelProvider: 'ollama' }, model: m.params.modelProvider ? 'gpt' : 'used:4b' }
    : {};
  out({ id: m.id, result });
}`;
  for (const resume of [undefined, 'T']) {
    const f = fake(t, source, agents.CodexAgent, { resume, ollamaModels: ['test:4b', 'used:4b'] });
    const opened = await f.agent.start();
    const request = f.sent().find(line => line.method === (resume ? 'thread/resume' : 'thread/start'));
    assert.equal(request.params.modelProvider, resume ? undefined : 'ollama');
    assert.equal(request.params.threadId, resume);
    assert.equal(opened.choice.model, resume ? 'used:4b' : 'test:4b');
    assert.deepEqual(opened.models.map(model => [model.id, model.auto]), [['test:4b', false], ['used:4b', false]]);
    await assert.rejects(f.agent.send({ text: 'test', files: [] }, { model: 'external', mode: 'manual' }));
    assert.equal(f.sent().some(line => line.method === 'turn/start'), false);
  }
  const mismatch = fake(t, source.replace('modelProvider: m.params.modelProvider }', 'modelProvider: "openai" }'), agents.CodexAgent, { ollamaModels: ['test:4b'] });
  await assert.rejects(mismatch.agent.start(), /provedor diferente|provider other/);
  // Codex com Ollama escolhido no config.toml continua retomando a própria conversa.
  const configured = fake(t, source.replace("if (m.method === 'model/list') throw", "if (m.method === 'never') throw"), agents.CodexAgent, { resume: 'T' });
  await configured.agent.start();
});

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

test('uma linha de vários MB, que chega em muitos pedaços, é remontada inteira e não prende a linha seguinte', { skip }, async (t) => {
  const f = fake(t, CLAUDE.replace("result: 'uso: 10%', uuid: 'u' }); return;", "result: 'é'.repeat(3e6) + 'fim', uuid: 'u' }); out({ type: 'result', subtype: 'success', is_error: false, result: 'depois', uuid: 'v' }); return;"), agents.ClaudeAgent);
  await f.agent.start();
  await f.agent.send({ text: '/context', files: [] }, { model: 'big', effort: 'low', mode: 'plan' });
  await f.until('done');
  assert.equal(f.events[0].text.length, 3e6 + 3);
  assert.match(f.events[0].text, /^é+fim$/);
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
function controller({ saved = {}, folder = '/p', bin = '/bin/x', failStart = false, editorCommands = [], tabs, folders, storage, changes, limits } = {}) {
  const contexts = [], created = [], posted = [], state = { saved, tabs, warnings: [], failStart, folders: folders ?? (folder ? [{ uri: { scheme: 'file', fsPath: folder } }] : []), sessions: [], codexSessions: [], pick: () => undefined, confirm: undefined };
  class Fake {
    constructor(options) { this.options = options; this.sessionId = options.resume; this.calls = []; created.push(this); }
    async start() { if (state.gone && this.options.resume) { throw new Error(state.gone); } if (state.failStart) { throw new Error('sem login'); } if (this.options.resume) { state.history?.forEach((event) => this.options.emit(event)); } return { models: MODELS, commands: [], choice: { model: 'big', effort: 'low', mode: 'manual' } }; }
    async send(message, choice) { this.message = message; this.calls.push(['send', message.text, choice, message.context]); this.sessionId ??= this.options.resume ?? 's' + created.indexOf(this); }
    updateOllamaModels(names) { return names.map((id) => ({ id, name: id, efforts: [], auto: false })); }
    answer(...args) { this.calls.push(['answer', ...args]); }
    interrupt() { this.calls.push(['interrupt']); }
    async contextUsage() { if (state.context instanceof Error) { throw state.context; } return state.context; }
    async stopTask(id) { this.calls.push(['stopTask', id]); if (state.failStop) { throw new Error(state.failStop); } }
    dispose() { this.disposed = true; }
  }
  const disposable = () => ({ dispose() {} });
  const vscode = {
    env: { openExternal: async (target) => { state.opened = target; return true; } },
    Position: class { constructor(line) { this.line = line; } }, Range: class { constructor(start) { this.start = start; } },
    EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} dispose() {} },
    Uri: { from: (parts) => parts, joinPath: (...parts) => parts.join('/'), file: (fsPath) => ({ scheme: 'file', fsPath }) },
    RelativePattern: class { constructor(uri) { this.uri = uri; } },
    languages: { getDiagnostics: () => state.diagnostics ?? [] }, DiagnosticSeverity: { Warning: 1 },
    window: { showTextDocument: async (document) => { state.shown = document; }, get activeTextEditor() { return state.editor; }, showInputBox: async () => state.title, registerWebviewViewProvider: disposable, visibleTextEditors: [], onDidChangeActiveTextEditor: disposable, onDidChangeTextEditorSelection: (fn) => { state.select = fn; return disposable(); }, showOpenDialog: async () => [{ scheme: 'file', fsPath: state.file ?? '/p/a.txt' }], showSaveDialog: async () => state.file && { scheme: 'file', fsPath: state.file }, showInformationMessage: async () => undefined, showWarningMessage: async (text, options, ...actions) => { state.warnings.push(text); state.detail = options?.detail; state.actions = actions; return state.confirm; }, showQuickPick: async (options) => state.pick(await options) },
    workspace: { getConfiguration: () => ({ get: () => state.autoTransfer ?? true }), registerTextDocumentContentProvider: (_scheme, provider) => { state.logs = provider; return disposable(); }, openTextDocument: async (uri) => ({ uri, text: await state.logs.provideTextDocumentContent(uri) }), findFiles: async () => [{ fsPath: '/p/a.js' }], getWorkspaceFolder: (uri) => state.folders.find((folder) => uri.fsPath.startsWith(folder.uri.fsPath + '/')), get workspaceFolders() { return state.folders; }, onDidChangeWorkspaceFolders: (fn) => { state.changed = fn; return disposable(); } },
    extensions: { getExtension: () => undefined, onDidChange: disposable }, commands: { getCommands: async () => editorCommands, executeCommand: async (...args) => { contexts.push(args); } },
  };
  const stubs = { vscode, './chat-agents': { ...agents, ClaudeAgent: Fake, CodexAgent: Fake, findCodex: async () => bin, rewindPoint: async (...args) => { state.asked = args; return state.point; } }, './plugins': { findClaude: async () => bin },
    './ollama': { ollamaModels: async () => state.ollama, ollamaUnavailable: () => 'Ollama indisponível', validOllamaModel,
      pullOllamaModel: async (name) => { state.downloaded = name; state.ollama = [name]; } },
    './sessions': { listSessionsAsync: async () => ({ sessions: state.sessions }) },
    './codex-sessions': { CODEX_SESSION_PREFIX: 'codex:', LOCAL_SESSION_PREFIX: 'local:', localCodexHome: () => '/codex', listCodexSessionsAsync: async () => ({ sessions: state.codexSessions }) } };
  vscode.ProgressLocation = { Notification: 15 };
  vscode.window.withProgress = async (_options, task) => task({ report() {} }, { onCancellationRequested: disposable });
  const logins = { signedOut: [], notInstalled: [], asked: [], onDidChange: (fn) => { logins.fire = fn; return disposable(); }, refresh: async () => {}, signIn: async (id) => { logins.asked.push(id); } };
  const module = { exports: {} }, filename = path.join(OUT, 'chat.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, Error, Date, AbortController, setTimeout, clearTimeout, require: (id) => stubs[id] ?? require(id.startsWith('.') ? path.join(OUT, id) : id) }, { filename });
  const chat = new module.exports.ChatController({ extensionUri: '/ext', storageUri: { fsPath: storage }, globalState: { get: () => state.saved, update: async (_key, value) => { state.saved = value; } },
    workspaceState: { get: () => state.tabs, update: async (_key, value) => { state.tabs = JSON.parse(JSON.stringify(value)); } } }, () => 'claude', logins, changes, limits);
  let receive;
  chat.resolveWebviewView({ onDidDispose: disposable, webview: { cspSource: 'csp', asWebviewUri: String, postMessage: async (message) => { posted.push(JSON.parse(JSON.stringify(message))); }, onDidReceiveMessage: (fn) => { receive = fn; } } });
  return { logins, contexts, chat, created, state, receive: (message) => receive(message), last: () => posted.filter((message) => message.type === 'state').at(-1),
    posted, items: () => JSON.parse(JSON.stringify(chat.active.items)) };
}

test('Local mantém sessão própria e passa o trabalho ao Codex só após a troca manual', async (t) => {
  const f = controller({ saved: { provider: 'codex' } });
  t.after(() => f.chat.dispose());
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'provider', key: 'local' });
  assert.equal(f.last().provider, 'local');
  assert.equal(f.created.length, 1);
  await f.receive({ command: 'pullLocalModel' });
  assert.equal(f.state.downloaded, undefined);
  assert.equal(f.chat.canTransfer('local'), false);
  f.state.ollama = [];
  f.state.title = 'big';
  await f.receive({ command: 'localModels' });
  await f.receive({ command: 'pullLocalModel' });
  await new Promise(setImmediate);
  assert.equal(f.state.downloaded, 'big');
  const local = f.created[1];
  assert.deepEqual(local.options.ollamaModels, ['big']);
  await f.receive({ command: 'mode', key: 'auto' });
  await f.receive({ command: 'send', text: 'Comece a edição' });
  assert.equal(local.calls[0][2].mode, 'manual');
  local.options.emit({ type: 'message', id: 'draft', text: 'Editei o primeiro arquivo.' });
  local.options.emit({ type: 'done', error: "You've hit your weekly limit" });
  assert.equal(f.last().provider, 'local');
  assert.equal(f.state.tabs.tabs[0].sessions.local, local.sessionId);
  assert.equal(f.state.tabs.tabs[0].sessions.codex, undefined);
  // Voltar a uma aba Local atualiza os modelos sem abrir o menu.
  const tab = f.last().tab;
  await f.receive({ command: 'new' });
  f.state.ollama = ['big', 'other'];
  await f.receive({ command: 'selectTab', key: tab });
  await new Promise(setImmediate);
  assert.deepEqual(f.last().models.map((model) => model.id), ['big', 'other']);
  await f.receive({ command: 'provider', key: 'codex' });
  await f.receive({ command: 'send', text: 'Confira e termine' });
  const codex = f.created.at(-1);
  assert.equal(codex.options.ollamaModels, undefined);
  assert.equal(codex.options.resume, undefined);
  assert.match(codex.message.context, /Editei o primeiro arquivo/);
});

test('Local mantém o modelo escolhido quando o Ollama cai e volta, e não repete o erro de partida', async (t) => {
  const f = controller({ saved: { provider: 'local' } });
  t.after(() => f.chat.dispose());
  const refresh = async (models) => { f.state.ollama = models; await f.receive({ command: 'localModels' }); await new Promise(setImmediate); };
  f.state.ollama = ['big', 'small'];
  await f.receive({ command: 'ready' });
  // A troca de agente guarda `big` na aba; a escolha de depois é que vale.
  await f.receive({ command: 'provider', key: 'codex' });
  await f.receive({ command: 'provider', key: 'local' });
  await refresh(['big', 'small']);
  await f.receive({ command: 'model', key: 'small' });
  await refresh(undefined);
  assert.deepEqual(f.last().models, []);
  await refresh(['big', 'small']);
  assert.equal(f.last().choice.model, 'small');
  await refresh(['big']);
  assert.equal(f.last().choice.model, 'big');

  f.state.failStart = true;
  await f.receive({ command: 'provider', key: 'codex' });
  await f.receive({ command: 'provider', key: 'local' });
  for (let i = 0; i < 3; i++) { await refresh(['big']); }
  assert.deepEqual(f.items().map((item) => [item.by, item.text]), [['codex', 'sem login'], ['local', 'sem login']]);
});

test('o botão dos limites foca o chat e abre o popup quando a página fica pronta', async () => {
  const forced = [];
  const f = controller({ limits: { report: [], refresh: async (force) => { forced.push(force); } } });
  await f.chat.showLimits();
  assert.equal(f.contexts.at(-1)[0], 'claude-code-launcher.chatSidebar.focus');
  const sent = () => f.posted.filter((message) => message.type === 'limits');
  assert.equal(sent().length, 0);
  await f.receive({ command: 'ready' });
  assert.deepEqual(sent(), [{ type: 'limits', open: true, providers: [] }, { type: 'limits', providers: [], manual: false }]);
  await f.receive({ command: 'refreshLimits' });
  await f.receive({ command: 'readLimits' });
  await f.receive({ command: 'ready' });
  assert.deepEqual(sent().slice(2), [{ type: 'limits', providers: [], manual: true }, { type: 'limits', providers: [], manual: false }]);
  assert.deepEqual(forced, [false, true, false]);
});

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

test('o Ponytail pertence à aba: compartilha o nível entre agentes, persiste e zera com /clear', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: '/ponytail:ponytail ultra' });
  const shared = f.created[0].options.ponytail;
  shared.press(7); // Details
  Object.assign(shared.usage('claude'), { tokens: 500, turns: 1, ms: 1000, cost: 0.02 });
  f.created[0].options.emit({ type: 'done' });
  await f.receive({ command: 'provider', key: 'codex' });
  assert.equal(f.created[1].options.ponytail, shared);
  shared.initialLevel('full');
  assert.equal(shared.state.level, 'ultra', 'o padrão de outro processo não desfaz a escolha');
  await f.receive({ command: 'send', text: '$ponytail lite' });
  f.created[1].options.emit({ type: 'done' });
  await f.receive({ command: 'provider', key: 'claude' });
  assert.equal(f.created[2].options.ponytail.state.level, 'lite');
  assert.equal(f.created[2].options.ponytail.state.details, true);
  const saved = JSON.parse(JSON.stringify(f.state.tabs));
  const restored = controller({ tabs: saved });
  await restored.receive({ command: 'ready' });
  assert.deepEqual(restored.created[0].options.ponytail.state, JSON.parse(JSON.stringify(shared.state)));
  await f.receive({ command: 'new' });
  assert.notEqual(f.created.at(-1).options.ponytail, shared);
  assert.equal(f.created.at(-1).options.ponytail.state.level, undefined);
  f.created[2].options.emit({ type: 'reset' });
  assert.deepEqual(shared.state, { level: undefined, details: false, usage: {} });
});

test('Review do Ponytail recebe o contexto do outro agente imediatamente', async () => {
  const f = controller({ saved: { provider: 'codex' } });
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'implemente X' });
  f.created[0].options.emit({ type: 'message', id: 'r', text: 'X implementado' });
  f.created[0].options.emit({ type: 'done' });
  await f.receive({ command: 'provider', key: 'claude' });
  f.created[1].press = async () => '/ponytail:ponytail-review';
  await f.receive({ command: 'press', id: 'ponytail', key: '4' });
  assert.match(f.created[1].calls.at(-1)[3], /X implementado/);
});

test('Ponytail soma o uso das duas sessões e preserva o estado ao redesenhar', () => {
  const shared = new ChatPonytail();
  shared.initialLevel('full');
  Object.assign(shared.usage('claude'), { tokens: 500, turns: 1, ms: 2000, cost: 0.02 });
  Object.assign(shared.usage('codex'), { tokens: 1500, turns: 2, ms: 3000 });
  assert.match(JSON.stringify(shared.band()), /2K tokens/);
  assert.match(JSON.stringify(shared.band()), /\$0\.02/);
  assert.match(JSON.stringify(shared.band()), /5s/);
  shared.note('$ponytail off');
  shared.initialLevel('full');
  assert.match(shared.context(), /OFF/);
  shared.note('/ponytail ultra');
  assert.match(shared.context(), /level: ultra/);
  shared.note('/ponytail:ponytail default lite');
  assert.equal(shared.state.level, 'ultra', 'mudar o padrão não muda o nível desta aba');
});

test('os dois adaptadores desenham o mesmo Ponytail e enviam seu nível ao modelo', async () => {
  const shared = new ChatPonytail();
  shared.note('/ponytail ultra');
  const events = [], sent = [];
  const claude = Object.assign(Object.create(agents.ClaudeAgent.prototype), {
    tasks: { read() {} }, ponytail: '/ponytail:', ponytailState: shared, applied: {}, streamed: new Set(),
    emit: (event) => events.push(event), write: (message) => sent.push(message), apply: async () => {},
    call: async () => ({ drawn_by: ['ponytail'], tree: { type: 'Button', props: { key: 'level' }, children: ['●', ' full'], press: { plugin: 'ponytail', handle: 99 } } }),
  });
  const codex = Object.assign(Object.create(agents.CodexAgent.prototype), {
    provider: 'codex',
    tasks: { read() {} }, ponytail: '$ponytail:', ponytailState: shared, thread: 'T', streamed: new Set(),
    emit: (event) => events.push(event), call: async (_method, params) => { sent.push(params); return {}; },
  });
  await claude.drawBand();
  const original = events.at(-1).band;
  codex.drawBand();
  assert.deepEqual(events.at(-1).band, original);
  codex.receive({ method: 'hook/completed', params: { threadId: 'T', run: { entries: [{ kind: 'context', text: 'PONYTAIL MODE ACTIVE — level: full' }] } } });
  assert.equal(shared.state.level, 'ultra');
  assert.equal(await claude.press('ponytail', 7, { mode: 'manual' }), undefined);
  const expanded = events.at(-1).band;
  codex.drawBand();
  assert.deepEqual(events.at(-1).band, expanded);
  assert.equal(await claude.press('ponytail', 4, { mode: 'manual' }), '/ponytail:ponytail-review');
  assert.equal(await codex.press('ponytail', 4), '$ponytail:ponytail-review');
  await claude.send({ text: '/ponytail:ponytail-review', context: 'work by Codex', files: [] }, { mode: 'manual' });
  await codex.send({ text: '$ponytail:ponytail-review', context: 'work by Claude', files: [] }, { mode: 'manual' });
  assert.match(JSON.stringify(sent[0]), /ACTIVE, level: ultra/);
  assert.equal(sent[0].message.content.at(-1).text, 'Use the Skill tool to run ponytail:ponytail-review for the conversation shared above.');
  await claude.send({ text: '/ponytail:ponytail-review src/a b.ts', context: 'work by Codex', files: [] }, { mode: 'manual' });
  assert.equal(sent[2].message.content.at(-1).text, 'Use the Skill tool to run ponytail:ponytail-review with the arguments "src/a b.ts" for the conversation shared above.');
  await claude.send({ text: '/ponytail:ponytail-audit', files: [], openFile: '/p/a.ts' }, { mode: 'manual' });
  assert.deepEqual(sent[3].message.content, [{ type: 'text', text: '/ponytail:ponytail-audit' }], 'without a shared conversation it goes as the command itself');
  assert.match(JSON.stringify(sent[0]), /work by Codex/);
  assert.match(sent[1].input[0].text, /ACTIVE, level: ultra/);
  assert.match(sent[1].input[0].text, /work by Claude/);
  claude.finish({ result: 'ok', duration_api_ms: 2000, total_cost_usd: 0.12, usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 200 } });
  codex.receive({ method: 'thread/tokenUsage/updated', params: { threadId: 'T', tokenUsage: { total: { totalTokens: 500 } } } });
  codex.receive({ method: 'turn/completed', params: { threadId: 'T', turn: { durationMs: 3000, status: 'completed' } } });
  const updated = events.filter((event) => event.type === 'band').at(-1).band;
  claude.emitBand();
  assert.deepEqual(events.at(-1).band, updated);
  assert.match(JSON.stringify(updated), /"810"/);
  codex.call = async () => ({ thread: { turns: [{ durationMs: 3000, items: [{ type: 'userMessage', content: [{ text: '$ponytail lite' }] }] }] } });
  await codex.replay();
  await codex.replay();
  assert.equal(shared.usage('codex').turns, 1, 'retomar não duplica os contadores');
  assert.equal(shared.state.level, 'ultra', 'o histórico antigo não sobrescreve a escolha compartilhada');
});

test('a barra compartilhada preserva os botões dos outros plugins do Claude', async () => {
  const shared = new ChatPonytail(), events = [];
  const other = { type: 'Button', props: { label: 'Other' }, press: { plugin: 'other', handle: 19 } };
  const claude = Object.assign(Object.create(agents.ClaudeAgent.prototype), {
    ponytail: '/ponytail:', ponytailState: shared, emit: (event) => events.push(event),
    nativeBand: { plugins: ['ponytail', 'other'], tree: { type: 'Box', children: [shared.band().tree, other] } },
  });
  claude.emitBand();
  assert.deepEqual(events.at(-1).band.tree.children, [shared.band().tree, other]);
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
  assert.deepEqual([f.last().busy, f.last().files, { ...f.items()[0], uuid: undefined }], [true, [], { kind: 'user', text: 'oi', files: ['a.txt'], by: 'claude', uuid: undefined }]);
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

test('mover abas nos dois sentidos mantém a conversa ativa', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'new' });
  await f.receive({ command: 'new' });
  for (const [id, order] of [['3', ['2', '3', '1']], ['2', ['1', '2', '3']]]) {
    await f.receive({ command: 'moveTab', key: '1', id });
    assert.deepEqual(f.last().tabs.map((item) => item.id), order);
    assert.equal(f.last().tab, '3');
  }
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
  const replay = async (Agent, fields, ...args) => { const events = []; await Object.assign(Object.create(Agent.prototype), { tasks: { read() {} }, cwd: dir, ponytailState: new ChatPonytail(), streamed: new Set(), emit: (event) => events.push(event), ...fields }).replay(...args); return events.map((event) => [event.type, event.text ?? event.output ?? event.summary]); };
  assert.deepEqual(await replay(agents.ClaudeAgent, { spoke: '' }, 's'), [['user', 'oi <b>você</b>'], ['user', '/review 12'], ['message', 'olá'], ['tool', 'ls'], ['toolDone', 'a.txt']]);
  assert.deepEqual(await replay(agents.ClaudeAgent, {}, 'não-existe'), []);
  // O contexto passado de um agente ao outro também não aparece.
  const sent = [];
  await agents.ClaudeAgent.prototype.send.call({ ponytailState: new ChatPonytail(), apply: async () => {}, write: (line) => sent.push(line) }, { text: 'oi', files: [], context: 'do Codex' }, { mode: 'manual' });
  await agents.CodexAgent.prototype.send.call({ thread: 'T', tasks: {}, ponytailState: new ChatPonytail(), call: async (_method, params) => { sent.push(params); return {}; } }, { text: 'oi', files: [], context: 'do Claude' }, { mode: 'manual' });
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

test('a seleção aparece na etiqueta e o trecho colado vira link para as linhas', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  const uri = { scheme: 'file', fsPath: '/p/src/a.js' }, selection = { start: { line: 1 }, end: { line: 3, character: 0 }, isEmpty: false };
  const textEditor = { selection, document: { uri, getText: () => 'um\r\ndois\r\n', lineAt: () => ({ text: 'um' }) } };
  f.chat.openFile = uri.fsPath;
  f.state.select({ textEditor });
  assert.equal(f.last().openLines, '2-3');
  await f.receive({ command: 'pasteCode', text: 'um\ndois\n' });
  assert.equal(f.posted.at(-1).link, '`src/a.js#L2-L3`');
  const count = f.posted.length;
  await f.receive({ command: 'pasteCode', text: 'outro texto' });
  assert.equal(f.posted.length, count);
  await f.receive({ command: 'closeFile' });
  f.state.select({ textEditor });
  assert.equal(f.last().openLines, undefined);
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

const temp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-share-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
/** Uma conversa do Claude exportada para `file`. */
async function exported(file, confirm = 'Exportar tudo') {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'faça a tarefa' });
  const emit = (event) => f.created[0].options.emit(event);
  emit({ type: 'tool', id: 't', name: 'Bash', summary: 'npm test', detail: 'npm test' });
  emit({ type: 'toolDone', id: 't', failed: false, output: 'SENHA=1' });
  emit({ type: 'ask', id: 'q', name: 'Claude', detail: '', reason: '', canRemember: false, fields: [{ id: 'f', title: 'Cor?', options: [{ value: 'a', label: 'Azul' }] }] });
  await f.receive({ command: 'answer', id: 'q', key: 'allow', text: '{"f":["a"]}' });
  emit({ type: 'message', id: 'm', text: 'pronto </b>' });
  f.state.file = file; f.state.confirm = confirm;
  await f.receive({ command: 'export' });
  assert.ok(!fs.existsSync(file), 'não exporta no meio de uma resposta');
  emit({ type: 'done' });
  await f.receive({ command: 'export' });
  return f;
}

test('exportar e importar preserva a conversa; as saídas só vão se a pessoa quiser', async (t) => {
  const dir = temp(t), file = path.join(dir, 'c.json'), brief = path.join(dir, 'b.json');
  const f = await exported(file);
  await exported(brief, 'Sem saídas das ferramentas');
  assert.match(fs.readFileSync(file, 'utf8'), /SENHA=1/);
  assert.doesNotMatch(fs.readFileSync(brief, 'utf8'), /SENHA=1/);
  await exported(path.join(dir, 'não.json'), '').then(() => assert.ok(!fs.existsSync(path.join(dir, 'não.json')), 'cancelar não grava'));

  const g = controller({ storage: dir });
  g.state.file = file;
  await g.receive({ command: 'ready' });
  await g.receive({ command: 'import' });
  const bare = (items) => items.map(({ id, imported, uuid, ...item }) => item);
  assert.deepEqual([g.last().tabs.map((tab) => tab.title), g.created[0].calls.length], [['faça a tarefa'], 0], 'usa a aba vazia e não envia nada');
  assert.ok(g.items().every((item) => item.imported));
  const plain = (item) => ({ ...item, canRemember: undefined, link: undefined });
  assert.deepEqual(bare(g.items()).map(plain), bare(f.items()).map(plain));
  await g.receive({ command: 'import' });
  assert.equal(g.last().tabs.length, 2, 'uma aba com conversa não é misturada');
});

test('o contexto importado chega uma vez a cada agente, também depois de recarregar, e a cópia some com a aba', async (t) => {
  const dir = temp(t), file = path.join(dir, 'c.json'), copies = () => fs.readdirSync(path.join(dir, 'chat-imports')).length;
  await exported(file);
  const f = controller({ storage: dir }), sent = (g) => g.created.at(-1).calls.at(-1)[3];
  f.state.file = file;
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'import' });

  // Recarregar antes da primeira mensagem não perde nada.
  const g = controller({ storage: dir, tabs: f.state.tabs });
  await g.receive({ command: 'ready' });
  assert.equal(g.items().length, 4);
  await g.receive({ command: 'send', text: 'continue' });
  assert.match(sent(g), /imported from a file[\s\S]*"\/p"[\s\S]*chat-imports[\s\S]*User: faça a tarefa[\s\S]*npm test[\s\S]*Claude Code: pronto < \/b>/, 'do Claude para o Claude');
  g.created[0].options.emit({ type: 'done' });
  await g.receive({ command: 'send', text: 'mais' });
  assert.equal(sent(g), undefined);
  g.created[0].options.emit({ type: 'done' });

  const h = controller({ storage: dir, tabs: g.state.tabs });
  h.state.history = [{ type: 'user', text: 'continue' }];
  await h.receive({ command: 'ready' });
  assert.deepEqual(h.items().map((item) => [item.kind, !!item.imported]), [['user', true], ['tool', true], ['ask', true], ['assistant', true], ['user', false]]);
  await h.receive({ command: 'send', text: 'de novo' });
  assert.equal(sent(h), undefined, 'o Claude já tinha recebido');
  h.created[0].options.emit({ type: 'done' });
  await h.receive({ command: 'provider', key: 'codex' });
  await h.receive({ command: 'send', text: 'revise' });
  assert.match(sent(h), /faça a tarefa[\s\S]*User: continue[\s\S]*User: de novo/, 'o Codex ainda não');
  h.created.at(-1).options.emit({ type: 'done' });
  assert.equal(copies(), 1);
  // A aba de uma janela que caiu, ou de uma pasta que saiu do workspace, não deixa a cópia para trás.
  fs.writeFileSync(path.join(dir, 'chat-imports', 'perdida.json'), '{}');
  controller({ storage: dir, tabs: h.state.tabs }).chat.dispose();
  assert.equal(copies(), 1);
  assert.ok(!fs.existsSync(path.join(dir, 'chat-imports', 'perdida.json')));
  await h.receive({ command: 'closeTab', key: h.last().tab });
  assert.equal(copies(), 0);
  assert.ok(fs.existsSync(file), 'o arquivo da pessoa fica');
});

test('um arquivo de contexto inválido é recusado, e uma pergunta aberta entra encerrada', () => {
  const { parseShare, writeShare, MAX_SHARE_BYTES } = require(path.join(OUT, 'chat-share.js'));
  const file = (items, extra) => JSON.stringify({ format: 'launcher-chat', version: 1, title: 'x', folder: '/p', items, ...extra });
  const user = { kind: 'user', by: 'claude', text: 'oi' };
  for (const text of ['', 'null', '[]', '{', file([]), file([null]), file([{ ...user, by: 'outro' }]), file([{ ...user, kind: 'outro' }]), file([user], { version: 2 }), file([user], { format: 'x' })]) { assert.equal(parseShare(text), undefined, text); }
  assert.deepEqual(parseShare(file([{ ...user, text: 1, files: [1, 'a'] }])).items, [{ kind: 'user', by: 'claude', imported: true, text: '', files: ['a'] }]);
  const [ask, tool] = parseShare(file([{ kind: 'ask', by: 'codex', fields: [{ id: 'f', options: 'x' }], answers: {}, canRemember: true }, { kind: 'tool', by: 'codex', status: 'running' }])).items;
  assert.deepEqual([ask.answer, ask.canRemember, ask.answers, tool.status], ['closed', false, { f: [] }, 'stopped']);
  assert.equal(writeShare({ title: '', folder: '', items: [{ ...user, text: 'x'.repeat(MAX_SHARE_BYTES) }] }, true), undefined);
});

test('o transcript volta inteiro acima de 4 MB; além do limite, avisa que falta o começo', async (t) => {
  const dir = temp(t), previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  t.after(() => { if (previous === undefined) { delete process.env.CLAUDE_CONFIG_DIR; } else { process.env.CLAUDE_CONFIG_DIR = previous; } });
  const { sessionsDir, readTranscript } = require(path.join(OUT, 'sessions.js'));
  fs.mkdirSync(sessionsDir(dir), { recursive: true });
  fs.writeFileSync(path.join(sessionsDir(dir), 's.jsonl'), Array.from({ length: 5 }, (_item, n) => JSON.stringify({ n, text: 'x'.repeat(1024 * 1024) })).join('\n'));
  const whole = await readTranscript(dir, 's'), part = await readTranscript(dir, 's', 2 * 1024 * 1024);
  assert.deepEqual([whole.lines.map((line) => line.n), whole.cut, part.lines.map((line) => line.n), part.cut], [[0, 1, 2, 3, 4], false, [4], true]);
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

// ---- Agentes e tarefas em segundo plano. As mensagens são as do Claude Code 2.1.357 e do Codex 0.180. ----

const describe = (item) => item.name || item.type === 'commandExecution' ? { name: item.name ?? 'Bash', summary: item.input?.command ?? item.command, detail: item.input?.command ?? item.command } : undefined;
const plainOf = (value) => JSON.parse(JSON.stringify(value));

test('Claude: subagentes e comandos em segundo plano entram na lista, com ferramentas, uso e fim', async () => {
  const tasks = new ChatTasks(), reader = new ClaudeTaskReader(tasks, describe), system = (subtype, extra) => reader.read({ type: 'system', subtype, ...extra });
  const nested = (type, content) => reader.read({ type, parent_tool_use_id: 'call-a', agent_id: 'a', message: { model: type === 'assistant' ? 'haiku' : undefined, content } });
  // A lista chega antes do aviso de começo, que é quem traz o pedido.
  system('background_tasks_changed', { tasks: [{ task_id: 'a', task_type: 'local_agent', subagent_type: 'general-purpose', description: 'Lento', start_time: 1000 }] });
  system('task_started', { task_id: 'a', tool_use_id: 'call-a', task_type: 'local_agent', subagent_type: 'general-purpose', description: 'Lento', is_backgrounded: true, prompt: 'faça' });
  reader.read({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'call-b', name: 'Bash', input: { command: 'sleep 20' } }] } });
  system('task_started', { task_id: 'b', tool_use_id: 'call-b', task_type: 'local_bash', description: 'Espera', is_backgrounded: true });
  system('task_started', { task_id: 'c', tool_use_id: 'x', task_type: 'local_bash', description: 'Comum', is_backgrounded: false, parent_task_id: 'a' });
  assert.deepEqual(tasks.running.map((task) => [task.id, task.kind, task.prompt, task.background]), [['a', 'agent', 'faça', true], ['b', 'shell', 'sleep 20', true]], 'um comando que o agente espera não é tarefa');
  assert.equal(tasks.get('a').started, 1000);
  nested('assistant', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }, { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'rm' } }]);
  nested('user', [{ type: 'tool_result', tool_use_id: 't1', content: 'saída', is_error: false }]);
  system('task_progress', { task_id: 'a', description: 'Rodando ls', usage: { total_tokens: 22657 } });
  assert.deepEqual([tasks.get('a').tokens, tasks.get('a').activity, tasks.get('a').model], [22657, 'Rodando ls', 'haiku']);
  tasks.update('a', { stopping: true });
  system('task_updated', { task_id: 'a', patch: { status: 'killed' } });
  system('task_notification', { task_id: 'a', status: 'stopped', summary: 'Lento' });
  assert.deepEqual(plainOf(tasks.get('a').tools).map((tool) => tool.status), ['done', 'stopped']);
  assert.deepEqual([tasks.get('a').status, tasks.get('a').result, tasks.get('a').stopping], ['stopped', undefined, undefined]);
  system('background_tasks_changed', { tasks: [{ task_id: 'b', task_type: 'local_bash', description: 'Espera' }] });
  assert.deepEqual(tasks.running.map((task) => task.id), ['b'], 'a lista repetida não revive o que terminou');
  assert.match(await tasks.transcript('a'), /# Lento[\s\S]*faça[\s\S]*### Bash[\s\S]*ls[\s\S]*saída/);
  system('task_started', { task_id: 'a', tool_use_id: 'call-2', task_type: 'local_agent', description: 'Lento', is_backgrounded: true, prompt: 'mais' });
  nested('assistant', [{ type: 'text', text: 'voltei' }]);
  assert.deepEqual([tasks.get('a').status, tasks.get('a').ended, tasks.get('a').activity, tasks.get('a').toolCount], ['running', undefined, 'voltei', 2], 'o agente acordado volta com o que já fez');
  tasks.stopAll();
  assert.equal(tasks.running.length, 0);
  tasks.clearFinished();
  assert.equal(tasks.size, 0);
});

test('Claude: o subagente que o agente espera termina com a resposta da ferramenta', () => {
  const tasks = new ChatTasks(), reader = new ClaudeTaskReader(tasks, describe);
  reader.read({ type: 'system', subtype: 'task_started', task_id: 'a', tool_use_id: 'call', task_type: 'local_agent', description: 'Busca', is_backgrounded: false });
  assert.equal(tasks.isRunning('a'), true);
  reader.read({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'call', content: [{ type: 'text', text: 'achei' }] }] } });
  assert.deepEqual([tasks.get('a').status, tasks.get('a').result], ['done', 'achei']);
});

test('Codex: subagentes e comandos que passam do turno; cada um para sem mexer nos outros', async () => {
  const tasks = new ChatTasks(), calls = [], reader = new CodexTaskReader(tasks, describe, async (method, params) => { calls.push([method, params]); return method.endsWith('/list') ? { data: [{ itemId: 'c3' }] } : {}; });
  const read = (method, threadId, extra) => reader.read(method, { threadId, ...extra }, 'T');
  const command = (id, extra) => ({ type: 'commandExecution', id, command: 'pwsh -Command x', commandActions: [{ command: 'dormir ' + id }], processId: 'p-' + id, ...extra });
  read('turn/started', 'T', { turn: { id: 'main' } });
  for (const id of ['A', 'B']) {
    read('item/started', 'T', { item: { type: 'subAgentActivity', kind: 'started', agentThreadId: id, agentPath: '/root/agente_' + id, model: 'gpt' } });
    read('turn/started', id, { turn: { id: 'turno-' + id } });
  }
  read('item/started', 'A', { item: command('c1') });
  read('thread/tokenUsage/updated', 'A', { tokenUsage: { total: { totalTokens: 14201 } } });
  read('item/started', 'T', { item: command('c2') });
  read('item/completed', 'B', { item: { type: 'agentMessage', id: 'm', text: 'feito' } });
  read('turn/completed', 'B', { turn: { status: 'completed', items: [{ type: 'agentMessage', text: 'feito' }] } });
  assert.deepEqual([tasks.get('A').name, tasks.get('A').tokens, tasks.get('A').toolCount, tasks.get('B').status, tasks.get('B').result], ['agente_A', 14201, 1, 'done', 'feito']);
  assert.equal(tasks.get('c2'), undefined, 'durante o turno o comando já aparece na conversa');
  read('turn/completed', 'T', { turn: { status: 'completed' } });
  assert.deepEqual([tasks.get('c2').kind, tasks.get('c2').name, tasks.isRunning('c2')], ['shell', 'dormir c2', true]);
  tasks.update('A', { stopping: true });
  await reader.stop('A');
  read('turn/completed', 'A', { turn: { status: 'interrupted' } });
  assert.deepEqual([tasks.get('A').status, tasks.get('A').tools[0].status, tasks.isRunning('c2'), tasks.get('c1')], ['stopped', 'stopped', true, undefined]);
  assert.equal(tasks.get('A').tools[0].summary, 'dormir c1');
  tasks.update('c2', { stopping: true });
  await reader.stop('c2');
  read('item/completed', 'T', { item: command('c2', { status: 'failed' }) });
  assert.equal(tasks.get('c2').status, 'stopped', 'o comando encerrado pela pessoa não é uma falha');
  assert.deepEqual(calls.filter(([method]) => !method.endsWith('/list')), [['turn/interrupt', { threadId: 'A', turnId: 'turno-A' }], ['thread/backgroundTerminals/clean', { threadId: 'A' }], ['thread/backgroundTerminals/terminate', { threadId: 'T', processId: 'p-c2' }]]);
  await assert.rejects(reader.stop('B'), /não está mais em execução/);
  read('item/started', 'T', { item: command('c3') });
  read('item/started', 'T', { item: command('c4') });
  read('turn/completed', 'T', { turn: { status: 'interrupted' } });
  await new Promise(setImmediate);
  assert.deepEqual([tasks.isRunning('c3'), tasks.get('c4')], [true, undefined], 'de um turno parado, só o que o Codex diz que continua');
  // O Codex anterior anuncia de outro jeito, e com o pedido.
  read('item/completed', 'T', { item: { type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['V'], prompt: 'olhe os testes' } });
  assert.deepEqual([tasks.get('V').name, tasks.get('V').prompt], ['olhe os testes', 'olhe os testes']);
});

test('Claude: o uso do contexto vem por categoria, sem o que é carregado sob demanda', { skip }, async (t) => {
  const usage = { model: 'big-1', totalTokens: 300, maxTokens: 1000, categories: [{ id: 'messages', name: 'Messages', tokens: 300 }, { id: 'mcp_tools_deferred', name: 'MCP', tokens: 50, isDeferred: true }, { name: 'Free space', tokens: 700 }],
    memoryFiles: [{ path: path.join(os.homedir(), 'x', 'CLAUDE.md'), tokens: 9 }], mcpTools: [{ name: 'm', tokens: 5, isLoaded: false }], agents: [{ agentType: 'a', tokens: 1 }, { agentType: 'b', tokens: 2 }] };
  const f = fake(t, CLAUDE.replace("else if (r.subtype === 'get_settings')", `else if (r.subtype === 'get_context_usage') ok(m, ${JSON.stringify(usage)});\n    else if (r.subtype === 'get_settings')`), agents.ClaudeAgent);
  await f.agent.start();
  assert.deepEqual(await f.agent.contextUsage(), { model: 'big-1', used: 300, max: 1000,
    parts: [{ id: 'messages', name: 'Messages', tokens: 300 }, { id: 'free_space', name: 'Free space', tokens: 700 }],
    sections: [{ id: 'memory', rows: [{ name: path.join('~', 'x', 'CLAUDE.md'), tokens: 9 }] }, { id: 'agents', rows: [{ name: 'b', tokens: 2 }, { name: 'a', tokens: 1 }] }] });
});

test('Codex: o contexto é o do último pedido, e /compact vira o pedido de compactação', { skip }, async (t) => {
  const f = fake(t, CODEX.replace("if (m.method === 'turn/start') {", `if (m.method === 'thread/compact/start') {
    out({ id: m.id, result: {} });
    note('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: 900 }, last: { totalTokens: 40 }, modelContextWindow: 200 } });
    note('turn/completed', { turn: { status: 'completed' } });
  }
  if (m.method === 'turn/start') {`), agents.CodexAgent);
  await f.agent.start();
  assert.equal(await f.agent.contextUsage(), undefined);
  await f.agent.send({ text: '/compact', files: [] }, { mode: 'manual' });
  await f.until('done');
  assert.deepEqual(await f.agent.contextUsage(), { used: 40, max: 200, parts: [], sections: [] });
  assert.equal(f.sent().some((line) => line.method === 'turn/start'), false);
});

test('o uso do contexto chega à página ao fim do turno, e compactar espera a conversa e o turno', async () => {
  const f = controller();
  f.state.context = new Error('versão antiga');
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'context' });
  assert.deepEqual([f.last().context, f.last().canCompact], [null, false]);
  await f.receive({ command: 'compact' });
  assert.deepEqual(f.created[0].calls, [], 'não há o que compactar');
  await f.receive({ command: 'send', text: 'oi' });
  await f.receive({ command: 'compact' });
  assert.equal(f.created[0].calls.length, 1, 'ocupado');
  f.state.context = { used: 1, max: 2, parts: [], sections: [] };
  f.created[0].options.emit({ type: 'done' });
  await new Promise(setImmediate);
  assert.deepEqual([f.last().context.used, f.last().canCompact], [1, true]);
  await f.receive({ command: 'compact' });
  assert.deepEqual([f.created[0].calls[1][1], f.last().busy], ['/compact', true]);
  f.created[0].options.emit({ type: 'done' });
  await f.receive({ command: 'provider', key: 'codex' });
  assert.equal(f.last().canCompact, false, 'quem entra ainda não tem conversa própria');
});

test('só as últimas tarefas encerradas ficam na lista', () => {
  const tasks = new ChatTasks();
  tasks.add({ id: 'viva', kind: 'agent', name: 'viva' });
  for (let index = 0; index < 40; index += 1) { tasks.add({ id: 't' + index, kind: 'agent', name: 'x' }); tasks.finish('t' + index, 'done'); }
  assert.deepEqual([tasks.size, tasks.get('t9'), tasks.isRunning('viva'), tasks.summary()[0].id], [31, undefined, true, 'viva']);
});

test('o turno que o Claude começa sozinho ocupa a aba, e o pedido de um subagente passa do fim do turno', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  const agent = f.created[0], { emit, tasks } = agent.options;
  tasks.add({ id: 'a', kind: 'agent', name: 'Lento', background: true });
  await f.receive({ command: 'send', text: 'oi' });
  emit({ type: 'ask', id: 'p1', name: 'Bash', detail: 'rm', reason: '', canRemember: false, task: 'a' });
  emit({ type: 'ask', id: 'p2', name: 'Bash', detail: 'ls', reason: '', canRemember: false });
  emit({ type: 'done' });
  assert.deepEqual(f.items().filter((item) => item.kind === 'ask').map((item) => [item.from, item.answer]), [['Lento', undefined], [undefined, 'closed']]);
  await f.receive({ command: 'answer', id: 'p1', key: 'allow' });
  assert.deepEqual(plainOf(agent.calls.at(-1)), ['answer', 'p1', 'allow', {}]);
  assert.equal(f.last().busy, false);
  emit({ type: 'turn' });
  assert.equal(f.last().busy, true);
  emit({ type: 'done' });
  assert.equal(f.last().busy, false);
});

test('a página recebe a lista das abas e os detalhes do que está aberto; parar vale uma vez', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  const agent = f.created[0], { tasks } = agent.options, shown = () => f.posted.filter((message) => message.type === 'tasks').at(-1);
  tasks.add({ id: 'a', kind: 'agent', name: 'Lento/1', prompt: 'faça', background: true });
  const first = f.last().tab;
  await f.receive({ command: 'new' });
  assert.deepEqual([shown().groups.map((group) => [group.tab, group.tasks.map((task) => task.id)]), shown().detail], [[[first, ['a']]], undefined], 'as tarefas das outras abas também aparecem');
  await f.receive({ command: 'task', id: 'a', tab: first });
  assert.deepEqual([shown().detail.prompt, shown().detail.tab], ['faça', first]);
  await f.receive({ command: 'taskLog', id: 'a', tab: first });
  assert.equal(f.state.shown.uri.path, '/Lento_1.md');
  assert.match(f.state.shown.text, /faça/);
  await f.receive({ command: 'stopTask', id: 'a', tab: first });
  await f.receive({ command: 'stopTask', id: 'a', tab: first });
  assert.deepEqual(plainOf(agent.calls), [['stopTask', 'a']]);
  assert.equal(tasks.get('a').stopping, true);
  tasks.update('a', { stopping: false });
  f.state.failStop = 'recusado';
  await f.receive({ command: 'stopTask', id: 'a', tab: first });
  assert.equal(tasks.get('a').stopping, false, 'dá para tentar de novo');
  await f.receive({ command: 'task' });
  assert.equal(shown().detail, undefined);
  assert.equal(validateMessage({ command: 'stopTask' }, 'chat'), undefined);
});

test('trocar de agente ou fechar a aba com algo em segundo plano pede confirmação', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  const { tasks } = f.created[0].options;
  tasks.add({ id: 'a', kind: 'agent', name: 'Lento', background: true });
  await f.receive({ command: 'provider', key: 'codex' });
  assert.deepEqual([f.last().provider, f.state.warnings, tasks.isRunning('a')], ['claude', ['Trocar de agente?'], true]);
  assert.match(f.state.detail, /Lento/);
  await f.receive({ command: 'closeTab', key: f.last().tab });
  assert.equal(f.created[0].disposed, undefined);
  f.state.confirm = 'Trocar';
  await f.receive({ command: 'provider', key: 'codex' });
  assert.deepEqual([f.last().provider, f.created[0].disposed, tasks.get('a').status], ['codex', true, 'stopped']);
  assert.equal(f.created[1].options.tasks, tasks, 'o que terminou continua na lista');
  await f.receive({ command: 'provider', key: 'claude' });
  assert.equal(f.state.warnings.length, 3, 'sem nada rodando, a troca segue direto');
});

test('Codex: sem o pedido, fica a mensagem que levou ao subagente; sem o encerramento avulso, é preciso reiniciar', async () => {
  const tasks = new ChatTasks(), replies = [];
  const reader = new CodexTaskReader(tasks, describe, async () => { const reply = replies.shift(); if (reply instanceof Error) { throw reply; } return reply; });
  reader.asked = 'revise a auditoria';
  reader.read('item/started', { threadId: 'T', item: { type: 'subAgentActivity', kind: 'started', agentThreadId: 'A', agentPath: '/root/a' } }, 'T');
  assert.deepEqual([tasks.get('A').prompt, tasks.get('A').origin], [undefined, 'revise a auditoria']);
  assert.match(await tasks.transcript('A'), /levou a este agente\n\nrevise a auditoria/);
  for (const id of ['c1', 'c2']) { reader.read('item/started', { threadId: 'T', item: { type: 'commandExecution', id, command: 'x', processId: id } }, 'T'); }
  reader.read('turn/completed', { threadId: 'T', turn: { status: 'completed' } }, 'T');
  replies.push(new Error('unknown variant'), { terminated: false });
  await assert.rejects(reader.stop('c1'), RestartNeeded);
  assert.equal(tasks.isRunning('c1'), true);
  await reader.stop('c2');
  assert.equal(tasks.get('c2').status, 'stopped', 'o processo já tinha acabado');
});

test('reiniciar para encerrar um comando pede confirmação, espera o turno e retoma a mesma sessão', async () => {
  const f = controller({ saved: { provider: 'codex' } });
  await f.receive({ command: 'ready' });
  const agent = f.created[0], { emit, tasks } = agent.options;
  agent.stopTask = async () => { throw new RestartNeeded(); };
  await f.receive({ command: 'send', text: 'oi' });
  tasks.add({ id: 'c', kind: 'shell', name: 'dormir', background: true });
  f.state.confirm = 'Reiniciar';
  await f.receive({ command: 'stopTask', id: 'c' });
  assert.match(f.items().at(-1).text, /Espere a resposta terminar/);
  assert.equal(tasks.isRunning('c'), true);
  emit({ type: 'done' });
  f.state.confirm = undefined;
  await f.receive({ command: 'stopTask', id: 'c' });
  assert.deepEqual([tasks.isRunning('c'), agent.disposed], [true, undefined], 'sem a confirmação nada muda');
  f.state.confirm = 'Reiniciar';
  await f.receive({ command: 'stopTask', id: 'c' });
  assert.match(f.state.detail, /dormir/);
  assert.deepEqual([tasks.get('c').status, agent.disposed, f.created[1].options.resume], ['stopped', true, agent.sessionId]);
});

test('a lista de agentes volta ao recarregar, com o que rodava parado, e o arquivo some com a aba', async (t) => {
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-tasks-'));
  t.after(() => fs.rmSync(storage, { recursive: true, force: true }));
  const files = () => { try { return fs.readdirSync(path.join(storage, 'chat-tasks')); } catch { return []; } };
  const f = controller({ storage });
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'oi' });
  const { emit, tasks } = f.created[0].options;
  tasks.add({ id: 'a', kind: 'agent', name: 'Lento', prompt: 'faça', background: true });
  tasks.tool('a', { id: 't', name: 'Bash', summary: 'ls', detail: 'ls' });
  tasks.say('a', 'x'.repeat(90_000)); tasks.say('a', 'y'.repeat(20_000));
  emit({ type: 'done' });
  f.chat.saveTasks(); f.chat.saveTabs();
  assert.equal(files().length, 1);
  // A janela caiu sem avisar: o arquivo ainda diz que o agente rodava.
  const crashed = JSON.parse(JSON.stringify(f.state.tabs));
  fs.writeFileSync(path.join(storage, 'chat-tasks', 'perdido.json'), '{}');
  const again = controller({ storage, tabs: crashed });
  assert.deepEqual(files(), [crashed.tabs[0].tasks], 'o arquivo sem aba é apagado');
  await again.receive({ command: 'ready' });
  const back = again.chat.active.tasks;
  assert.deepEqual([back.get('a').status, back.get('a').prompt, back.get('a').tools[0].status], ['stopped', 'faça', 'stopped']);
  assert.ok(back.get('a').ended >= back.get('a').started);
  const log = await back.transcript('a');
  assert.ok(log.includes('yyy') && !log.includes('xxx'), 'do transcript longo fica o final');
  fs.writeFileSync(path.join(storage, 'chat-tasks', crashed.tabs[0].tasks), 'ilegível');
  assert.equal(controller({ storage, tabs: crashed }).chat.active.tasks.size, 0);
  f.chat.dispose();
  await again.receive({ command: 'closeTab', key: again.last().tab });
  again.chat.dispose();
  assert.deepEqual(files(), []);
});

test('voltar a uma mensagem corta a conversa em uma cópia, volta os arquivos e devolve o texto à caixa', async () => {
  const calls = [], plan = { ready: [{ file: '/p/a.js' }], blocked: ['/p/b.js'], accepted: [], warning: '' };
  const f = controller({ changes: { rewindPlan: async (...args) => { calls.push(['plan', ...args]); return plan; }, rewindFiles: async (value) => { calls.push(['files', value, f.created[0].disposed]); } } });
  const users = () => f.items().filter((item) => item.kind === 'user'), done = (index) => f.created[index].options.emit({ type: 'done' });
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'um' }); f.created[0].options.emit({ type: 'message', id: 'a', text: 'certo' }); done(0);
  await f.receive({ command: 'send', text: 'dois' });
  const [first, second] = users().map((item) => item.uuid);
  assert.ok(first && second && first !== second);
  f.state.point = { at: 'linha', time: 5, tools: ['t'] };
  await f.receive({ command: 'rewind', id: second });
  assert.deepEqual([calls.length, users().length], [0, 2], 'espera a resposta terminar');
  done(0);
  await f.receive({ command: 'rewind', id: second });
  assert.deepEqual([users().length, f.created.length], [2, 1], 'cancelar não muda nada');
  assert.deepEqual([...f.state.asked], ['/p', 's0', second]);
  assert.deepEqual([...f.state.actions], ['Conversa e arquivos', 'Só a conversa']);
  assert.match(f.state.detail, /a\.js[\s\S]*b\.js[\s\S]*comandos/);
  f.state.confirm = 'Conversa e arquivos';
  await f.receive({ command: 'rewind', id: second });
  assert.deepEqual(calls.at(-1), ['files', plan, true], 'o agente para antes de os arquivos voltarem');
  assert.deepEqual(f.items().map((item) => item.text), ['um', 'certo']);
  assert.deepEqual([f.created[1].options.resume, f.created[1].options.at], ['s0', 'linha']);
  const edit = f.posted.filter((message) => message.type === 'edit').at(-1);
  assert.deepEqual([edit.text, edit.files], ['dois', []]);

  // Recarregar antes de enviar mantém o corte; o histórico ainda abre a conversa original.
  const reloaded = controller({ tabs: f.state.tabs });
  await reloaded.receive({ command: 'ready' });
  assert.deepEqual([reloaded.created[0].options.resume, reloaded.created[0].options.at], ['s0', 'linha']);
  f.state.sessions = [{ id: 's0', title: 'Original', updated: 1 }]; f.state.pick = (options) => options[0];
  const tab = f.last().tab;
  await f.receive({ command: 'history' });
  assert.deepEqual([f.last().tabs.length, f.created.at(-1).options.resume, f.created.at(-1).options.at], [2, 's0', undefined]);
  await f.receive({ command: 'selectTab', key: tab });

  // A próxima mensagem cria a cópia, com outro id: o corte não vale mais.
  await f.receive({ command: 'send', text: 'outro' }); f.created[1].sessionId = 'copia'; done(1);
  assert.deepEqual([f.state.tabs.tabs[0].sessions.claude, f.state.tabs.tabs[0].rewound], ['copia', undefined]);
  // Antes da primeira mensagem não há o que retomar.
  f.state.point = { time: 1, tools: [] }; f.state.confirm = 'Só a conversa';
  const files = calls.filter(([name]) => name === 'files').length;
  await f.receive({ command: 'rewind', id: first });
  assert.deepEqual([f.items().length, f.created.at(-1).options.resume, calls.filter(([name]) => name === 'files').length], [0, undefined, files]);
});

test('voltar no tempo é recusado quando o Codex lembraria do que saiu ou a mensagem não está no registro', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'um' }); f.created[0].options.emit({ type: 'done' });
  const { uuid } = f.items()[0];
  await f.receive({ command: 'rewind', id: uuid });
  assert.match(f.state.warnings.at(-1), /não está no registro/);
  await f.receive({ command: 'provider', key: 'codex' });
  await f.receive({ command: 'send', text: 'dois' }); f.created[1].options.emit({ type: 'done' });
  assert.equal(f.items()[1].uuid, undefined, 'a mensagem ao Codex não oferece o botão');
  await f.receive({ command: 'provider', key: 'claude' });
  await f.receive({ command: 'rewind', id: uuid });
  assert.match(f.state.warnings.at(-1), /Só o Claude Code/);
  assert.equal(f.items().length, 2);
});

test('o ponto de volta é a última fala antes da mensagem; atrás de um resumo ou de um começo cortado não há volta', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-chat-')), previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  t.after(() => { if (previous === undefined) { delete process.env.CLAUDE_CONFIG_DIR; } else { process.env.CLAUDE_CONFIG_DIR = previous; } fs.rmSync(dir, { recursive: true, force: true }); });
  const { sessionsDir } = require(path.join(OUT, 'sessions.js'));
  fs.mkdirSync(sessionsDir(dir), { recursive: true });
  const line = (type, uuid, parentUuid, extra) => ({ type, uuid, parentUuid, timestamp: '2026-12-23T12:00:00.000Z', message: { content: [] }, ...extra });
  const point = (lines, uuid) => { fs.writeFileSync(path.join(sessionsDir(dir), 's.jsonl'), lines.map((item) => JSON.stringify(item)).join('\n')); return agents.rewindPoint(dir, 's', uuid); };
  const lines = [line('attachment', 'h', null), line('user', 'u1', 'h'), line('assistant', 'a1', 'u1'), line('attachment', 'x', 'a1'), line('user', 'u2', 'x'),
    line('assistant', 'a2', 'u2', { message: { content: [{ type: 'tool_use', id: 't', name: 'Edit', input: {} }] } })];
  const time = Date.parse('2026-12-23T12:00:00.000Z');
  assert.deepEqual(await point(lines, 'u2'), { at: 'a1', time, tools: ['t'] });
  assert.deepEqual(await point(lines, 'u1'), { time, tools: ['t'] });
  assert.equal(await point(lines, 'nenhuma'), undefined);
  assert.equal(await point(lines.slice(3), 'u2'), undefined, 'recomeçar do zero perderia o que não foi lido');
  assert.equal(await point([...lines, { type: 'system', subtype: 'compact_boundary', uuid: 'c', parentUuid: null }], 'u2'), undefined);
});

test('a aba vazia à vista volta depois de recarregar, para o rascunho dela não se perder', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'new' });
  const id = f.last().tab;
  assert.deepEqual([f.state.tabs.active, f.state.tabs.tabs.map((tab) => tab.id)], [id, [id]]);
  const g = controller({ tabs: f.state.tabs });
  await g.receive({ command: 'ready' });
  assert.equal(g.last().tab, id);
});

test('voltar a uma mensagem devolve o texto à aba dela, mesmo com outra à vista', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  const tab = f.last().tab;
  await f.receive({ command: 'send', text: 'um' }); f.created[0].options.emit({ type: 'done' });
  f.state.point = { at: 'linha', time: 5, tools: [] };
  let answer;
  f.state.confirm = new Promise((resolve) => { answer = resolve; });
  const rewinding = f.receive({ command: 'rewind', id: f.items()[0].uuid });
  await new Promise(setImmediate);
  await f.receive({ command: 'new' });
  answer('Só a conversa');
  await rewinding;
  const edit = f.posted.filter((message) => message.type === 'edit').at(-1);
  assert.deepEqual([edit?.tab, edit?.text], [tab, 'um']);
  assert.notEqual(f.last().tab, tab, 'a pessoa continua onde está');
});

const claudeLimit = "You've hit your 5-hour limit · resets 8:50pm (America/Fortaleza)";
const codexLimit = "You’ve hit your usage limit. Try again in 2 hours.";

test('Claude sinaliza a cota mesmo quando o limite já apareceu no texto ou o resultado indica sucesso', { skip }, async (t) => {
  for (const is_error of [true, false]) {
    const source = CLAUDE.replace("if (m.message.content.at(-1).text === 'cair')", `
      out({ type: 'assistant', message: { id: 'limit', content: [{ type: 'text', text: ${JSON.stringify(claudeLimit)} }] } });
      out({ type: 'result', is_error: ${is_error}, result: ${JSON.stringify(claudeLimit)} }); return;
      $&`);
    const f = fake(t, source, agents.ClaudeAgent);
    await f.agent.send({ text: 'continue', files: [] }, (await f.agent.start()).choice);
    assert.equal((await f.until('done')).quota, claudeLimit);
  }
});

test('Codex distingue usageLimitExceeded de falha genérica mesmo com texto localizado', { skip }, async (t) => {
  const f = fake(t, CODEX.replace("message: 'sem cota'", "message: 'sem cota', codexErrorInfo: 'usageLimitExceeded'"), agents.CodexAgent);
  await f.agent.send({ text: 'oi', files: [] }, (await f.agent.start()).choice);
  f.agent.answer((await f.until('ask')).id, 'deny');
  assert.equal((await f.until('done')).quota, 'sem cota');
});

test('Codex preserva o histórico longo no limite de contexto e na transferência por cota para Claude', async (t) => {
  for (const quota of [false, true]) {
    const f = controller({ saved: { provider: 'codex' } });
    t.after(() => f.chat.dispose());
    await f.receive({ command: 'ready' });
    await f.receive({ command: 'mode', key: 'plan' });
    await f.receive({ command: 'send', text: 'pedido inicial' });
    const emit = f.created[0].options.emit;
    emit({ type: 'message', id: 'a', text: 'inicio' + 'x'.repeat(80000) + 'fim' });
    emit({ type: 'done' });
    await new Promise(setImmediate);
    await f.receive({ command: 'send', text: 'continue' });
    emit({ type: 'message', id: 'b', text: 'plano parcial' });
    const before = f.items();
    assert.ok(before.some(item => item.text?.length > 80000));
    emit(quota ? { type: 'done', quota: codexLimit } : { type: 'done', error: 'Context window exceeded' });
    await new Promise(setImmediate);
    assert.equal(f.last().provider, quota ? 'claude' : 'codex');
    if (!quota) {
      await f.receive({ command: 'provider', key: 'claude' });
      assert.equal(f.last().provider, 'claude');
    }
    assert.deepEqual(f.items().slice(0, before.length), before);
    const offset = f.posted.length;
    await f.receive({ command: 'ready' });
    const snapshot = f.posted.slice(offset).find(message => message.type === 'items');
    assert.deepEqual(snapshot.items.slice(0, before.length), before);
  }
});

test('cota transfere nos dois sentidos, com progresso, permissão de plano, anexos e fila na ordem', async () => {
  for (const provider of ['claude', 'codex']) {
    const f = controller({ saved: { provider } });
    await f.receive({ command: 'ready' });
    await f.receive({ command: 'mode', key: 'plan' });
    await f.receive({ command: 'attach' });
    await f.receive({ command: 'send', text: 'corrija' });
    await f.receive({ command: 'send', text: 'depois' });
    const first = f.created[0];
    first.options.emit({ type: 'message', id: 'p', text: 'Já corrigi a tela.' });
    first.options.emit({ type: 'done', quota: provider === 'claude' ? claudeLimit : codexLimit });
    await new Promise(setImmediate);
    assert.equal(f.last().provider, provider === 'claude' ? 'codex' : 'claude');
    assert.equal(first.disposed, true);
    const next = f.created[1];
    assert.equal(next.calls[0][1], 'corrija');
    assert.equal(next.calls[0][2].mode, 'plan');
    assert.match(next.calls[0][3], /Já corrigi a tela/);
    assert.deepEqual(Array.from(next.message.files), ['/p/a.txt']);
    assert.equal(f.items().filter(item => item.kind === 'user').length, 1);
    next.options.emit({ type: 'done' });
    await new Promise(setImmediate);
    assert.equal(next.calls[1][1], 'depois');
    f.chat.dispose();
  }
});

test('duas cotas sem previsão pausam o pedido sem ficar alternando', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'continue' });
  f.created[0].options.emit({ type: 'done', quota: "You've hit your weekly limit" });
  await new Promise(setImmediate);
  f.created[1].options.emit({ type: 'done', quota: 'Your workspace is out of credits.' });
  await new Promise(setImmediate);
  assert.equal(f.created.length, 2);
  assert.equal(f.last().busy, false);
  assert.equal(f.last().queue[0].paused, true);
  f.chat.dispose();
});

test('duas cotas com horário retomam um minuto depois da primeira renovação, e Parar cancela a espera', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-24T12:00:00Z') });
  for (const cancel of [false, true]) {
    const f = controller();
    await f.receive({ command: 'ready' });
    await f.receive({ command: 'send', text: 'continue' });
    f.created[0].options.emit({ type: 'done', quota: "You've hit your weekly limit · resets in 10 minutes" });
    await new Promise(setImmediate);
    f.created[1].options.emit({ type: 'done', quota: codexLimit });
    assert.equal(f.last().busy, true);
    if (cancel) await f.receive({ command: 'stop' });
    // Na hora exata o provedor ainda pode recusar por alguns segundos.
    t.mock.timers.tick(10 * 60_000);
    await new Promise(setImmediate);
    assert.equal(f.created.length, 2);
    t.mock.timers.tick(60_000);
    await new Promise(setImmediate);
    assert.equal(f.created.length, cancel ? 2 : 3);
    if (!cancel) {
      assert.equal(f.last().provider, 'claude');
      assert.equal(f.created[2].calls[0][1], 'continue');
    } else assert.equal(f.last().queue[0].paused, true);
    f.chat.dispose();
  }
});

test('a cota que acaba num turno que o Claude começou sozinho passa o último pedido ao Codex', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'corrija com agentes' });
  const { emit } = f.created[0].options;
  emit({ type: 'message', id: 'a', text: 'Os agentes estão trabalhando.' });
  emit({ type: 'done' });
  await new Promise(setImmediate);
  emit({ type: 'turn' });
  emit({ type: 'done', quota: claudeLimit });
  await new Promise(setImmediate);
  assert.equal(f.last().provider, 'codex');
  assert.equal(f.created[1].calls[0][1], 'corrija com agentes');
  assert.match(f.created[1].calls[0][3], /Os agentes estão trabalhando/);
  assert.equal(f.items().filter((item) => item.kind === 'user').length, 1);
  f.chat.dispose();

  // O turno de um comando local da barra não é do pedido anterior, que já tinha acabado.
  const g = controller();
  await g.receive({ command: 'ready' });
  await g.receive({ command: 'send', text: 'antigo' });
  g.created[0].options.emit({ type: 'done' });
  await new Promise(setImmediate);
  g.created[0].options.emit({ type: 'user', text: '/p:review' });
  g.created[0].options.emit({ type: 'done', quota: claudeLimit });
  await new Promise(setImmediate);
  assert.equal(g.created.length, 1);
  g.chat.dispose();
});

test('sem subagentes, a troca não espera para sempre por um comando: pergunta uma vez e continua se a pessoa deixar', async () => {
  for (const confirm of [undefined, 'Encerrar e continuar']) {
    const f = controller();
    f.state.confirm = confirm;
    await f.receive({ command: 'ready' });
    await f.receive({ command: 'send', text: 'suba o servidor e corrija' });
    const { tasks, emit } = f.created[0].options;
    tasks.add({ id: 'dev', kind: 'shell', name: 'npm run dev', background: true });
    tasks.add({ id: 'a', kind: 'agent', name: 'Lento', background: true });
    emit({ type: 'done', quota: claudeLimit });
    // O fim do subagente acorda o Claude, que bate no limite de novo.
    emit({ type: 'turn' });
    emit({ type: 'done', quota: claudeLimit });
    assert.equal(f.state.warnings.length, 0, 'o subagente ainda pode terminar sozinho');
    tasks.finish('a', 'done');
    await new Promise(setImmediate);
    assert.equal(f.state.warnings.length, 1);
    assert.match(f.state.warnings[0], /npm run dev/);
    if (confirm) {
      assert.equal(f.created[0].disposed, true);
      assert.equal(f.created[1].calls[0][1], 'suba o servidor e corrija');
    } else {
      assert.equal(f.created.length, 1);
      tasks.update('dev', { activity: 'x' });
      await new Promise(setImmediate);
      assert.equal(f.items().filter((item) => item.kind === 'error').length, 2, 'um aviso por motivo');
      tasks.finish('dev', 'done');
      await new Promise(setImmediate);
      assert.equal(f.created.length, 2, 'o comando acabou sozinho');
    }
    f.chat.dispose();
  }
});

const claudeSoon = "You've hit your 5-hour limit · resets in 10 minutes";
/** Um pedido parado por cota, com um servidor em segundo plano. */
async function waiting(options, before = async () => {}) {
  const f = controller(options), flush = () => new Promise(setImmediate);
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'corrija' });
  await before(f, flush);
  const agent = f.created.at(-1), { tasks, emit } = agent.options;
  tasks.add({ id: 'dev', kind: 'shell', name: 'npm run dev', background: true });
  emit({ type: 'done', quota: f.last().provider === 'claude' ? claudeSoon : codexLimit });
  await flush();
  return { f, agent, tasks, emit, flush, queue: () => Array.from(f.last().queue, (item) => [item.text, item.paused]) };
}

test('sem resposta ao aviso, o próprio agente continua quando a cota dele volta, sem encerrar o servidor', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-24T12:00:00Z') });
  const { f, agent, tasks, flush } = await waiting();
  assert.equal(f.state.warnings.length, 1);
  t.mock.timers.tick(10 * 60_000); await flush();
  assert.equal(agent.calls.length, 1, 'ainda falta a folga de um minuto');
  t.mock.timers.tick(60_000); await flush();
  assert.equal(f.created.length, 1);
  assert.deepEqual([agent.calls.length, agent.calls[1][1], f.last().provider], [2, 'corrija', 'claude']);
  assert.match(agent.calls[1][3], /stopped at a usage limit/);
  assert.equal(tasks.isRunning('dev'), true);
  assert.equal(f.items().filter((item) => item.kind === 'user').length, 1);
  f.chat.dispose();
});

test('se o agente da aba é o primeiro a ter cota, ele espera a hora sem pedir para encerrar nada', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-24T12:00:00Z') });
  const { f, agent, tasks, flush } = await waiting({ saved: { provider: 'codex' } }, async (f, flush) => {
    f.created[0].options.emit({ type: 'done', quota: 'You’ve hit your usage limit. Try again in 9 hours.' });
    await flush();
  });
  assert.equal(f.last().provider, 'claude');
  assert.deepEqual([f.state.warnings.length, f.last().busy, !!agent.disposed], [0, true, false]);
  assert.match(f.items().at(-1).text, /Retomada prevista com Claude Code/);
  t.mock.timers.tick(11 * 60_000); await flush();
  assert.deepEqual([f.created.length, agent.calls[1][1], tasks.isRunning('dev')], [2, 'corrija', true]);
  f.chat.dispose();
});

test('durante a espera por cota, Parar interrompe o turno que uma tarefa acordou e devolve o pedido à fila', async () => {
  const { f, agent, tasks, emit, flush, queue } = await waiting();
  emit({ type: 'turn' });
  await f.receive({ command: 'stop' });
  assert.deepEqual(Array.from(agent.calls.at(-1)), ['interrupt']);
  assert.equal(f.last().busy, true, 'só acaba quando o agente confirma');
  // A tarefa que termina no meio não pode religar a troca.
  tasks.finish('dev', 'done'); await flush();
  emit({ type: 'done' }); await flush();
  assert.deepEqual([f.created.length, f.last().busy, queue()], [1, false, [['corrija', true]]]);
  f.chat.dispose();
});

test('um turno acordado durante a espera não faz o pedido sumir nem é cortado pela troca', async () => {
  for (const error of ['API Error: 500 Internal server error', undefined]) {
    const { f, tasks, emit, flush, queue } = await waiting();
    emit({ type: 'turn' });
    tasks.finish('dev', 'done'); await flush();
    assert.equal(f.created.length, 1, 'o turno em andamento termina antes');
    emit({ type: 'done', error }); await flush();
    assert.deepEqual([f.created.length, f.last().busy, queue()], [1, false, [['corrija', true]]]);
    f.chat.dispose();
  }
  // Se ele também bate no limite, a troca segue.
  const { f, tasks, emit, flush } = await waiting();
  emit({ type: 'turn' });
  tasks.finish('dev', 'done'); await flush();
  emit({ type: 'done', quota: claudeSoon }); await flush();
  assert.deepEqual([f.created.length, f.last().provider, f.created[1]?.calls[0][1]], [2, 'codex', 'corrija']);
  f.chat.dispose();
});

test('no Codex que não encerra um comando sozinho, encerrá-lo pela lista durante a espera libera a troca', async () => {
  const { RestartNeeded } = require(path.join(OUT, 'chat-tasks.js'));
  for (const confirm of [undefined, 'Reiniciar']) {
    const { f, agent, flush } = await waiting({ saved: { provider: 'codex' } });
    agent.stopTask = async () => { throw new RestartNeeded(); };
    f.state.confirm = confirm;
    await f.receive({ command: 'stopTask', id: 'dev' }); await flush();
    assert.equal(f.state.warnings.length, 2);
    assert.equal(f.items().filter((item) => item.kind === 'error').length, 1, 'sem pedir para esperar uma resposta que não existe');
    assert.deepEqual([f.created.length, f.last().provider, f.last().busy], confirm ? [2, 'claude', true] : [1, 'codex', true]);
    if (confirm) { assert.equal(f.created[1].calls[0][1], 'corrija'); }
    f.chat.dispose();
  }
});

test('encerrar o que o aviso listou não encerra o que começou depois dele', async () => {
  const f = controller();
  let answer;
  f.state.confirm = new Promise((resolve) => { answer = resolve; });
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'suba o servidor e corrija' });
  const { tasks, emit } = f.created[0].options;
  tasks.add({ id: 'dev', kind: 'shell', name: 'npm run dev', background: true });
  emit({ type: 'done', quota: claudeLimit });
  tasks.add({ id: 'novo', kind: 'agent', name: 'Novo', background: true });
  answer('Encerrar e continuar');
  await new Promise(setImmediate);
  assert.ok(!f.created[0].disposed);
  assert.equal(tasks.isRunning('novo'), true);
  // Com o subagente pronto, o aviso volta com a lista atual.
  tasks.finish('novo', 'done');
  await new Promise(setImmediate);
  assert.equal(f.state.warnings.length, 2);
  assert.equal(f.created[1].calls[0][1], 'suba o servidor e corrija');
  f.chat.dispose();
});

test('sem ninguém para continuar, o pedido volta uma vez só à fila, também num turno que o Claude começou sozinho', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  f.logins.notInstalled = ['codex'];
  await f.receive({ command: 'send', text: 'corrija com agentes' });
  const { emit } = f.created[0].options;
  emit({ type: 'done' });
  await new Promise(setImmediate);
  const queued = () => Array.from(f.last().queue, (item) => [item.text, item.paused]);
  emit({ type: 'turn' });
  emit({ type: 'done', quota: claudeLimit });
  assert.deepEqual(queued(), [['corrija com agentes', true]]);
  // Outro turno sozinho, já com o Codex: o pedido está na fila e espera a pessoa.
  f.logins.notInstalled = [];
  emit({ type: 'turn' });
  emit({ type: 'done', quota: claudeLimit });
  await new Promise(setImmediate);
  assert.equal(f.created.length, 1);
  assert.deepEqual(queued(), [['corrija com agentes', true]]);
  f.chat.dispose();
});

test('um limite sem hora marcada só vale até a mensagem seguinte, e compactar não é uma', async () => {
 for (const compact of [false, true]) {
  const f = controller();
  await f.receive({ command: 'ready' });
  await f.receive({ command: 'send', text: 'um' });
  f.created[0].options.emit({ type: 'done', quota: "You've hit your weekly limit" });
  await new Promise(setImmediate);
  f.created[1].options.emit({ type: 'done' });
  await new Promise(setImmediate);
  await f.receive(compact ? { command: 'compact' } : { command: 'send', text: 'dois' });
  if (compact) {
    assert.equal(f.created[1].calls.at(-1)[1], '/compact');
    f.created[1].options.emit({ type: 'done' });
    await new Promise(setImmediate);
    f.created[1].options.emit({ type: 'turn' });
  }
  f.created[1].options.emit({ type: 'done', quota: codexLimit });
  await new Promise(setImmediate);
  assert.equal(f.created.length, compact ? 2 : 3);
  if (!compact) { assert.equal(f.last().provider, 'claude'); assert.equal(f.created[2].calls[0][1], 'dois'); }
  f.chat.dispose();
 }
});

test('o login separa quem não está instalado de quem está sem login', async () => {
  let missingAtLogin;
  const disposable = () => ({ dispose() {} }), bins = { claude: '/bin/claude' };
  const stubs = { vscode: { EventEmitter: class { event = disposable; fire() {} dispose() {} }, window: { onDidCloseTerminal: disposable, onDidChangeWindowState: disposable }, extensions: { getExtension: () => undefined, onDidChange: disposable } },
    './chat-agents': { findCodex: async () => bins.codex, signedOut: async () => { missingAtLogin = Array.from(logins.notInstalled); return true; } }, './plugins': { findClaude: async () => bins.claude }, './i18n': { t: String } };
  const module = { exports: {} }, filename = path.join(OUT, 'login.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, require: (id) => stubs[id] }, { filename });
  const logins = new module.exports.LoginController();
  await logins.refresh();
  assert.deepEqual(missingAtLogin, ['codex'], 'vale antes da resposta das CLIs');
  assert.deepEqual([Array.from(logins.signedOut), Array.from(logins.notInstalled)], [['claude'], ['codex']]);
  bins.codex = '/bin/codex';
  await logins.refresh();
  assert.deepEqual([Array.from(logins.signedOut), Array.from(logins.notInstalled)], [['claude', 'codex'], []]);
});

test('sem troca em caso de parada, comando local, opção desligada, falta de login, agente não instalado ou citação', async () => {
  for (const reason of ['stop', 'command', 'disabled', 'login', 'missing', 'quote']) {
    const f = controller();
    await f.receive({ command: 'ready' });
    if (reason === 'disabled') f.state.autoTransfer = false;
    if (reason === 'login') f.logins.signedOut = ['codex'];
    if (reason === 'missing') f.logins.notInstalled = ['codex'];
    await f.receive({ command: 'send', text: reason === 'command' ? '/context' : 'continue' });
    if (reason === 'stop') await f.receive({ command: 'stop' });
    f.created[0].options.emit({ type: 'done', error: reason === 'quote' ? 'O teste citou ' + claudeLimit : claudeLimit });
    await new Promise(setImmediate);
    assert.equal(f.created.length, 1);
    assert.equal(f.last().busy, false);
    assert.equal(f.last().provider, 'claude');
    f.chat.dispose();
  }
});

test('a troca por cota espera os subagentes e preserva o pedido da barra de revisão', async () => {
  const f = controller();
  await f.receive({ command: 'ready' });
  const { tasks, emit } = f.created[0].options;
  emit({ type: 'user', text: '/ponytail:ponytail-review' });
  tasks.add({ id: 'a', kind: 'agent', name: 'Lento', background: true });
  emit({ type: 'done', quota: claudeLimit });
  assert.equal(tasks.isRunning('a'), true);
  assert.equal(f.created.length, 1);
  tasks.finish('a', 'done');
  await new Promise(setImmediate);
  assert.equal(f.created[1].calls[0][1], '$ponytail:ponytail-review');
  f.chat.dispose();
});
