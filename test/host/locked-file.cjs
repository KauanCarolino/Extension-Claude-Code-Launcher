'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const vscode = require('vscode');

/** Keeps the system from moving `file` to the trash while it stays readable; returns how to release it. */
async function hold(file) {
  if (process.platform !== 'win32') {
    await fs.chmod(path.dirname(file), 0o555);
    return () => fs.chmod(path.dirname(file), 0o755);
  }
  // Another program with the file open and no delete sharing, as an Office app or an antivirus does.
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$f = [IO.File]::Open($env:LAUNCHER_HOST_LOCKED, 'Open', 'Read', 'ReadWrite'); [Console]::Out.WriteLine('ready'); [void][Console]::In.ReadLine(); $f.Close()"],
  { env: { ...process.env, LAUNCHER_HOST_LOCKED: file }, windowsHide: true });
  const closed = new Promise(resolve => child.once('close', resolve));
  let output = '';
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout: arquivo preso. ' + output)), 30000);
      const read = data => { output += data; if (/ready/.test(output)) { clearTimeout(timer); resolve(); } };
      child.stdout.on('data', read); child.stderr.on('data', read);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', () => { clearTimeout(timer); reject(new Error('O processo que prende o arquivo terminou antes: ' + output)); });
    });
  } catch (error) { child.kill(); throw error; }
  return async () => { child.stdin.end('\n'); await closed; };
}

exports.verifyLockedFile = async (workspace, checks) => {
  const history = path.join(workspace, '.claude/launcher-changes'); const id = 'host-locked';
  const state = async () => JSON.parse(await fs.readFile(path.join(history, 'review-state.v1.json'), 'utf8'));
  const file = path.join(workspace, 'locked', 'created.txt');
  await fs.mkdir(path.dirname(file)); await fs.writeFile(file, 'locked\n');
  await fs.appendFile(path.join(history, 'log.jsonl'), JSON.stringify({ id, file, time: new Date().toISOString(), tool: 'Write', session: 'host-fixture', toolUseId: id, transcript: null, reason: null,
    before: { exists: false, text: null, large: false }, after: { exists: true, text: 'locked\n', large: false } }) + '\n');
  await vscode.commands.executeCommand('claude-code-launcher.refreshChanges');
  const uri = vscode.Uri.file(file);
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  const reject = async done => {
    // Not awaited: the notice of a blocked reject may stay open.
    void vscode.commands.executeCommand('claude-code-launcher.rejectAllChanges', uri.toString());
    const deadline = Date.now() + 15000; let operations = [];
    while (Date.now() < deadline) {
      const current = await state();
      operations = Object.values(current.operations).filter(operation => operation.ids.includes(id));
      if (done(operations, current)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('Recusa com arquivo preso: ' + JSON.stringify(operations.map(({ stage, reason }) => ({ stage, reason }))));
  };
  const release = await hold(file);
  try {
    await reject(operations => operations.some(operation => operation.stage === 'blocked' && operation.reason === 'trashUnavailable'));
    assert.equal(await fs.readFile(file, 'utf8'), 'locked\n');
    assert.equal((await state()).statuses[id], undefined);
  } finally { await release(); }
  await reject((_, current) => current.statuses[id] === 'rejected');
  await assert.rejects(fs.access(file), { code: 'ENOENT' });
  checks.push('a file the system cannot move to the trash is kept with the trash reason, and rejecting again after the release works');
};
