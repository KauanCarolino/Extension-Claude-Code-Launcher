'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { listCodexSessionsAsync, CODEX_SESSION_PREFIX, LOCAL_SESSION_PREFIX } = require('../out/codex-sessions.js');

const id = number => `01a20000-0000-7000-8000-${String(number).padStart(12, '0')}`;

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-codex-sessions-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const write = (day, number, { cwd, source = 'vscode', prompt, time = number + 1000 }) => {
    const dir = path.join(home, 'sessions', '2026', '12', day); fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `rollout-2026-12-${day}-${id(number)}.jsonl`);
    const user = text => JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
    fs.writeFileSync(file, [JSON.stringify({ type: 'session_meta', payload: { id: id(number), cwd, source, base_instructions: { text: 'x'.repeat(200) } } }),
      user('# AGENTS.md instructions for the project'), user('<environment_context>\n<cwd>x</cwd>\n</environment_context>'),
      ...(prompt ? [user(prompt)] : [])].join('\n') + '\n');
    fs.utimesSync(file, time, time);
  };
  return { home, write };
}

test('lists Codex conversations of the open folders, newest first, with the index name over the first prompt', async t => {
  const f = fixture(t), project = path.resolve('/synthetic/project'), other = path.resolve('/synthetic/other');
  f.write('01', 1, { cwd: project, prompt: 'first prompt' });
  f.write('02', 2, { cwd: project, prompt: '# Context from my IDE setup:\n\n## Active file: a.ts\n\n## My request for Codex:\nsecond prompt' });
  f.write('02', 3, { cwd: other, prompt: 'elsewhere' });
  f.write('03', 4, { cwd: project, source: 'exec', prompt: 'orchestrator run' });
  f.write('03', 5, { cwd: project, source: { subagent: { other: 'guardian' } }, prompt: 'subagent' });
  f.write('03', 6, { cwd: project });
  fs.writeFileSync(path.join(f.home, 'session_index.jsonl'), [
    JSON.stringify({ id: id(1), thread_name: 'old name' }), JSON.stringify({ id: id(1), thread_name: 'Renamed thread' }), '{broken',
  ].join('\n'));

  const result = await listCodexSessionsAsync(f.home, [project], 15);
  assert.deepEqual(result.sessions.map(s => [s.id, s.title, s.provider]), [
    [CODEX_SESSION_PREFIX + id(6), 'Conversa sem título', 'codex'],
    [CODEX_SESSION_PREFIX + id(2), 'second prompt', 'codex'],
    [CODEX_SESSION_PREFIX + id(1), 'Renamed thread', 'codex'],
  ]);
  assert.equal(result.partial, false);
  assert.equal((await listCodexSessionsAsync(f.home, [project], 1)).sessions.length, 1);
});

function writeRaw(home, day, name, lines, time = 5000) {
  const dir = path.join(home, 'sessions', '2026', '12', day); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, lines.join('\n') + '\n'); fs.utimesSync(file, time, time); return file;
}
const meta = (number, cwd, extra = {}) => JSON.stringify({ type: 'session_meta', payload: { id: id(number), cwd, source: 'cli', ...extra } });
const prompt = text => JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });

test('only Agent Lobby Local sessions are Local, even when config.toml also picks Ollama and Local never takes a slot in the official list', async t => {
  const f = fixture(t), project = path.resolve('/synthetic/local');
  writeRaw(f.home, '05', 'openai.jsonl', [meta(1, project, { model_provider: 'ollama', originator: 'codex_vscode' }), prompt('configured')], 4000);
  writeRaw(f.home, '05', 'ollama.jsonl', [meta(2, project, { model_provider: 'ollama', originator: 'agent-lobby-local' }), prompt('local')]);
  const all = await listCodexSessionsAsync(f.home, [project], 5);
  assert.deepEqual(all.sessions.map(s => [s.id, s.provider]), [[LOCAL_SESSION_PREFIX + id(2), 'local'], [CODEX_SESSION_PREFIX + id(1), 'codex']]);
  const official = await listCodexSessionsAsync(f.home, [project], 1, () => false, false);
  assert.deepEqual(official.sessions.map(s => s.id), [CODEX_SESSION_PREFIX + id(1)]);
});

test('finds the first prompt beyond the 128 KiB session header', async t => {
  const f = fixture(t), project = path.resolve('/synthetic/big');
  writeRaw(f.home, '05', 'a.jsonl', [meta(1, project, { base_instructions: { text: 'x'.repeat(200 * 1024) } }), prompt('late prompt')]);
  assert.deepEqual((await listCodexSessionsAsync(f.home, [project], 15)).sessions.map(s => s.title), ['late prompt']);
});

test('a conversation cached while its folder was closed still gets its title when the folder opens', async t => {
  const f = fixture(t), project = path.resolve('/synthetic/later');
  writeRaw(f.home, '05', 'a.jsonl', [meta(1, project, { base_instructions: { text: 'x'.repeat(200 * 1024) } }), prompt('found later')]);
  assert.deepEqual((await listCodexSessionsAsync(f.home, [path.resolve('/synthetic/elsewhere')], 15)).sessions, []);
  assert.deepEqual((await listCodexSessionsAsync(f.home, [project], 15)).sessions.map(s => s.title), ['found later']);
});

