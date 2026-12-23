'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');

const DIAGNOSTIC_KEYS = ['schemaVersion', 'id', 'kind', 'phase', 'stage', 'code', 'observedAt', 'contentCoverage'];
const DIAGNOSTIC_STAGES = ['input', 'scope', 'policy', 'inventory', 'snapshot', 'pending', 'append', 'completion', 'maintenance'];
const DIAGNOSTIC_CODES = [
  'capturePrepared', 'captureRecorded', 'capturePaused', 'captureMaintenance', 'captureGenerationChanged',
  'quotaExceeded', 'invalidPolicy', 'excludedByPolicy', 'resourceOutsideScope', 'inputBudgetExceeded',
  'storagePermissionDenied', 'storageReadOnly', 'storageFull', 'storageInventoryBudget', 'unsafeStorageType',
  'blobIntegrityFailed', 'pendingGenerationChanged', 'invalidPending', 'storageUnavailable',
];

function validDiagnosticEvent(value, kind, filename, now = Date.now()) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== DIAGNOSTIC_KEYS.length
    || Object.keys(value).some(key => !DIAGNOSTIC_KEYS.includes(key))) return false;
  const date = typeof value.observedAt === 'string' ? Date.parse(value.observedAt) : NaN;
  return value.schemaVersion === 2 && value.kind === kind && ['observation', 'completion'].includes(kind)
    && typeof value.id === 'string' && /^[a-f0-9]{32}$/.test(value.id) && ['pre', 'post'].includes(value.phase)
    && DIAGNOSTIC_STAGES.includes(value.stage) && DIAGNOSTIC_CODES.includes(value.code)
    && ['complete', 'limited', 'none', 'unknown'].includes(value.contentCoverage)
    && Number.isFinite(date) && date >= 0 && date <= now + 5 * 60 * 1000 && new Date(date).toISOString() === value.observedAt
    && filename === value.observedAt.replace(/[-:.]/g, '') + '-' + value.id + '.json'
    && (kind !== 'completion' || value.phase === 'post' && value.stage === 'append' && value.code === 'captureRecorded')
    && (value.code !== 'captureRecorded' || value.phase === 'post' && value.stage === 'append')
    && (value.code !== 'capturePrepared' || value.phase === 'pre' && value.stage === 'pending');
}

async function createEvidenceDirectory(base) {
  const directory = path.resolve(base);
  await fs.mkdir(directory, { recursive: true });
  return fs.mkdtemp(path.join(directory, 'run-'));
}

