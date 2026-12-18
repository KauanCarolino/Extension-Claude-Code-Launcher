// Caminhos que a máquina de desenvolvimento não percorre sozinha:
// - Windows: `process.platform` é trocado por `win32`, e o `cmd.exe` (ComSpec) e o `taskkill` viram scripts
//   falsos que só gravam os argumentos recebidos. Assim confere-se a linha exata que iria para o Windows.
// - Terminal de verdade: a pergunta "Start editing with this plan? [y/N]" roda num pty criado pelo `script`.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { killTree, resolveOnPath, runFile } from '../src/proc';
import type { Job } from '../src/types';
import { bugRepo, CLI, cleanEnv, fakeBin, git, runCli } from './helpers';

const posix = process.platform !== 'win32';
const tmp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), `orquestra-${prefix}-`));

/** Script falso que grava cada argumento numa linha (JSON) e sai com 0. */
function recorder(dir: string, name: string): { file: string; log: string } {
	const log = path.join(dir, `${name}.log`);
	const file = path.join(dir, name);
	fs.writeFileSync(file, `#!${process.execPath}\nrequire('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`, { mode: 0o755 });
	return { file, log };
}

/** Roda `fn` com `process.platform === 'win32'` e devolve a plataforma real no fim, mesmo com erro. */
async function asWindows<T>(env: Record<string, string>, fn: () => Promise<T>): Promise<T> {
	const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
	const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
	Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
	Object.assign(process.env, env);
	try {
		return await fn();
	} finally {
		Object.defineProperty(process, 'platform', platform);
		for (const [k, v] of Object.entries(saved)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	}
}

async function until<T>(fn: () => T | undefined, what: string, timeoutMs = 10_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const v = fn();
		if (v !== undefined) return v;
		if (Date.now() > deadline) throw new Error(`timeout: ${what}`);
		await new Promise((r) => setTimeout(r, 50));
	}
}

