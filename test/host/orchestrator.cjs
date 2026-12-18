'use strict';

// Aba Orquestrador no editor de verdade, a partir do VSIX instalado: a CLI vai no pacote no caminho que a
// aba procura e roda pelo próprio Electron do editor (ELECTRON_RUN_AS_NODE), que é o caminho da aba quando
// não há `node` no PATH. Um job inteiro roda com o `claude` falso dos testes: nenhum modelo, login ou
// serviço pago, e o Codex e o gh apontam para caminhos que não existem.

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');
const { run } = require('../../scripts/host-tooling.cjs');

const ROOT = path.resolve(__dirname, '../..');

async function git(cwd, args, env) {
  const r = await run('git', args, env, { cwd, timeout: 20000 });
  assert.equal(r.code, 0, 'git ' + args.join(' ') + ': ' + r.output);
  return r.output.trim();
}

/** `claude` falso, executado pelo Node externo do runner: só a CLI do orquestrador roda pelo Electron. */
async function fakeClaude(directory, node) {
  await fs.copyFile(path.join(ROOT, 'orchestrator/test-bin/fake-claude.js'), path.join(directory, 'fake-claude.js'));
  if (process.platform === 'win32') {
    const shim = path.join(directory, 'claude.cmd');
    await fs.writeFile(shim, '@"' + node + '" "%~dp0fake-claude.js" %*\r\n');
    return shim;
  }
  const shim = path.join(directory, 'claude');
  await fs.writeFile(shim, '#!/bin/sh\nexec "' + node + '" "$(dirname "$0")/fake-claude.js" "$@"\n', { mode: 0o755 });
  return shim;
}

exports.verifyOrchestrator = async (extension, checks) => {
  await vscode.commands.executeCommand('claude-code-launcher.showOrchestra');
  checks.push('Orchestrator tab command opens the launcher view');

  const cli = path.join(extension.extensionPath, 'dist/orchestrator/cli.js');
  await fs.access(cli);
  const node = process.env.LAUNCHER_HOST_HOOK_NODE;
  assert(node && path.isAbsolute(node), 'O runner deve fornecer Node externo com caminho absoluto.');

  const temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'launcher-host-orq-')));
  try {
    const repo = path.join(temporary, 'repo');
    const bin = path.join(temporary, 'bin');
    await fs.mkdir(repo);
    await fs.mkdir(bin);
    const missing = path.join(temporary, 'no-such-binary');
    const env = {
      ...process.env, ELECTRON_RUN_AS_NODE: '1', ORQUESTRA_CLAUDE_BIN: await fakeClaude(bin, node),
      ORQUESTRA_CODEX_BIN: missing, ORQUESTRA_GH_BIN: missing, ORQUESTRA_HOME: path.join(temporary, 'home'),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(temporary, 'gitconfig'),
    };
    for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'CLAUDECODE', 'NODE_OPTIONS']) delete env[key];
    await fs.writeFile(env.GIT_CONFIG_GLOBAL, '[user]\n\tname = Host\n\temail = host@example.invalid\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n');

    await git(repo, ['init', '--quiet'], env);
    await fs.writeFile(path.join(repo, 'math.js'), 'exports.add = (a, b) => a - b;\n');
    await fs.writeFile(path.join(repo, 'math.test.js'),
      "const test = require('node:test');\nconst assert = require('node:assert');\nconst { add } = require('./math');\ntest('add', () => assert.equal(add(2, 3), 5));\n");
    await fs.mkdir(path.join(repo, '.orquestra'));
    // O teste do projeto roda pelo Node externo: o que está à prova aqui é a CLI no Electron, não o teste.
    await fs.writeFile(path.join(repo, '.orquestra/project.json'), JSON.stringify({ test: [node, '--test'], baseBranch: 'main' }));
    await git(repo, ['add', '-A'], env);
    await git(repo, ['commit', '--quiet', '-m', 'init with a bug'], env);

    // process.execPath no Extension Host é o executável do editor; com ELECTRON_RUN_AS_NODE ele vira Node.
    const orquestra = (args, input) => run(process.execPath, [cli, ...args], env, { cwd: repo, timeout: 60000, input });
    const help = await orquestra(['help']);
    assert.equal(help.code, 0, help.output);
    assert.match(help.output, /orquestra plan/);

    const providers = await orquestra(['providers', '--json']);
    const status = JSON.parse(providers.output.trim().split(/\r?\n/).pop());
    assert.deepEqual(status.providers.map(p => [p.id, p.ok]), [['claude', true], ['codex', false]], providers.output);

    const plan = await orquestra(['plan', '--stdin', '--provider', 'claude'], 'fix add so the test passes');
    assert.equal(plan.code, 0, plan.output);
    const jobs = JSON.parse((await orquestra(['list', '--json'])).output);
    assert.equal(jobs.length, 1);
    const resumed = await orquestra(['resume', jobs[0].id, '--yes']);
    assert.equal(resumed.code, 0, resumed.output);
    const job = JSON.parse((await orquestra(['status', jobs[0].id, '--json'])).output);
    assert.equal(job.state, 'passed', job.reason);
    assert.equal(job.lastTest.passed, true);
    assert.equal(await git(repo, ['log', '-1', '--format=%s'], env), 'Fix add in math.js');
    checks.push('installed VSIX orquestra CLI on the editor Electron (' + process.versions.node + ') → plan → run → green test');
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
};
