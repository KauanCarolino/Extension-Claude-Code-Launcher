'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { planHooks } = require(path.join(process.env.LAUNCHER_TEST_OUT || path.join(__dirname, '..', 'out'), 'hooks.js'));
const { installedRoot } = require('../hooks/record-change.js');

const scriptPath = 'C:/work/Projeto Exemplo/.claude/launcher-changes/launcher-record-change.js';
const unknown = { status: 'unknown', harness: 'unverified-runtime' };
const plan = (text, enable = true, extra = {}) => planHooks({ read: text === undefined ? { kind: 'absent' } : { kind: 'content', text },
  scriptPath, enable, capability: unknown, turnCapture: true, harness: 'codex', ...extra });

test('Codex gets only the turn handlers, as one quoted shell line, without needing the Claude capability', () => {
  const ready = plan(undefined);
  assert.equal(ready.kind, 'ready'); assert.equal(ready.active, true);
  assert.deepEqual(JSON.parse(ready.nextText), { hooks: {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: `node "${scriptPath}" turn-start`, timeout: 10 }] }],
    Stop: [{ hooks: [{ type: 'command', command: `node "${scriptPath}" turn-end`, timeout: 10 }] }],
  } });
  assert.equal(plan(ready.nextText).changed, false, 'a second run changes nothing, so the Codex trust hash stays valid');
});

test('foreign Codex hooks survive enabling and disabling; disabling an absent file writes nothing', () => {
  const foreign = { description: 'mine', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard' }] }] } };
  const on = plan(JSON.stringify(foreign));
  const enabled = JSON.parse(on.nextText);
  assert.equal(enabled.description, 'mine'); assert.deepEqual(enabled.hooks.PreToolUse, foreign.hooks.PreToolUse);
  assert.equal(enabled.hooks.Stop.length, 2);
  const off = plan(on.nextText, false);
  assert.deepEqual(JSON.parse(off.nextText), foreign); assert.equal(off.active, false);
  const absent = plan(undefined, false);
  assert.equal(absent.kind, 'ready'); assert.equal(absent.changed, false);
});

test('without turn capture nothing is installed; shell-active characters in the path are refused', () => {
  assert.equal(plan(undefined, true, { turnCapture: false }).changed, false);
  assert.equal(plan(undefined, true, { turnCapture: false }).active, false);
  for (const bad of ['C:/a$b/x.js', 'C:/a"b/x.js', 'C:/a`b/x.js', 'C:/a%PATH%/x.js']) {
    assert.equal(planHooks({ read: { kind: 'absent' }, scriptPath: bad, enable: true, capability: unknown, turnCapture: true, harness: 'codex' }).code, 'invalidHookPath');
  }
  assert.equal(plan('{"hooks": []}').code, 'invalidSettingsShape', 'an unreadable foreign file blocks instead of being replaced');
});

test('the installed copy finds the project root for sessions started in a subfolder, never outside it', () => {
  const root = path.resolve('/work/project'), dir = path.join(root, '.claude', 'launcher-changes');
  assert.equal(installedRoot(dir, root), root);
  assert.equal(installedRoot(dir, path.join(root, 'packages', 'app')), root);
  assert.equal(installedRoot(dir, path.resolve('/work/other')), undefined);
  assert.equal(installedRoot(dir, path.resolve('/work/project-two')), undefined);
  assert.equal(installedRoot(dir, 'relative/dir'), undefined);
  assert.equal(installedRoot(path.resolve('/some/globalStorage'), root), undefined, 'a copy outside a project keeps the old behavior');
});

test('end to end: a Codex turn in a subfolder records the file it changed in the project review log', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-codex-hook-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '.claude', 'launcher-changes'); fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'launcher-record-change.js');
  fs.copyFileSync(path.join(__dirname, '..', 'hooks', 'record-change.js'), script);
  const sub = path.join(root, 'packages', 'app'); fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'index.js'), 'old\n');
  const env = { ...process.env }; delete env.CLAUDE_PROJECT_DIR;
  const payload = { session_id: '01a20000-0000-7000-8000-000000000001', cwd: sub, transcript_path: null, model: 'gpt', turn_id: 't1' };
  const run = (phase, extra) => spawnSync(process.execPath, [script, phase], { cwd: sub, env, input: JSON.stringify({ ...payload, ...extra }), encoding: 'utf8' });
  const start = run('turn-start', { hook_event_name: 'UserPromptSubmit', prompt: 'edit it' });
  assert.equal(start.status, 0); assert.equal(start.stdout, '', 'stdout of UserPromptSubmit would become model context');
  fs.writeFileSync(path.join(sub, 'index.js'), 'new\n');
  const end = run('turn-end', { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done' });
  assert.equal(end.status, 0); assert.equal(end.stdout, '', 'Codex treats plain stdout on Stop as invalid');
  const log = fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(log.map(entry => [entry.tool, entry.file, entry.session, entry.before.exists, entry.after.exists]),
    [['Command', path.join(sub, 'index.js'), payload.session_id, true, true]]);
  // O conteúdo vai para cópias por hash: o "antes" é a cópia do início do turno, o "depois" o arquivo atual.
  for (const side of [log[0].before, log[0].after]) assert.ok(fs.existsSync(path.join(dir, 'blobs', side.hash + '.txt')), side.hash);
  assert.notEqual(log[0].before.hash, log[0].after.hash);
  assert.equal(fs.existsSync(path.join(sub, '.claude')), false, 'nothing is created in the session subfolder');
});
