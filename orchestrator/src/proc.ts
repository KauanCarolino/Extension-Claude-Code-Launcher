// Processos externos: argumentos em lista, texto longo pelo stdin, timeout que mata a árvore inteira.
import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { debug, errorCode } from './debug';

export interface ProcResult {
	exitCode: number | null;
	timedOut: boolean;
	stdout: string;
	stderr: string;
	durationMs: number;
	/** Não conseguiu iniciar (binário ausente, permissão). */
	spawnError?: string;
}

export interface ProcOptions {
	cwd: string;
	timeoutMs: number;
	input?: string;
	env?: NodeJS.ProcessEnv;
	/** Cada linha do stdout assim que ela chega, para mostrar o andamento. A saída inteira continua no resultado. */
	onStdoutLine?: (line: string) => void;
}

/** Linhas maiores que isso não viram andamento: um evento enorme é transcrição, não progresso. */
const MAX_LINE = 64 * 1024;

/** Junta pedaços do stdout em linhas inteiras. Um erro no ouvinte nunca derruba o processo. */
export function lineSplitter(onLine: (line: string) => void) {
	// Um caractere de vários bytes pode chegar partido entre dois pedaços.
	const decoder = new StringDecoder('utf8');
	let pending = '';
	let skipping = false;
	const emit = (line: string) => {
		try {
			onLine(line.replace(/\r$/, ''));
		} catch {
			// O andamento é só para a tela.
		}
	};
	return {
		push(b: Buffer) {
			pending += decoder.write(b);
			let at = pending.indexOf('\n');
			while (at >= 0) {
				const line = pending.slice(0, at);
				pending = pending.slice(at + 1);
				if (!skipping && line.length <= MAX_LINE) emit(line);
				skipping = false;
				at = pending.indexOf('\n');
			}
			if (pending.length > MAX_LINE) {
				pending = '';
				skipping = true;
			}
		},
		flush() {
			pending += decoder.end();
			if (pending && !skipping) emit(pending);
			pending = '';
		},
	};
}

const MAX_CAPTURE = 4 * 1024 * 1024;
/** Espera pela saída que ainda está nos pipes depois que o processo principal saiu. */
const EXIT_GRACE_MS = 2000;

/** Processos ainda vivos. Cada um tem o próprio grupo, então um sinal na CLI não chega neles sozinho. */
const active = new Set<number>();
/** Grupos cujo processo principal já saiu, mas que ainda podem ter filhos segurando os pipes. Só o grupo é morto. */
const exitedGroups = new Set<number>();

/** Mata a árvore de cada processo filho ainda vivo. Usada quando a CLI recebe SIGINT ou SIGTERM. */
export function killActiveChildren(): void {
	for (const pid of active) killTree(pid);
	active.clear();
	if (process.platform !== 'win32') {
		for (const pgid of exitedGroups) {
			try {
				process.kill(-pgid, 'SIGKILL');
			} catch (err) {
				// ESRCH: o grupo já tinha acabado, o caso comum.
				debug(`killing process group ${pgid}`, err);
			}
		}
	}
	exitedGroups.clear();
}

export function killTree(pid: number | undefined): void {
	if (!pid) return;
	if (process.platform === 'win32') {
		execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
		return;
	}
	try {
		process.kill(-pid, 'SIGKILL');
	} catch (groupErr) {
		debug(`killing process group ${pid}`, groupErr);
		try {
			process.kill(pid, 'SIGKILL');
		} catch (err) {
			// ESRCH: o processo já tinha saído.
			debug(`killing process ${pid}`, err);
		}
	}
}

/**
 * Aspas para uma linha do cmd.exe. Só usada com `.cmd`/`.bat`, que o Windows não executa direto.
 * As aspas não impedem `%VAR%` de virar o valor da variável, que pode até trazer uma aspa e abrir outro comando:
 * `%cd:~,%` vale sempre vazio e, antes de cada `%`, impede que ele abra um nome.
 */