async function exportEvidence(temporary, destination, summary) {
  const copied = [];
  for (const name of ['result.json', 'host.log', 'installation.log', 'package-verification.json', 'runner-failure.json']) {
    try { await fs.copyFile(path.join(temporary, name), path.join(destination, name)); copied.push(name); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const result = { ...summary, evidenceDirectory: destination, runId: path.basename(destination),
    resultFile: copied.includes('result.json') ? 'result.json' : null, files: copied };
  await fs.writeFile(path.join(destination, 'runner.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  return result;
}

function parseArguments(args) {
  const result = { editor: 'code', keep: false };
  const seen = new Set();
  for (let index = 0; index < args.length; index += 1) {
    const name = args[index];
    if (seen.has(name)) throw new Error('Argumento repetido: ' + name);
    seen.add(name);
    if (name === '--keep') result.keep = true;
    else if (['--editor', '--executable', '--cli', '--vsix', '--download-version', '--report-dir', '--source-root'].includes(name)
      && args[index + 1] && !args[index + 1].startsWith('--')) result[name.slice(2)] = args[++index];
    else throw new Error('Argumento inválido: ' + name);
  }
  if (!['code', 'cursor'].includes(result.editor)) throw new Error('Editor deve ser code ou cursor.');
  if (result['download-version'] && (!/^\d+\.\d+\.\d+$/.test(result['download-version'])
    || result.editor !== 'code' || result.executable || result.cli)) {
    throw new Error('--download-version exige versão exata de VS Code e não aceita --executable/--cli.');
  }
  return result;
}

function assertHookNode(version) {
  if (!/^v?\d+\.\d+\.\d+(?:[-+].*)?$/.test(version) || Number(version.replace(/^v/, '').split('.')[0]) < 22) {
    throw new Error('O Node externo do hook deve ser >=22; recebido: ' + version);
  }
}

function hostEnvironment(temporary, workspace, reportPath, base = process.env, hookNode = process.execPath, hookVersion = process.version) {
  assertHookNode(hookVersion);
  if (!path.isAbsolute(hookNode)) throw new Error('O executável Node externo deve ter caminho absoluto.');
  const env = { ...base,
    CLAUDE_CONFIG_DIR: path.join(temporary, 'claude'),
    CODEX_HOME: path.join(temporary, 'codex'),
    LAUNCHER_HOST_REPORT: reportPath,
    LAUNCHER_HOST_WORKSPACE: workspace,
    LAUNCHER_HOST_HOOK_NODE: hookNode,
    LAUNCHER_HOST_HOOK_NODE_VERSION: hookVersion,
  };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'VSCODE_IPC_HOOK_CLI',
    'LAUNCHER_HOST_ARTIFACT_SHA256', 'LAUNCHER_HOST_HOOK_SHA256', 'LAUNCHER_HOST_ARTIFACT_VERSION',
    'LAUNCHER_HOST_EXPECTED_VERSION']) delete env[key];
  return env;
}

async function provisionEditor(options, temporary, download, retryDelay = 5000) {
  if (options['download-version']) {
    const provision = download || require('@vscode/test-electron').downloadAndUnzipVSCode;
    // An exact pin prevents an offline/"stable" fallback from silently changing the target.
    // test-electron retries the archive download, but not the version lookup that precedes it.
    for (let attempt = 1; ; attempt += 1) {
      try { return await provision({ version: options['download-version'], cachePath: path.join(temporary, 'editor'), timeout: 30000 }); }
      catch (error) {
        // Node's connection AggregateError has an empty message; only its code says what happened.
        const reason = error.message || error.code || String(error);
        if (attempt === 3) throw new Error('Editor download failed after 3 attempts: ' + reason, { cause: error });
        console.error('Editor download attempt ' + attempt + ' failed: ' + reason);
        await new Promise(resolve => setTimeout(resolve, retryDelay * attempt));
      }
    }
  }
  if (options.executable) return path.resolve(options.executable);
  if (process.platform !== 'darwin') throw new Error('Informe --executable ou --download-version.');
  const application = options.editor === 'cursor' ? 'Cursor' : 'Visual Studio Code';
  return path.join('/Applications', application + '.app', 'Contents/MacOS', options.editor === 'cursor' ? 'Cursor' : 'Code');
}

function cliScript(executable, platform = process.platform) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  return platform === 'darwin'
    ? paths.resolve(paths.dirname(executable), '../Resources/app/out/cli.js')
    : paths.resolve(paths.dirname(executable), 'resources/app/out/cli.js');
}

function editorFixtureArguments(platform, downloaded) {
  // @vscode/test-electron 3.1.0 runTests defaults (lib/runTest.ts):
  // https://github.com/microsoft/vscode-test/blob/main/lib/runTest.ts
  // Only our disposable, officially downloaded Linux editor fixture receives
  // these testing arguments. Installed editors and personal profiles do not.
  return platform === 'linux' && downloaded === true ? ['--no-sandbox', '--disable-gpu-sandbox'] : [];
}

function run(executable, args, env, { timeout = 120000, cwd, input, signal: cancellation } = {}) {
  return new Promise((resolve, reject) => {
    if (cancellation?.aborted) { reject(new Error('Process cancelled before spawn.')); return; }
    const child = spawn(executable, args, { cwd, env, shell: false, windowsHide: true,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    let cancelled = false;
    let forceTimer;
    const append = data => { output = (output + data.toString()).slice(-128000); };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const stop = () => {
      child.kill('SIGTERM');
      if (forceTimer) return;
      forceTimer = setTimeout(() => child.kill('SIGKILL'), 5000);
      forceTimer.unref();
    };
    const abort = () => { cancelled = true; stop(); };
    cancellation?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeout);
    const clear = () => { clearTimeout(timer); clearTimeout(forceTimer); cancellation?.removeEventListener('abort', abort); };
    child.once('error', error => { clear(); reject(error); });
    child.once('close', (code, signal) => { clear(); resolve({ code, signal, timedOut, cancelled, output }); });
    if (input !== undefined) {
      child.stdin.on('error', error => { if (error.code !== 'EPIPE') { clear(); child.kill(); reject(error); } });
      child.stdin.end(input);
    }
  });
}

// Development windows may survive their Extension Host test (notably Cursor
// on macOS). The atomic report, validated before shutdown, is the completion
// boundary; terminate only the child this runner owns, never editor processes
// discovered by name. Missing/invalid reports, deadlines and external aborts
// remain failures even if an editor exits with code zero.
//
// After the report, the editor usually quits by itself (the multi-window
// driver runs workbench.action.quit). Terminating it in the middle of that
// shutdown makes Electron abort on macOS (SIGABRT), so the runner first waits
// up to exitGraceMs for the editor's own exit and only then sends SIGTERM.
const EXIT_GRACE_MS = 10000;
async function runUntilReport(executable, args, env, { reportFile, validateReport, signal, exitGraceMs = EXIT_GRACE_MS, ...options }) {
  const cancellation = new AbortController();
  const abort = () => cancellation.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  let finished = false;
  let completedReport;
  let reportError;
  let shutdown = 'normal-exit';
  const execution = run(executable, args, env, { ...options, signal: cancellation.signal });
  const monitor = (async () => {
    while (!finished && !cancellation.signal.aborted) {
      try {
        const report = JSON.parse(await fs.readFile(reportFile, 'utf8'));
        validateReport(report);
        completedReport = report;
        // Allow an editor's normal shutdown (including a nonzero exit) to be
        // observed before requesting termination. Without this grace, a report
        // can win the polling race and hide an immediately following exit(7),
        // and a SIGTERM can land in the middle of the editor's own quit.
        let graceTimer;
        try {
          await Promise.race([execution.then(() => undefined, () => undefined),
            new Promise(resolve => { graceTimer = setTimeout(resolve, exitGraceMs); })]);
        } finally { clearTimeout(graceTimer); }
        if (!finished && !signal?.aborted) { shutdown = 'completed-report'; cancellation.abort(); }
        return;
      } catch (error) {
        if (error.code !== 'ENOENT') { reportError = error; cancellation.abort(); return; }
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  })();
  let result;
  try { result = await execution; }
  finally { finished = true; await monitor; signal?.removeEventListener('abort', abort); }
  if (reportError) throw reportError;
  if (!completedReport) { completedReport = JSON.parse(await fs.readFile(reportFile, 'utf8')); validateReport(completedReport); }
  const expectedTermination = shutdown === 'completed-report' && result.cancelled
    && (result.code === 0 || result.signal === 'SIGTERM');
  const cleanExit = result.code === 0 && !result.cancelled;
  if (signal?.aborted || result.timedOut || !(expectedTermination || cleanExit)) {
    throw new Error('Reported host did not finish cleanly: ' + JSON.stringify({ code: result.code, signal: result.signal,
      timedOut: result.timedOut, cancelled: result.cancelled, shutdown }));
  }
  return { ...result, report: completedReport, shutdown };
}

function validateContractReport(report, { scenario, role, sha256, version, vscodeVersion }) {
  if (!report || report.status !== 'passed' || report.artifactSha256 !== sha256 || report.extensionVersion !== version
    || vscodeVersion && report.vscode !== vscodeVersion
    || !Array.isArray(report.checks) || !report.checks.every(check => typeof check === 'string' && check.length > 0)
    || scenario === 'multi-window' && (report.role !== role || report.scenario !== 'two-real-windows'
      || report.checks.length !== (role === 'writer' ? 2 : 3) || role === 'reader' && report.reloadedWindow !== true)) {
    throw new Error('Invalid or failed contract report: ' + role + ' (' + describeReport(report, { sha256, version, vscodeVersion }) + ')');
  }
}

// Synthetic-fixture summary for CI logs: which gate failed and the first lines
// of the host's own error, so a failure is diagnosable without the artifact.
function describeReport(report, { sha256, version, vscodeVersion }) {
  if (!report || typeof report !== 'object') return 'no report';
  const parts = ['status=' + String(report.status)];
  if (report.artifactSha256 !== sha256) parts.push('artifact mismatch');
  if (report.extensionVersion !== version) parts.push('extensionVersion=' + String(report.extensionVersion));
  if (vscodeVersion && report.vscode !== vscodeVersion) parts.push('vscode=' + String(report.vscode));
  if (Array.isArray(report.checks)) parts.push('checks=' + report.checks.length + (report.checks.length ? ' last="' + String(report.checks.at(-1)).slice(0, 120) + '"' : ''));
  if ('reloadedWindow' in report) parts.push('reloadedWindow=' + String(report.reloadedWindow));
  if (typeof report.stage === 'string') parts.push('stage=' + report.stage);
  if (typeof report.error === 'string') parts.push('error=' + report.error.split('\n').slice(0, 2).map(line => line.trim()).join(' | ').slice(0, 400));
  return parts.join('; ');
}

// runUntilReport terminates only the editor process this runner spawned. On
// Windows its Electron helpers (extension host, renderer, crashpad) outlive it
// for a few seconds and keep the downloaded editor and profile files locked, so
// an immediate rm fails with EBUSY after a passing run. Retry with Node's linear
// backoff; if the tree stays locked, report the leftover directory instead of
// turning an already exported result into a failure. Other errors still throw.
const LOCKED_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);
async function removeTemporary(directory, { platform = process.platform, rm = fs.rm, warn = console.warn } = {}) {
  try {
    await rm(directory, { recursive: true, force: true, maxRetries: platform === 'win32' ? 20 : 3, retryDelay: 250 });
    return true;
  } catch (error) {
    if (!LOCKED_CODES.has(error?.code)) throw error;
    warn('Temporary directory still locked after retries (' + error.code + '); left in place: ' + directory);
    return false;
  }
}

module.exports = { parseArguments, assertHookNode, hostEnvironment, provisionEditor, cliScript, editorFixtureArguments, run,
  runUntilReport, validateContractReport, validDiagnosticEvent, createEvidenceDirectory, exportEvidence, removeTemporary };
