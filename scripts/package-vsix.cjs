'use strict';

const { spawnSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const hasOutput = args.some((arg) => arg === '-o' || arg === '--out' || arg.startsWith('--out='));
if (!hasOutput) {
  const directory = path.join(root, '.builds-vsix', 'orch');
  mkdirSync(directory, { recursive: true });
  const { name, version } = require(path.join(root, 'package.json'));
  args.push('--out', path.join(directory, `${name}-${version}-orch.vsix`));
}

const vsce = path.join(root, 'node_modules', '@vscode', 'vsce', 'vsce');
const result = spawnSync(process.execPath, [vsce, 'package', ...args], { cwd: root, stdio: 'inherit' });
if (result.error) { throw result.error; }
process.exitCode = result.status ?? 1;