export function quoteForCmd(arg: string): string {
	if (arg === '') return '""';
	if (!/[\s"&|<>^(),;=!%]/.test(arg)) return arg;
	return `"${arg.replace(/"/g, '""').replace(/%/g, '%%cd:~,%')}"`;
}

function collector() {
	const chunks: string[] = [];
	// Um caractere de vários bytes pode chegar partido entre dois pedaços: o decoder segura o começo dele.
	const decoder = new StringDecoder('utf8');
	let size = 0;
	let trimmed = false;
	return {
		push(b: Buffer) {
			chunks.push(decoder.write(b));
			size += b.length;
			// Guarda só o fim de saídas enormes.
			while (size > MAX_CAPTURE && chunks.length > 1) {
				size -= Buffer.byteLength(chunks.shift() as string);
				trimmed = true;
			}
		},
		text: () => {
			const all = chunks.join('') + decoder.end();
			// Cortado o começo, a primeira linha é um pedaço (de um evento, de um arquivo lido): ela sai.
			if (!trimmed) return all;
			const nl = all.indexOf('\n');
			return nl >= 0 ? all.slice(nl + 1) : '';
		},
	};
}

function run(command: string, args: string[], opts: ProcOptions, extra: { shell?: boolean; verbatim?: boolean }): Promise<ProcResult> {
	const started = Date.now();
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			cwd: opts.cwd,
			env: opts.env ?? process.env,
			windowsHide: true,
			shell: extra.shell,
			windowsVerbatimArguments: extra.verbatim,
			detached: process.platform !== 'win32',
			stdio: ['pipe', 'pipe', 'pipe'],
		});
		if (child.pid) active.add(child.pid);
		const out = collector();
		const err = collector();
		const lines = opts.onStdoutLine ? lineSplitter(opts.onStdoutLine) : undefined;
		child.stdout?.on('data', out.push);
		if (lines) child.stdout?.on('data', lines.push);
		child.stderr?.on('data', err.push);
		child.stdin?.on('error', () => {});
		child.stdin?.end(opts.input ?? '');
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			killTree(child.pid);
			// Quem saiu do grupo (uma sessão nova, um neto que o taskkill não alcança) seguraria os pipes para sempre.
			setTimeout(() => finish(null), EXIT_GRACE_MS).unref();
		}, opts.timeoutMs);
		let settled = false;
		const finish = (exitCode: number | null, spawnError?: string) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (child.pid) {
				active.delete(child.pid);
				exitedGroups.delete(child.pid);
			}
			// Os pipes que alguém ainda segura manteriam a CLI viva depois do fim.
			child.stdout?.destroy();
			child.stderr?.destroy();
			lines?.flush();
			resolve({ exitCode: timedOut ? null : exitCode, timedOut, stdout: out.text(), stderr: err.text(), durationMs: Date.now() - started, spawnError });
		};
		child.on('error', (e) => finish(null, e.message));
		child.on('close', (code) => finish(code));
		// Um processo em segundo plano que herdou os pipes atrasaria o 'close' até o timeout. Saído o principal,
		// sobra um pouco de tempo para a saída chegar; depois, o grupo é encerrado e vale o código de saída.
		child.on('exit', (code) => {
			if (timedOut) return;
			clearTimeout(timer);
			// Saiu: o pid sozinho não entra mais no "parar tudo", que poderia matar quem herdou o número; o grupo, sim.
			if (child.pid) {
				active.delete(child.pid);
				exitedGroups.add(child.pid);
			}
			setTimeout(() => {
				if (settled) return;
				// O principal já saiu: só o grupo dele, nunca o pid sozinho, que o sistema pode ter dado a outro programa.
				if (child.pid && process.platform !== 'win32') {
					try {
						process.kill(-child.pid, 'SIGKILL');
					} catch (err) {
						// ESRCH: ninguém do grupo sobrou segurando os pipes.
						debug(`killing what process group ${child.pid} left behind`, err);
					}
				}
				finish(code);
			}, EXIT_GRACE_MS).unref();
		});
	});
}

/** Executa um binário com argumentos em lista. `.cmd`/`.bat` passam pelo cmd.exe com aspas controladas. */
export function runFile(file: string, args: string[], opts: ProcOptions): Promise<ProcResult> {
	if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
		const line = [file, ...args].map(quoteForCmd).join(' ');
		return run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], opts, { verbatim: true });
	}
	return run(file, args, opts, {});
}

/** Comando do projeto: string vai pelo shell do sistema (como `npm test` precisa), lista roda direto. */
export function runProjectCommand(cmd: string | string[], opts: ProcOptions): Promise<ProcResult> {
	if (Array.isArray(cmd)) {
		const [file, ...args] = cmd;
		return runFile(resolveOnPath(file) ?? file, args, opts);
	}
	return run(cmd, [], opts, { shell: true });
}

/** Procura no PATH respeitando o PATHEXT do Windows. Caminho com barra é usado como veio. */
export function resolveOnPath(name: string, envPath = process.env.PATH ?? ''): string | undefined {
	if (name.includes('/') || name.includes('\\')) return fs.existsSync(name) ? name : undefined;
	// Só o que o spawn sabe executar: um `.js` ou `.ps1` no PATHEXT abriria outro interpretador.
	const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', '.com'] : [''];
	for (const dir of envPath.split(path.delimiter).filter(Boolean)) {
		for (const ext of process.platform === 'win32' && path.extname(name) ? [''] : exts) {
			const candidate = path.join(dir, name + ext.toLowerCase());
			try {
				if (fs.statSync(candidate).isFile()) return candidate;
			} catch (err) {
				// Ausente é o normal numa busca no PATH; só o resto (permissão, laço de links) vale registrar.
				if (!['ENOENT', 'ENOTDIR'].includes(errorCode(err) ?? '')) debug(`looking up ${candidate} on PATH`, err);
			}
		}
	}
	return undefined;
}