test('windows: a .cmd goes through cmd.exe as one quoted line, so arguments with spaces, quotes and & survive', { skip: !posix && 'simulated on POSIX; on Windows the real cmd.exe tests run' }, async () => {
	const dir = tmp('win');
	const cmd = recorder(dir, 'cmd-fake');
	const r = await asWindows({ ComSpec: cmd.file }, () =>
		runFile('C:\\Program Files\\Claude\\claude.cmd', ['-p', 'a b', 'say "hi"', 'x&y', ''], { cwd: dir, timeoutMs: 10_000 }));

	assert.equal(r.exitCode, 0, r.stderr);
	const [args] = fs.readFileSync(cmd.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
	assert.deepEqual(args.slice(0, 3), ['/d', '/s', '/c'], '/d skips AutoRun, /s keeps the outer quotes rule simple');
	assert.equal(args.length, 4, 'the whole command is a single argument');
	assert.equal(args[3], '""C:\\Program Files\\Claude\\claude.cmd" -p "a b" "say ""hi""" "x&y" """');
});

test('windows: an .exe runs directly, never through cmd.exe', { skip: !posix && 'simulated on POSIX' }, async () => {
	const dir = tmp('win');
	const cmd = recorder(dir, 'cmd-fake');
	const exe = recorder(dir, 'tool.exe');
	const r = await asWindows({ ComSpec: cmd.file }, () => runFile(exe.file, ['a b', 'x&y'], { cwd: dir, timeoutMs: 10_000 }));

	assert.equal(r.exitCode, 0, r.stderr);
	assert.equal(fs.existsSync(cmd.log), false, 'cmd.exe is not involved');
	assert.deepEqual(JSON.parse(fs.readFileSync(exe.log, 'utf8').trim()), ['a b', 'x&y']);
});

test('windows: stopping kills the whole tree with taskkill /T /F', { skip: !posix && 'simulated on POSIX' }, async () => {
	const dir = tmp('win');
	const taskkill = recorder(dir, 'taskkill');
	await asWindows({ PATH: `${dir}${path.delimiter}${process.env.PATH ?? ''}` }, async () => {
		killTree(4242);
		await until(() => (fs.existsSync(taskkill.log) ? true : undefined), 'taskkill call');
	});
	assert.deepEqual(JSON.parse(fs.readFileSync(taskkill.log, 'utf8').trim()), ['/pid', '4242', '/T', '/F']);
	assert.doesNotThrow(() => killTree(undefined), 'no pid, nothing to kill');
});

test('windows: PATH lookup tries only what spawn can run (.exe, .cmd, .bat, .com), never .js or .ps1', { skip: !posix && 'simulated on POSIX' }, async () => {
	const dir = tmp('win');
	for (const name of ['only-js.js', 'only-ps.ps1', 'tool.cmd', 'both.exe', 'both.cmd', 'explicit.ps1']) fs.writeFileSync(path.join(dir, name), '');
	await asWindows({}, async () => {
		assert.equal(resolveOnPath('tool', dir), path.join(dir, 'tool.cmd'));
		assert.equal(resolveOnPath('both', dir), path.join(dir, 'both.exe'), '.exe comes first');
		assert.equal(resolveOnPath('only-js', dir), undefined);
		assert.equal(resolveOnPath('only-ps', dir), undefined);
		assert.equal(resolveOnPath('explicit.ps1', dir), path.join(dir, 'explicit.ps1'), 'a name with an extension is taken as written');
	});
});

// ---------------------------------------------------------------- terminal de verdade

const hasScript = process.platform === 'linux' && spawnSync('script', ['--version'], { encoding: 'utf8' }).status === 0;
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** `orquestra run` num pty: espera a pergunta, responde e devolve a saída inteira. */
function runInTerminal(cwd: string, request: string, answer: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; output: string }> {
	return new Promise((resolve) => {
		const command = [process.execPath, CLI, 'run', request].map(shq).join(' ');
		const child = spawn('script', ['-qefc', command, '/dev/null'], { cwd, env });
		let output = '';
		let answered = false;
		const onData = (b: Buffer) => {
			output += b.toString('utf8');
			if (!answered && output.includes('Start editing with this plan? [y/N]')) {
				answered = true;
				child.stdin.write(`${answer}\r`);
			}
		};
		child.stdout.on('data', onData);
		child.stderr.on('data', onData);
		const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
		child.on('close', (code) => {
			clearTimeout(timer);
			resolve({ code, output });
		});
	});
}

function terminalEnv(cwd: string): NodeJS.ProcessEnv {
	return cleanEnv({ ORQUESTRA_CLAUDE_BIN: fakeBin('claude'), ORQUESTRA_HOME: path.join(cwd, '..', `${path.basename(cwd)}-home`) });
}

test('terminal: answering y to the plan question edits, commits and tests', { skip: !hasScript && 'needs util-linux script (Linux)' }, async () => {
	const cwd = bugRepo('node --test');
	const env = terminalEnv(cwd);

	const r = await runInTerminal(cwd, 'fix add', 'y', env);

	assert.equal(r.code, 0, r.output);
	assert.match(r.output, /Goal: add\(\) returns the sum/, 'the plan is shown before the question');
	const [job] = JSON.parse((await runCli(cwd, ['list', '--json'], env)).stdout) as Job[];
	assert.equal(job.state, 'passed');
	assert.equal(job.planConfirmed, true);
	assert.equal(git(cwd, 'log', '-1', '--format=%s'), 'Fix add in math.js');
});

test('terminal: any answer other than y keeps the plan and edits nothing', { skip: !hasScript && 'needs util-linux script (Linux)' }, async () => {
	for (const answer of ['n', '', 'yep']) {
		const cwd = bugRepo('node --test');
		const env = terminalEnv(cwd);

		const r = await runInTerminal(cwd, 'fix add', answer, env);

		assert.match(r.output, /Start editing with this plan\? \[y\/N\]/, 'the question was asked: this is the terminal path, not the no-TTY default');
		assert.match(r.output, /Plan saved\. Nothing was edited\./, `answer ${JSON.stringify(answer)}: ${r.output}`);
		const [job] = JSON.parse((await runCli(cwd, ['list', '--json'], env)).stdout) as Job[];
		assert.equal(job.state, 'planning');
		assert.equal(job.planConfirmed, false);
		assert.equal(git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
		assert.equal(fs.readFileSync(path.join(cwd, 'math.js'), 'utf8'), 'exports.add = (a, b) => a - b;\n');
	}
});
