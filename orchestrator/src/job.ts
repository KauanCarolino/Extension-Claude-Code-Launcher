// O job em disco: `.orquestra/jobs/<id>.json`, gravado a cada transição.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { unlinkQuietly, warn } from './debug';
import { orquestraDir } from './project';
import { PROVIDER_IDS, type Attachment, type Job, type JobState, type ProviderId, type ReasonCode } from './types';

export function jobsDir(cwd: string): string {
	return path.join(orquestraDir(cwd), 'jobs');
}

/** Tarefas arquivadas: saem da lista e da aba, e o branch delas fica como está. */
export function archiveDir(cwd: string): string {
	return path.join(jobsDir(cwd), 'archive');
}

export function jobFile(cwd: string, id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid job id: ${id}`);
	return path.join(jobsDir(cwd), `${id}.json`);
}

export function slugify(text: string): string {
	const slug = text
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 40)
		.replace(/-+$/g, '');
	return slug || 'tarefa';
}

export function newJobId(now: Date): string {
	const stamp = now.toISOString().slice(0, 10).replace(/-/g, '');
	return `${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

export interface NewJobInput {
	request: string;
	attachments?: Attachment[];
	baseBranch: string;
	baseCommit: string;
	startBranch?: string;
	prBase?: string;
	preferredProvider: ProviderId;
	now: Date;
}

export function newJob(input: NewJobInput): Job {
	const id = newJobId(input.now);
	const slug = slugify(input.request);
	const at = input.now.toISOString();
	return {
		version: 1,
		id,
		slug,
		request: input.request,
		...(input.attachments?.length ? { attachments: input.attachments } : {}),
		createdAt: at,
		updatedAt: at,
		state: 'planning',
		branch: `orquestra/${id}-${slug}`,
		baseBranch: input.baseBranch,
		baseCommit: input.baseCommit,
		...(input.startBranch ? { startBranch: input.startBranch } : {}),
		...(input.prBase ? { prBase: input.prBase } : {}),
		preferredProvider: input.preferredProvider,
		planConfirmed: false,
		planAttempts: 0,
		steps: [],
		repairCycles: 0,
		quota: {},
		timing: { modelMs: {}, testMs: 0, quotaWaitMs: 0 },
		budget: { inputTokensEstimate: 0, calls: 0 },
		calibrationRecorded: false,
		events: [{ at, state: 'planning', note: 'created' }],
	};
}

/** Escrita atômica: um processo morto no meio nunca deixa um job pela metade. */
export function saveJob(cwd: string, job: Job, now: Date): void {
	job.updatedAt = now.toISOString();
	const file = jobFile(cwd, job.id);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, `${JSON.stringify(job, null, 2)}\n`);
	fs.renameSync(tmp, file);
}

export function loadJob(cwd: string, id: string): Job {
	const file = jobFile(cwd, id);
	if (!fs.existsSync(file)) throw new Error(`Job ${id} not found in .orquestra/jobs`);
	const job = JSON.parse(fs.readFileSync(file, 'utf8')) as Job;
	if (job.version !== 1) throw new Error(`Job ${id} has unknown schema version ${String(job.version)}`);
	return job;
}

export function listJobs(cwd: string): Job[] {
	const dir = jobsDir(cwd);
	if (!fs.existsSync(dir)) return [];
	const jobs: Job[] = [];
	for (const name of fs.readdirSync(dir)) {
		if (!name.endsWith('.json')) continue;
		try {
			jobs.push(loadJob(cwd, name.slice(0, -5)));
		} catch {
			// Um job ilegível não impede listar os outros.
		}
	}
	return jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const STOP_STATES: readonly JobState[] = ['needs_human', 'blocked_quota', 'blocked_test'];

/** Código e passo do motivo de uma parada. */
export interface StopDetail {
	code?: ReasonCode;
	step?: string;
}

/** Muda o estado, grava o evento e mantém a conta de espera de cota separada do tempo de modelo. */
export function transition(job: Job, state: JobState, now: Date, note?: string, detail: StopDetail = {}): void {
	const at = now.toISOString();
	if (job.state === 'blocked_quota' && state !== 'blocked_quota' && job.timing.quotaSince) {
		job.timing.quotaWaitMs += Math.max(0, now.getTime() - Date.parse(job.timing.quotaSince));
		job.timing.quotaSince = undefined;
	}
	if (state === 'blocked_quota' && job.state !== 'blocked_quota') {
		job.timing.quotaSince = at;
	}
	job.state = state;
	const stop = STOP_STATES.includes(state);
	job.reason = stop ? note : undefined;
	job.reasonCode = stop ? detail.code : undefined;
	job.reasonStep = stop ? detail.step : undefined;
	if (state === 'passed' || state === 'pr_open') job.timing.endedAt = at;
	job.events.push(note ? { at, state, note } : { at, state });
}

export interface Lock {
	release(): void;
}

/**
 * O dono do lock ainda roda? Depois de um crash ou de um contêiner reiniciado, o pid pode ter ido para outro
 * programa. No Linux, a linha de comando em /proc diz se ainda é a CLI; nos outros sistemas, vale o pid vivo.
 */
function pidAlive(pid: number): boolean {
	if (pid === process.pid) return true;
	try {
		process.kill(pid, 0);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EPERM') return false;
	}
	try {
		const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
		return /orquestra|orchestrator/i.test(cmdline);
	} catch {
		return true;
	}
}

/** Locks deste processo ainda presos, para o sinal de parada apagar os arquivos antes de sair. */
const held = new Set<string>();

/**
 * Cria `file` já com o conteúdo, de uma vez: um arquivo temporário completo ganha o nome final por `link`, que
 * falha se o nome existe. Quem lê o lock nunca o vê vazio. Sem link (alguns sistemas de arquivos), `wx` e escrita.
 */
function createWithContent(file: string, content: string): boolean {
	const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
	fs.writeFileSync(tmp, content);
	try {
		fs.linkSync(tmp, file);
		return true;
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === 'EEXIST') return false;
		if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EXDEV' && code !== 'ENOSYS') throw err;
		try {
			const fd = fs.openSync(file, 'wx');
			fs.writeSync(fd, content);
			fs.closeSync(fd);
			return true;
		} catch (fallback) {
			if ((fallback as NodeJS.ErrnoException).code === 'EEXIST') return false;
			throw fallback;
		}
	} finally {
		// Um temporário que ficou não atrapalha nenhum lock: só o nome final conta.
		unlinkQuietly(() => fs.unlinkSync(tmp), `removing the temporary lock file ${tmp}`);
	}
}

function readLock(file: string): string | undefined {
	try {
		return fs.readFileSync(file, 'utf8');
	} catch {
		return undefined;
	}
}

function ownerOf(text: string): number | undefined {
	const owner = Number.parseInt(text, 10);
	return Number.isInteger(owner) && owner > 0 ? owner : undefined;
}

/**
 * Lock de arquivo: o conteúdo começa pelo pid do dono. Um lock de processo morto é retomado por quem segura o
 * lock de retomada (`<lock>.takeover`), que confere o conteúdo antes de apagar.
 */
function lockFile(file: string, content: string, busy: (owner: number, text: string) => string): Lock {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	// A última falha ao tirar um lock abandonado: sem ela, desistir diria só "não consegui".
	let lastError: Error | undefined;
	for (let attempt = 0; attempt < 10; attempt++) {
		if (createWithContent(file, content)) {
			held.add(file);
			let released = false;
			return {
				release() {
					if (released) return;
					released = true;
					held.delete(file);
					// Um lock que fica no disco com o pid deste processo prende a tarefa enquanto o pid parecer vivo.
					const failed = unlinkQuietly(() => fs.unlinkSync(file), `releasing the lock ${file}`);
					if (failed) warn(stuckLock(file, failed));
				},
			};
		}
		let text = readLock(file);
		// Vazio: outro processo criou o lock sem `link` e ainda vai escrever o pid. Espera um pouco antes de julgar.
		for (let wait = 0; text === '' && wait < 20; wait++) {
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
			text = readLock(file);
		}
		if (text === undefined) continue;
		const owner = ownerOf(text);
		if (owner && pidAlive(owner)) throw new Error(busy(owner, text));
		// Lock abandonado. Só quem segura `<lock>.takeover` pode apagá-lo, e só se ele ainda tem o conteúdo velho:
		// nenhum lock vivo sai do lugar, e um lock novo não pode surgir enquanto o velho existe (o `link` falha).
		const guard = `${file}.takeover`;
		if (!createWithContent(guard, content)) {
			const guardText = readLock(guard) ?? '';
			const guardOwner = ownerOf(guardText);
			if (guardOwner && pidAlive(guardOwner)) {
				// Outro processo está só limpando o lock abandonado: espera e tenta de novo, sem chamar isso de ocupado.
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
				continue;
			}
			lastError = unlinkQuietly(() => fs.unlinkSync(guard), `removing the abandoned takeover guard ${guard}`) ?? lastError;
			continue;
		}
		if (readLock(file) === text) lastError = unlinkQuietly(() => fs.unlinkSync(file), `removing the abandoned lock ${file}`) ?? lastError;
		const guardLeft = unlinkQuietly(() => fs.unlinkSync(guard), `removing the takeover guard ${guard}`);
		if (guardLeft) {
			// Com o pid deste processo, a guarda faz as próximas tentativas daqui esperarem por ela mesma.
			lastError = guardLeft;
			warn(stuckLock(guard, guardLeft));
		}
	}
	throw new Error(`Could not take the lock ${path.basename(file)}${lastError ? ` (${lastError.message})` : ''}; if no orquestra command is running, delete ${file}`);
}

function stuckLock(file: string, err: Error): string {
	return `could not remove the lock ${file} (${err.message}). If a later command says the job or the repository is busy while no orquestra is running, delete that file.`;
}

/** Impede dois `run`/`resume` na mesma tarefa. */
export function acquireLock(cwd: string, id: string): Lock {
	const file = jobFile(cwd, id).replace(/\.json$/, '.lock');
	return lockFile(file, String(process.pid), (owner) => `Job ${id} is already running in process ${owner}`);
}

const repoLocks = new Map<string, { count: number; lock: Lock }>();

/**
 * Uma tarefa por vez na árvore de trabalho: planejar, testar e executar mexem nela. Duas janelas, ou o terminal
 * e a aba, não disputam a mesma árvore. `file` fica no diretório do git (ver `lockRepository` no runner), fora
 * da árvore. Dentro do mesmo processo o lock é reentrante.
 */
export function acquireRepoLock(file: string, owner: string): Lock {
	const current = repoLocks.get(file);
	if (current) {
		current.count += 1;
	} else {
		const lock = lockFile(file, `${process.pid} ${owner}\n`, (pid, text) => {
			const job = text.trim().replace(/^\d+\s*/, '');
			return `Another orquestra command${job ? ` (${job})` : ''} is using this repository in process ${pid}; wait for it to finish or stop it first (if no orquestra is running, delete ${file})`;
		});
		repoLocks.set(file, { count: 1, lock });
	}
	let released = false;
	return {
		release() {
			if (released) return;
			released = true;
			const entry = repoLocks.get(file);
			if (!entry) return;
			entry.count -= 1;
			if (entry.count <= 0) {
				repoLocks.delete(file);
				entry.lock.release();
			}
		},
	};
}

/** Apaga os arquivos de lock deste processo. Só para a saída por sinal, quando os `finally` não rodam. */
export function releaseHeldLocks(): void {
	for (const file of held) {
		const failed = unlinkQuietly(() => fs.unlinkSync(file), `releasing the lock ${file} on exit`);
		if (failed) warn(stuckLock(file, failed));
	}
	held.clear();
	repoLocks.clear();
}

/** `locked`: quem chama já tem o lock da tarefa (ver `closeJob` no runner, que tira a worktree antes). */
interface HeldLock {
	locked?: boolean;
}

/** Apaga uma tarefa que ainda não editou nada: sem plano confirmado, nenhum branch foi criado. */
export function dropJob(cwd: string, id: string, opts: HeldLock = {}): void {
	const lock = opts.locked ? undefined : acquireLock(cwd, id);
	try {
		const job = loadJob(cwd, id);
		if (job.planConfirmed) {
			throw new Error(`Job ${id} already started editing on ${job.branch}; it cannot be dropped. Archive it with \`orquestra archive ${id}\`, which keeps the branch.`);
		}
		fs.rmSync(jobFile(cwd, id), { force: true });
		fs.rmSync(path.join(jobsDir(cwd), `${id}.runs`), { recursive: true, force: true });
	} finally {
		lock?.release();
	}
}

/** Tira a tarefa da lista sem apagar nada: o JSON e os logs vão para `jobs/archive/`, e o branch não muda. */
export function archiveJob(cwd: string, id: string, opts: HeldLock = {}): Job {
	const lock = opts.locked ? undefined : acquireLock(cwd, id);
	try {
		const job = loadJob(cwd, id);
		const dir = archiveDir(cwd);
		fs.mkdirSync(dir, { recursive: true });
		if (fs.existsSync(path.join(dir, `${id}.json`))) throw new Error(`Job ${id} is already in .orquestra/jobs/archive`);
		const runs = path.join(jobsDir(cwd), `${id}.runs`);
		if (fs.existsSync(runs)) fs.renameSync(runs, path.join(dir, `${id}.runs`));
		fs.renameSync(jobFile(cwd, id), path.join(dir, `${id}.json`));
		return job;
	} finally {
		lock?.release();
	}
}

/** Uma retomada pode sondar cotas sem horário e usar as que já venceram. */
export function releaseQuotaBlocks(job: Job, now: Date): void {
	for (const id of PROVIDER_IDS) {
		const block = job.quota[id];
		if (!block) continue;
		const reset = Date.parse(block.resetsAt ?? '');
		if (!Number.isFinite(reset) || reset <= now.getTime()) delete job.quota[id];
	}
}

/** Primeira cota com horário conhecido, quando a tarefa está pausada por cota. */
export function resumeAt(job: Job): Date | undefined {
	if (job.state !== 'blocked_quota') return undefined;
	const times = Object.values(job.quota).map((q) => (q?.resetsAt ? Date.parse(q.resetsAt) : NaN)).filter((t) => Number.isFinite(t));
	return times.length ? new Date(Math.min(...times)) : undefined;
}

export function wallMs(job: Job, now: Date): number {
	const end = job.timing.endedAt ? Date.parse(job.timing.endedAt) : now.getTime();
	return Math.max(0, end - Date.parse(job.createdAt));
}

export function quotaWaitMs(job: Job, now: Date): number {
	const open = job.timing.quotaSince ? Math.max(0, now.getTime() - Date.parse(job.timing.quotaSince)) : 0;
	return job.timing.quotaWaitMs + open;
}
