'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseCodexServers, loadCodexMcp } = require('../out/codex-mcp.js');

const CONFIG = [
  'model = "x"',
  '[mcp_servers.docs]',
  'command = "npx"',
  'args = [',
  '  "-y", # pacote',
  "  'server[1]',",
  '  "--token=abc#frag",',
  ']',
  '[mcp_servers.docs.env]',
  'command = "não é do servidor"',
  '[mcp_servers."my server"] # comentário',
  'url = "https://mcp.example.com/mcp?token=secret"',
  'enabled = false',
  '[projects.\'c:\\x\']',
  'command = "fora"',
  '[mcp_servers.empty]',
].join('\r\n');

test('Codex servers are read from their tables only, with multi-line arrays and quoted names', () => {
  const servers = parseCodexServers(CONFIG);
  assert.deepEqual(servers.map(s => [s.name, s.line, s.command, s.url, s.enabled]), [
    ['docs', 1, 'npx', undefined, true],
    ['my server', 10, undefined, 'https://mcp.example.com/mcp?token=secret', false],
    ['empty', 15, undefined, undefined, true],
  ]);
  assert.deepEqual(servers[0].args, ['-y', 'server[1]', '--token=abc#frag']);
});

test('commented arguments in a multi-line array are not read', () => {
  const [server] = parseCodexServers(['[mcp_servers.a]', 'args = [', '  # "--old", don\'t', '  "-y", # "x]"', "  'a#b',", ']', 'command = "npx"'].join('\n'));
  assert.deepEqual([server.args, server.command], [['-y', 'a#b'], 'npx']);
});

test('Codex servers become read-only MCP rows, with secrets hidden and a missing file ignored', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-codex-mcp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.toml');
  fs.writeFileSync(file, CONFIG);
  const rows = await loadCodexMcp(file, 'codexGlobal');
  assert.deepEqual(rows.map(r => [r.id, r.transport, r.state, r.canToggle]), [
    ['codexGlobal:docs', 'stdio', 'active', false],
    ['codexGlobal:my server', 'http', 'disabled', false],
    ['codexGlobal:empty', 'stdio', 'broken', false],
  ]);
  assert.doesNotMatch(rows.map(r => r.target).join(' '), /secret|abc/);
  assert.match(rows[1].note, /enabled = false/);
  assert.deepEqual(await loadCodexMcp(path.join(dir, 'missing.toml'), 'codex'), []);
});