test('a changed file is read again; a rename in the index wins on the next listing', async t => {
  const f = fixture(t), project = path.resolve('/synthetic/change');
  const file = writeRaw(f.home, '05', 'a.jsonl', [meta(1, project), prompt('before')], 5000);
  assert.equal((await listCodexSessionsAsync(f.home, [project], 15)).sessions[0].title, 'before');
  fs.writeFileSync(file, [meta(1, project), prompt('after, longer')].join('\n') + '\n'); fs.utimesSync(file, 6000, 6000);
  assert.equal((await listCodexSessionsAsync(f.home, [project], 15)).sessions[0].title, 'after, longer');
  fs.writeFileSync(path.join(f.home, 'session_index.jsonl'), JSON.stringify({ id: id(1), thread_name: '  ' }) + '\n' + JSON.stringify({ id: id(1), thread_name: 'Named' }));
  assert.equal((await listCodexSessionsAsync(f.home, [project], 15)).sessions[0].title, 'Named');
});

test('ignores malformed headers, ids, relative folders and non-jsonl files', async t => {
  const f = fixture(t), project = path.resolve('/synthetic/bad');
  writeRaw(f.home, '05', 'broken.jsonl', ['{not json', prompt('x')]);
  writeRaw(f.home, '05', 'not-meta.jsonl', [prompt('x')]);
  writeRaw(f.home, '05', 'bad-id.jsonl', [JSON.stringify({ type: 'session_meta', payload: { id: '../../etc', cwd: project, source: 'cli' } }), prompt('x')]);
  writeRaw(f.home, '05', 'relative.jsonl', [meta(2, 'relative/dir'), prompt('x')]);
  writeRaw(f.home, '05', 'notes.txt', [meta(3, project), prompt('x')]);
  fs.mkdirSync(path.join(f.home, 'sessions', 'archive'), { recursive: true });
  writeRaw(f.home, '05', 'empty.jsonl', ['']);
  const result = await listCodexSessionsAsync(f.home, [project], 15);
  assert.deepEqual(result.sessions, []);
  assert.equal(result.partial, false);
});

test('long titles are cut to one line of 80 characters', async t => {
  const f = fixture(t), project = path.resolve('/synthetic/long');
  writeRaw(f.home, '05', 'a.jsonl', [meta(1, project), prompt('line one\n\nline two ' + 'y'.repeat(200))]);
  const [session] = (await listCodexSessionsAsync(f.home, [project], 15)).sessions;
  assert.equal(session.title.length, 80); assert.ok(session.title.startsWith('line one line two y')); assert.ok(session.title.endsWith('…'));
});

test('only the 256 most recently changed files are read; cancellation stops it', async t => {
  const f = fixture(t), project = path.resolve('/synthetic/many');
  for (let n = 1; n <= 260; n += 1) writeRaw(f.home, String(1 + n % 28).padStart(2, '0'), `r-${n}.jsonl`, [meta(n, path.resolve('/synthetic/other')), prompt('p')], 1000 + n);
  const full = await listCodexSessionsAsync(f.home, [project], 15);
  assert.equal(full.partial, false); assert.equal(full.total, 260); assert.equal(full.scanned, 256);
  const stopped = await listCodexSessionsAsync(f.home, [project], 15, () => true);
  assert.deepEqual(stopped.sessions, []); assert.equal(stopped.scanned, 0);
});

test('an old conversation resumed today is found even behind 300 newer conversations', async t => {
  const f = fixture(t), project = path.resolve('/synthetic/resumed'), other = path.resolve('/synthetic/other');
  for (let n = 1; n <= 300; n += 1) writeRaw(f.home, '20', `r-${n}.jsonl`, [meta(n, other), prompt('p')], 2000 + n);
  writeRaw(f.home, '01', 'old.jsonl', [meta(999, project), prompt('resumed today')], 9000);
  const result = await listCodexSessionsAsync(f.home, [project], 15);
  assert.deepEqual(result.sessions.map(s => s.title), ['resumed today']);
});

test('folder comparison follows the platform: case-insensitive only on Windows', async t => {
  const f = fixture(t), project = path.resolve('/synthetic/Case');
  writeRaw(f.home, '05', 'a.jsonl', [meta(1, project.toLowerCase()), prompt('cased')]);
  const found = (await listCodexSessionsAsync(f.home, [project.toUpperCase()], 15)).sessions.length;
  assert.equal(found, process.platform === 'win32' ? 1 : 0);
});

test('a missing Codex folder is an empty, complete listing', async t => {
  const f = fixture(t);
  const result = await listCodexSessionsAsync(path.join(f.home, 'absent'), ['/synthetic/project'], 15);
  assert.deepEqual(result.sessions, []);
  assert.equal(result.partial, false);
});

test('matches a conversation whose folder was opened through a symbolic link', async t => {
  const f = fixture(t), real = path.join(f.home, 'real'), link = path.join(f.home, 'link');
  fs.mkdirSync(real); fs.symlinkSync(real, link, 'junction');
  f.write('01', 1, { cwd: real, prompt: 'by real path' });
  f.write('02', 2, { cwd: link, prompt: 'by link' });
  for (const folder of [real, link]) {
    assert.deepEqual((await listCodexSessionsAsync(f.home, [folder], 15)).sessions.map(s => s.title), ['by link', 'by real path']);
  }
});
