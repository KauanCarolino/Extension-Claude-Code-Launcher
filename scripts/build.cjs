'use strict';

// Compilação: `tsc` gera out/ (módulos usados pelos testes e checagem de tipos) e o esbuild junta
// a extensão num arquivo só, dist/extension.js, que é o que o pacote leva. Um arquivo só carrega
// mais rápido na ativação do que dezenas de módulos.
// Uso: `node scripts/build.cjs` (compilação limpa) ou `node scripts/build.cjs --watch` (desenvolvimento).

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
const bundle = {
  entryPoints: [path.join(root, 'src', 'extension.ts')],
  outfile: path.join(root, 'dist', 'extension.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  // O Extension Host do VS Code 1.94 roda Node 20.
  target: 'node20',
  external: ['vscode'],
  sourcemap: watch ? 'linked' : false,
  logLevel: 'warning',
  absWorkingDir: root,
};

// A CLI `orquestra` vai no pacote como um arquivo só, dist/orchestrator/cli.js, para a aba Orquestrador
// funcionar sem clonar o repositório. Ela não tem dependências fora do Node.
const orchestratorDir = path.join(root, 'orchestrator');

/** Textos de cota de `orchestrator/fixtures/quota/<provider>/*.txt`: o pacote não leva a pasta, então vão no bundle. */
function quotaFixtures() {
  const base = path.join(orchestratorDir, 'fixtures', 'quota');
  const out = {};
  for (const provider of ['claude', 'codex']) {
    const dir = path.join(base, provider);
    out[provider] = fs.readdirSync(dir).filter((name) => name.endsWith('.txt')).sort()
      .map((name) => fs.readFileSync(path.join(dir, name), 'utf8').trim()).filter(Boolean);
    if (!out[provider].length) { throw new Error(`nenhuma fixture de cota em ${path.relative(root, dir)}`); }
  }
  return out;
}

/** @returns {import('esbuild').BuildOptions} */
function orchestratorBundle() {
  return {
    entryPoints: [path.join(orchestratorDir, 'src', 'cli.ts')],
    outfile: path.join(root, 'dist', 'orchestrator', 'cli.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    // Sem `node` no PATH, a aba roda a CLI pelo Electron do editor, que no VS Code 1.94 é Node 20.
    target: 'node20',
    // A versão da CLI vai embutida: o pacote não leva orchestrator/package.json, de onde o tsc a lê.
    define: {
      ORQUESTRA_EMBEDDED_QUOTA: JSON.stringify(quotaFixtures()),
      ORQUESTRA_VERSION: JSON.stringify(JSON.parse(fs.readFileSync(path.join(orchestratorDir, 'package.json'), 'utf8')).version),
    },
    sourcemap: false,
    logLevel: 'warning',
    absWorkingDir: root,
  };
}

async function main() {
  // out/ e dist/ contêm só arquivos gerados. Uma compilação limpa não pode empacotar módulos antigos.
  for (const directory of ['out', 'dist']) { fs.rmSync(path.join(root, directory), { recursive: true, force: true }); }
  const esbuild = require('esbuild');
  // Os dois projetos têm raízes TypeScript separadas. O chat reutiliza os formatos de cota da CLI.
  const quota = {
    ...orchestratorBundle(),
    entryPoints: [path.join(orchestratorDir, 'src', 'chat-quota.ts')],
    outfile: path.join(root, 'out', 'chat-quota.js'),
  };
  bundle.define = quota.define;
  bundle.plugins = [{ name: 'chat-quota', setup(build) {
    build.onResolve({ filter: /^\.\/chat-quota$/ }, () => ({ path: quota.entryPoints[0] }));
  } }];
  if (watch) {
    // A saída do tsc vai direto para o terminal: a tarefa do editor reconhece os erros por ela.
    spawn(process.execPath, [tsc, '-watch', '-p', root], { cwd: root, stdio: 'inherit', shell: false });
    const contexts = await Promise.all([esbuild.context(quota), esbuild.context(bundle), esbuild.context(orchestratorBundle())]);
    await Promise.all(contexts.map((context) => context.watch()));
    return;
  }
  const result = spawnSync(process.execPath, [tsc, '-p', root, '--noEmitOnError'], { cwd: root, stdio: 'inherit', shell: false });
  if (result.error) {
    console.error(`Não foi possível executar o compilador: ${result.error.message}`);
  }
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return;
  }
  await Promise.all([esbuild.build(quota), esbuild.build(bundle), esbuild.build(orchestratorBundle())]);
}

main().catch((error) => {
  console.error(`Não foi possível gerar o pacote da extensão: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
