// O dono do fluxo. Os modelos só executam o passo que ele entrega; quem commita e testa é ele.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildPacket, CAPS, MAX_REVIEW_PROBLEMS } from './budget';
import { calibrationFile, loadCalibration, recordOutcome, recordTurns, saveCalibration, type Calibration } from './calibrate';
import * as g from './git';
import { acquireLock, acquireRepoLock, archiveJob, dropJob, jobsDir, loadJob, newJob, saveJob, transition, type Lock, type StopDetail } from './job';
import { parsePlannerReply, parseReviewReply } from './plan';
import type { Publisher } from './pr';
import { commandLabel, isAllowed, isDenied } from './project';
import { choosePath, MAX_TURNS, otherProvider, pickProvider, stepExtraTurns, stepTurns } from './router';
import { firstTextLine } from './text';
import { resolveAttachments } from './attach';
import { parseResetAt } from './reset';
import type { Attachment, Job, PlanStep, ProjectConfig, Provider, ProviderId, ReasonCode, RoutePath, RunResult, Step, WorkPacket } from './types';
import { runCommand, verify } from './verify';

/** Falhas de tarefa no mesmo passo antes de parar para a pessoa. */
export const MAX_STEP_ATTEMPTS = 2;
export const MAX_PLAN_ATTEMPTS = 2;
/** Falas guardadas da conversa sobre o plano; as mais antigas saem. */
export const MAX_DIALOG = 12;
/** Teto de uma fala: o mesmo do pedido digitado na aba. */
export const MAX_DIALOG_TEXT = 8000;
/** Teto da cópia de segurança do que é descartado. */
const BACKUP_MAX_FILES = 200;
const BACKUP_MAX_FILE_BYTES = 5 * 1024 * 1024;
const BACKUP_MAX_BYTES = 50 * 1024 * 1024;

export interface Context {
	/** Raiz do repositório. */
	cwd: string;
	providers: Provider[];
	project: ProjectConfig;
	now?: () => Date;
	log?: (message: string) => void;
	calibrationPath?: string;
	/** Parada antes da primeira edição. Sem ela (ou com `false`), a tarefa espera em `planning`. */
	confirmPlan?: (job: Job) => Promise<boolean>;
	/** Push e PR depois do teste verde (fase 4). Só é usado quando a tarefa pediu `--pr`. */
	publisher?: Publisher;
	/**
	 * Relê o `.orquestra/project.json` da árvore `dir` (a CLI). Chamado depois de trocar para o branch da tarefa: retomada
	 * de outro branch, a deny list, o teste e os modelos são os do branch da tarefa. Sem ele, `project` vale até o fim.
	 */
	reloadProject?: (dir: string) => Pick<Context, 'project' | 'providers' | 'publisher'>;
	/**
	 * Raiz do repositório onde ficam `.orquestra/jobs` e os locks, quando `cwd` é a worktree da tarefa. Ausente: `cwd`.
	 * Só `jobContext` preenche.
	 */
	store?: string;
	/** Pasta das worktrees (`worktree` no projeto). Ausente: `~/.orquestra/worktrees`. */
	worktreeRoot?: string;
}

export class DirtyTreeError extends Error {
	constructor(readonly files: string[], hint: string) {
		super(`The working tree has uncommitted changes (${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''}). ${hint}`);
	}
}

type Outcome = 'continue' | 'halted';

const nowOf = (ctx: Context) => (ctx.now ? ctx.now() : new Date());

function log(ctx: Context, message: string): void {
	ctx.log?.(message);
}

/** Onde o job é gravado: a raiz do repositório, também quando a tarefa roda numa worktree. */
const storeOf = (ctx: Context) => ctx.store ?? ctx.cwd;

function save(ctx: Context, job: Job): void {
	saveJob(storeOf(ctx), job, nowOf(ctx));
}

function note(ctx: Context, job: Job, text: string): void {
	job.events.push({ at: nowOf(ctx).toISOString(), state: job.state, note: text });
	log(ctx, text);
}

function firstLine(result: RunResult): string {
	const text = [result.error, result.stderr, result.output].filter(Boolean).join('\n');
	const line = text.split(/\r?\n/).find((l) => l.trim()) ?? '';
	return line.trim().slice(0, 200) || `exit code ${String(result.exitCode)}`;
}

/** `--model` do caminho no CLI escolhido, quando o `project.json` define um. */
function modelFor(ctx: Context, provider: ProviderId, route: RoutePath): string | undefined {
	return ctx.project.models[provider]?.[route];
}

/** A pessoa ou o planner falou: a conversa volta ao planner no próximo plano. */
export function addDialog(job: Job, from: 'planner' | 'person', text: string, now: Date): void {
	job.dialog = [...(job.dialog ?? []), { from, text: text.trim().slice(0, MAX_DIALOG_TEXT), at: now.toISOString() }].slice(-MAX_DIALOG);
}

/** Lock da árvore de trabalho, em `.git/orquestra.lock`: nada é criado na árvore antes de saber se dá para seguir. */
export async function lockRepository(cwd: string, owner: string): Promise<Lock> {
	return acquireRepoLock(await g.gitPath(cwd, 'orquestra.lock'), owner);
}

/** O PR vai para `baseBranch` quando a base da tarefa já está nele. Senão, para o branch de origem, para não levar commits alheios. */
async function choosePrBase(ctx: Context, baseCommit: string, startBranch: string | undefined): Promise<string> {
	const base = ctx.project.baseBranch;
	if (startBranch === base) {
		const remoteRef = `refs/remotes/${ctx.project.remote}/${base}`;
		if ((await g.refExists(ctx.cwd, remoteRef)) && !(await g.isAncestor(ctx.cwd, baseCommit, remoteRef))) {
			log(ctx, `${base} has commits that are not on ${ctx.project.remote} yet: a pull request into ${base} would carry them; push ${base} first.`);
		}
		return base;
	}
	// O PR mira o remoto: com `<remote>/<base>` conhecido, é ele que decide; o `main` local pode ter merges não enviados.
	const remoteRef = `refs/remotes/${ctx.project.remote}/${base}`;
	const ref = (await g.refExists(ctx.cwd, remoteRef)) ? remoteRef : `refs/heads/${base}`;
	if (await g.isAncestor(ctx.cwd, baseCommit, ref)) return base;
	if (!startBranch) {
		// HEAD solto fora do base: não há outro branch para mirar. O plano avisa (ver formatPlan).
		log(ctx, `The starting commit is not in ${base}: a pull request into ${base} would carry commits that are not this job's.`);
		return base;
	}
	return startBranch;
}

export async function createJob(ctx: Context, request: string, provider?: ProviderId, attachments?: Attachment[]): Promise<Job> {
	if (!request.trim()) throw new Error('The request is empty');
	const repo = await lockRepository(ctx.cwd, 'new job');
	try {
		await g.excludeJobsDir(ctx.cwd);
		const dirty = await g.changedFiles(ctx.cwd);
		// Numa worktree a tarefa parte do último commit e a árvore da pessoa fica de fora; só a configuração conta.
		const configDirty = dirty.includes('.orquestra/project.json');
		if (dirty.length && (!ctx.project.worktree || configDirty)) {
			const onlyConfig = ctx.project.worktree || dirty.every((f) => f === '.orquestra/project.json');
			throw new DirtyTreeError(onlyConfig ? ['.orquestra/project.json'] : dirty, onlyConfig
				? 'Commit .orquestra/project.json first: the job branch must carry the config the test runs with (do not stash it, or the defaults apply).'
				: 'Commit or stash your work before starting a job.');
		}
		if (dirty.length) log(ctx, `Your uncommitted changes (${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ', …' : ''}) stay in your tree: the job starts from the last commit, in a worktree of its own.`);
		const baseCommit = await g.head(ctx.cwd);
		const branch = await g.currentBranch(ctx.cwd);
		const startBranch = branch === 'HEAD' ? undefined : branch;
		const job = newJob({
			request: request.trim(),
			attachments,
			baseBranch: ctx.project.baseBranch,
			baseCommit,
			startBranch,
			prBase: await choosePrBase(ctx, baseCommit, startBranch),
			preferredProvider: provider ?? ctx.project.defaultProvider,
			now: nowOf(ctx),
		});
		save(ctx, job);
		log(ctx, `Job ${job.id} created.`);
		return job;
	} finally {
		repo.release();
	}
}

/** Conta o tempo de modelo à parte de cada provedor e a estimativa de entrada. */
async function callProvider(ctx: Context, job: Job, provider: Provider, packet: WorkPacket): Promise<RunResult> {
	const started = Date.now();
	let result: RunResult;
	try {
		result = await provider.run(packet, { progress: (message) => log(ctx, `  ${message}`) });
	} catch (err) {
		result = { exitCode: null, output: '', stderr: '', durationMs: Date.now() - started, error: (err as Error).message };
	}
	const elapsed = Date.now() - started;
	job.timing.modelMs[provider.id] = (job.timing.modelMs[provider.id] ?? 0) + elapsed;
	job.budget.inputTokensEstimate += packet.estimatedTokens;
	job.budget.calls += 1;
	if (result.usage) {
		job.budget.reportedInputTokens = (job.budget.reportedInputTokens ?? 0) + result.usage.inputTokens;
		job.budget.reportedOutputTokens = (job.budget.reportedOutputTokens ?? 0) + result.usage.outputTokens;
	}
	if (result.error || result.exitCode !== 0) saveFailedRun(ctx, job, provider.id, packet, result);
	return result;
}

/**
 * Cota só numa chamada que falhou ou que não entregou nada (`usable` falso: plano ilegível, nenhum arquivo
 * mudado). Uma resposta útil que cita o texto de um limite (um pedido sobre essas mensagens, por exemplo) não
 * pode ser descartada nem tirar o modelo do caminho; um limite devolvido com código 0 continua sendo cota.
 */
function hitQuota(provider: Provider, result: RunResult, usable: boolean): boolean {
	return (!!result.error || result.exitCode !== 0 || !usable) && provider.isQuotaError(result);
}

/** A resposta do planner dá um plano ou perguntas? */
function plannerReplied(ctx: Context, result: RunResult): boolean {
	try {
		parsePlannerReply(result.output, ctx.project.deny);
		return true;
	} catch {
		return false;
	}
}

/** O uso de uma chamada cujo resultado foi jogado fora: a aba mostra quanto se perdeu em tentativas. */
function discardUsage(job: Job, result: RunResult): void {
	if (!result.usage) return;
	job.budget.discardedInputTokens = (job.budget.discardedInputTokens ?? 0) + result.usage.inputTokens;
	job.budget.discardedOutputTokens = (job.budget.discardedOutputTokens ?? 0) + result.usage.outputTokens;
}

/** Guarda a saída bruta de cada chamada que falhou: é dela que sai uma fixture de cota nova. */
function saveFailedRun(ctx: Context, job: Job, provider: ProviderId, packet: WorkPacket, result: RunResult): void {
	try {
		const dir = path.join(jobsDir(storeOf(ctx)), `${job.id}.runs`);
		fs.mkdirSync(dir, { recursive: true });
		const name = `${String(job.budget.calls).padStart(3, '0')}-${provider}-${packet.kind}${packet.step ? `-${packet.step.id}` : ''}.txt`;
		const body = [
			`exit: ${String(result.exitCode)}`,
			`error: ${result.error ?? ''}`,
			'--- raw',
			result.raw ?? [result.output, result.stderr].filter(Boolean).join('\n'),
		].join('\n');
		fs.writeFileSync(path.join(dir, name), body);
	} catch {
		// Falhar ao guardar o log nunca para a tarefa.
	}
}

/**
 * Copia para `.orquestra/jobs/<id>.runs/discarded-…/` o que está para ser descartado. A árvore é a mesma em
 * que a pessoa trabalha: um arquivo que ela salvou durante o passo não se perde no `reset`. Arquivos da deny
 * list não são copiados, para nenhum segredo ganhar uma cópia.
 */
function backupFiles(ctx: Context, job: Job, label: string, files: string[]): { dir?: string; skipped: string[] } {
	try {
		const runs = path.join(jobsDir(storeOf(ctx)), `${job.id}.runs`);
		const base = `discarded-${String(job.budget.calls).padStart(3, '0')}-${label}`;
		let name = base;
		for (let n = 2; fs.existsSync(path.join(runs, name)); n++) name = `${base}-${n}`;
		const dir = path.join(runs, name);
		let total = 0;
		let copied = 0;
		const skipped = files.slice(BACKUP_MAX_FILES);
		for (const rel of files.slice(0, BACKUP_MAX_FILES)) {
			if (isDenied(rel, ctx.project.deny)) {
				if (fs.existsSync(path.join(ctx.cwd, rel))) skipped.push(rel);
				continue;
			}
			const source = path.join(ctx.cwd, rel);
			let stat: fs.Stats;
			try {
				stat = fs.lstatSync(source);
			} catch {
				continue;
			}
			if (!stat.isFile() || stat.size > BACKUP_MAX_FILE_BYTES || total + stat.size > BACKUP_MAX_BYTES) {
				skipped.push(rel);
				continue;
			}
			const target = path.join(dir, rel);
			fs.mkdirSync(path.dirname(target), { recursive: true });
			fs.copyFileSync(source, target);
			total += stat.size;
			copied++;
		}
		return { dir: copied ? path.relative(storeOf(ctx), dir).replace(/\\/g, '/') : undefined, skipped };
	} catch {
		return { skipped: files };
	}
}

/** Tudo o que está sujo apareceu durante o teste na base. */
function onlyTestLeftovers(job: Job, dirty: string[]): boolean {
	const leftovers = job.baselineTest?.leftovers ?? [];
	return leftovers.length > 0 && dirty.every((f) => leftovers.includes(f));
}

function stopForTestLeftovers(ctx: Context, job: Job, dirty: string[]): Job {
	stopForHuman(ctx, job, `files appeared in the working tree while the base test ran (${dirty.join(', ')}): if the test writes them, add them to .gitignore (or .git/info/exclude) and delete them, or a repair would commit them; if they are yours, commit or stash them. Then resume`, { code: 'test_dirty' });
	return job;
}

/**
 * Árvore suja antes de planejar. Quando o que sobra é o que o teste na base deixou, a mensagem diz isso, em
 * vez de pedir para a pessoa commitar um trabalho que não é dela.
 */
function dirtyBeforePlanning(job: Job, dirty: string[]): DirtyTreeError {
	return new DirtyTreeError(dirty, onlyTestLeftovers(job, dirty)
		? 'The project test left these files behind: add them to .gitignore (or .git/info/exclude) and delete them before planning again.'
		: 'Commit or stash your work before planning.');
}

/** Devolve a árvore ao último commit, depois de guardar uma cópia do que sai dela. */
async function discard(ctx: Context, job: Job, label: string): Promise<void> {
	const files = await g.changedFiles(ctx.cwd);
	if (files.length) {
		const saved = backupFiles(ctx, job, label, files);
		if (saved.dir) log(ctx, `A copy of the discarded files is in ${saved.dir}/.`);
		// O que não coube na cópia (lista de bloqueio, arquivo grande, limite) é dito pelo nome, para não sumir calado.
		if (saved.skipped.length) note(ctx, job, `discarded without a copy: ${saved.skipped.slice(0, 20).join(', ')}${saved.skipped.length > 20 ? ', …' : ''}`);
	}
	await g.discardChanges(ctx.cwd);
}

function blockForQuota(ctx: Context, job: Job, provider: Provider, result: RunResult, where: string): void {
	const reason = firstLine(result);
	const resetsAt = parseResetAt([result.error, result.stderr, result.output, result.raw].filter(Boolean).join('\n'), nowOf(ctx));
	job.quota[provider.id] = { at: nowOf(ctx).toISOString(), reason, ...(resetsAt ? { resetsAt: resetsAt.toISOString() } : {}) };
	transition(job, 'blocked_quota', nowOf(ctx), `${provider.id} hit its quota during ${where}`, { code: 'quota' });
	log(ctx, `${provider.id} hit its quota during ${where}${resetsAt ? `; it resets at ${resetsAt.toISOString()}` : ''}.`);
}

/** Sem modelo para seguir: pausa por cota, ou para a pessoa se nenhum modelo sequer está instalado. */
function haltNoProvider(ctx: Context, job: Job, reasons: string[]): Outcome {
	const detail = reasons.join('; ') || 'no provider configured';
	if (Object.keys(job.quota).length) {
		if (job.state !== 'blocked_quota') transition(job, 'blocked_quota', nowOf(ctx), detail, { code: 'quota' });
		else job.reason = detail;
		log(ctx, `Paused: ${detail}. Run \`orquestra resume ${job.id}\` later.`);
	} else {
		transition(job, 'needs_human', nowOf(ctx), `no provider available: ${detail}`, { code: 'no_provider' });
		log(ctx, `Stopped: no provider available (${detail}).`);
	}
	save(ctx, job);
	return 'halted';
}

function stopForHuman(ctx: Context, job: Job, reason: string, detail: StopDetail = {}): Outcome {
	transition(job, 'needs_human', nowOf(ctx), reason, detail);
	save(ctx, job);
	log(ctx, `Needs a person: ${reason}`);
	return 'halted';
}

/**
 * Depois de cada chamada, o checkout tem de estar no branch da tarefa e no commit de antes. Trocar de branch
 * no meio (a pessoa, o editor ou outra sessão) não é o mesmo que um commit do worker, e nada é descartado.
 */
async function checkoutMoved(ctx: Context, job: Job, before: string): Promise<{ code: ReasonCode; text: string } | undefined> {
	const branch = await g.currentBranch(ctx.cwd);
	if (branch !== job.branch) {
		const where = branch === 'HEAD' ? 'a detached HEAD' : branch;
		return {
			code: 'checkout_changed',
			text: `the checkout moved from ${job.branch} to ${where} while the model was working; nothing was discarded, and whatever the model edited after that is in the working tree of ${where}`,
		};
	}
	if ((await g.head(ctx.cwd)) !== before) {
		return { code: 'foreign_commit', text: `a commit appeared on ${job.branch} that the orchestrator did not create` };
	}
	return undefined;
}

/**
 * O modelo escreveu no `config` ou nos hooks do git: código que rodaria no próximo comando git. Nada roda até a
 * pessoa ver. Um hook dentro da árvore que o `git status` mostra (`core.hooksPath=.githooks`) é um arquivo como
 * outro qualquer: a lista do passo e a deny list decidem.
 */
async function gitTouched(ctx: Context, before: Map<string, string>): Promise<{ code: ReasonCode; text: string } | undefined> {
	const changed = g.guardChanges(before, await g.gitGuardSnapshot(ctx.cwd));
	if (!changed.length) return undefined;
	const inTree = (file: string) => {
		const rel = path.relative(ctx.cwd, file);
		return !!rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && rel.split(path.sep)[0].toLowerCase() !== '.git';
	};
	// Só com tudo dentro da árvore o `git status` roda: um `config` mudado poderia trazer um `core.fsmonitor`.
	if (changed.every(inTree)) {
		const visible = new Set((await g.changedFiles(ctx.cwd)).map((f) => path.resolve(ctx.cwd, f)));
		if (changed.every((f) => visible.has(f))) return undefined;
	}
	return { code: 'git_touched', text: 'the .git config or hooks changed while the model was working; nothing was discarded: check .git/config and the hooks before anything else runs git here' };
}

/**
 * Resumo do worker para o card, o commit e o PR: a primeira linha com conteúdo da resposta final. Uma linha que
 * termina em ":" ("Fiz as mudanças:") é preâmbulo, e o resumo é a seguinte.
 */
export function summaryOf(output: string): string | undefined {
	const lines = output.split(/\r?\n/).filter((l) => l.trim());
	const line = lines.find((l) => !l.trim().endsWith(':')) ?? lines[0] ?? '';
	return firstTextLine(line, 300) || undefined;
}

function routeFor(ctx: Context, step: PlanStep, cal: Calibration): Step['route'] {
	const route = choosePath(step, cal);
	return { path: route, maxTurns: stepTurns(route, step, cal), ceiling: MAX_TURNS };
}

/**
 * Uma tarefa ainda não confirmada não editou nada. Quando o checkout mudou desde que ela foi criada, o plano
 * novo parte do que está no checkout agora: o branch da tarefa nasce desse commit, e o PR vai para onde ele mandar.
 */
async function startHere(ctx: Context, job: Job): Promise<void> {
	// A worktree fica no commit de onde a tarefa partiu: o checkout da pessoa pode andar à vontade.
	if (ctx.store) return;
	const headNow = await g.head(ctx.cwd);
	const branch = await g.currentBranch(ctx.cwd);
	const startBranch = branch === 'HEAD' ? undefined : branch;
	if (headNow === job.baseCommit && startBranch === job.startBranch) return;
	job.baseCommit = headNow;
	job.startBranch = startBranch;
	job.prBase = await choosePrBase(ctx, headNow, startBranch);
	// O teste na base valia para o commit anterior.
	job.baselineTest = undefined;
	note(ctx, job, `the job now starts from ${headNow.slice(0, 8)}${startBranch ? ` on ${startBranch}` : ''}, where the checkout is`);
}

// ---------------------------------------------------------------- plano

/** Teste no commit base, antes de qualquer edição. Avisa se ele já falha ou se deixa arquivos na árvore. */
async function runBaseline(ctx: Context, job: Job): Promise<void> {
	log(ctx, `Running the project test on the base commit, before any edit: ${commandLabel(ctx.project.test)}`);
	const test = await verify(ctx.project.test, ctx.cwd, ctx.project.testTimeoutSec, () => nowOf(ctx));
	job.timing.testMs += test.durationMs;
	const leftovers = await g.changedFiles(ctx.cwd);
	job.baselineTest = leftovers.length ? { ...test, leftovers } : test;
	note(
		ctx,
		job,
		`base test ${test.passed ? 'passed' : `failed (${test.timedOut ? 'timeout' : `exit ${String(test.exitCode)}`})`}${leftovers.length ? `; files appeared while it ran: ${leftovers.join(', ')}` : ''}`,
	);
	save(ctx, job);
}

// ---------------------------------------------------------------- worktree

/** Pasta da worktree de uma tarefa: fora do repositório, para nenhuma ferramenta do projeto ver duas cópias do código. */
export function worktreePath(ctx: Pick<Context, 'cwd' | 'worktreeRoot'>, jobId: string): string {
	const root = ctx.worktreeRoot ?? path.join(os.homedir(), '.orquestra', 'worktrees');
	const repo = path.resolve(ctx.cwd);
	const tag = crypto.createHash('sha256').update(process.platform === 'win32' ? repo.toLowerCase() : repo).digest('hex').slice(0, 8);
	return path.join(root, `${path.basename(repo)}-${tag}`, jobId);
}

/**
 * Caminho comparável: o git escreve o nome longo, e o `os.tmpdir()` do Windows pode vir com o curto (`KAUAN~1`).
 * `realpath` resolve os dois quando a pasta existe; no Windows a caixa não conta.
 */
function samePath(p: string): string {
	let full = path.resolve(p);
	try {
		full = fs.realpathSync.native(full);
	} catch {
		// Pasta que já não existe: fica o caminho como veio.
	}
	return process.platform === 'win32' ? full.toLowerCase() : full;
}

/** Worktrees que o git conhece neste repositório. */
async function listWorktrees(root: string): Promise<Set<string>> {
	const out = (await g.git(root, ['worktree', 'list', '--porcelain'], true)).stdout;
	return new Set(out.split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => samePath(l.slice('worktree '.length))));
}

async function isWorktree(root: string, dir: string): Promise<boolean> {
	return (await listWorktrees(root)).has(samePath(dir));
}

/**
 * O contexto em que a tarefa roda. Sem `worktree` no projeto, o próprio. Com ele, a worktree da tarefa (criada aqui
 * na primeira vez, no commit base ou no branch da tarefa, e preparada pelo `setup`), com os jobs ainda na raiz.
 * `undefined`: o `setup` falhou e a tarefa parou para a pessoa.
 */
export async function jobContext(ctx: Context, job: Job): Promise<Context | undefined> {
	if (ctx.store || !ctx.project.worktree) return ctx;
	const root = ctx.cwd;
	const dir = job.worktree ?? worktreePath(ctx, job.id);
	const known = await isWorktree(root, dir);
	if (!known) {
		if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
			throw new Error(`${dir} exists and is not a worktree of this repository; move it away and resume`);
		}
		fs.mkdirSync(path.dirname(dir), { recursive: true });
		await g.git(root, ['worktree', 'prune']);
		// Tarefa que já tem branch (a worktree sumiu no meio): a nova parte dele, com os passos já commitados.
		const onBranch = job.planConfirmed && (await g.branchExists(root, job.branch));
		await g.git(root, onBranch ? ['worktree', 'add', dir, job.branch] : ['worktree', 'add', '--detach', dir, job.baseCommit]);
		job.worktree = undefined;
		note(ctx, job, `worktree created in ${dir}`);
	}
	const work: Context = { ...ctx, cwd: dir, store: root };
	if (!job.worktree) {
		// `worktree` só fica gravado depois do `setup`: um que falhou roda de novo na retomada.
		if (ctx.project.setup) {
			log(ctx, `Preparing the worktree: ${commandLabel(ctx.project.setup)}`);
			const setup = await verify(ctx.project.setup, dir, ctx.project.testTimeoutSec, () => nowOf(ctx));
			job.timing.testMs += setup.durationMs;
			if (!setup.passed) {
				stopForHuman(ctx, job, `the setup command failed in the worktree ${dir} (${setup.timedOut ? 'timeout' : `exit ${String(setup.exitCode)}`}): fix \`setup\` in .orquestra/project.json, or the project, then resume. Last lines:\n${setup.tail.split('\n').slice(-10).join('\n')}`, { code: 'setup_failed' });
				return undefined;
			}
			// O que o setup gerou (node_modules, build) tem de estar no .gitignore, ou viraria mudança do primeiro passo.
			const left = await g.changedFiles(dir);
			if (left.length) {
				stopForHuman(ctx, job, `the setup command leaves files in the worktree that git sees (${left.slice(0, 10).join(', ')}): add them to .gitignore, commit it and resume`, { code: 'setup_failed' });
				return undefined;
			}
		}
		job.worktree = dir;
		save(ctx, job);
	}
	return work;
}

/** Tira a worktree da tarefa, se houver. O branch fica. Chamado no fim da tarefa, ao descartar e ao arquivar. */
export async function removeWorktree(root: string, job: Job, worktreeRoot?: string): Promise<boolean> {
	// Sem `worktree` gravado, pode haver uma pela metade (setup que falhou) no lugar de sempre.
	const dir = job.worktree ?? worktreePath({ cwd: root, worktreeRoot }, job.id);
	const known = await isWorktree(root, dir);
	if (!job.worktree && !known) return false;
	if (known) {
		const removed = await g.git(root, ['worktree', 'remove', '--force', dir], true);
		// No Windows um arquivo aberto (um editor, um antivírus) segura a pasta: o git desiste e a pasta sai à mão.
		if (removed.code !== 0) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
	} else if (fs.existsSync(dir)) {
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
	}
	await g.git(root, ['worktree', 'prune'], true);
	job.worktree = undefined;
	return true;
}

export interface Closed {
	job: Job;
	/** Pasta, relativa à raiz, com a cópia do que a worktree tinha sem commit. */
	saved?: string;
	/** O que saiu com a worktree sem cópia (lista de bloqueio, arquivo grande, limite). */
	lost: string[];
}

/**
 * Arquivar ou apagar a tarefa, sob o lock dela: uma tarefa rodando em outro processo (o terminal) não perde a worktree
 * no meio de um passo. Ao arquivar, o que a worktree tem sem commit (um passo parado no meio, uma parada que não
 * descartou nada) é copiado para `.orquestra/jobs/<id>.runs` antes de ela sair, e a cópia vai junto para o arquivo.
 * Apagar só vale antes do plano confirmado: nenhum modelo editou nada, e a worktree do planejamento sai sem cópia.
 */
export async function closeJob(ctx: Context, id: string, action: 'archive' | 'drop'): Promise<Closed> {
	const lock = acquireLock(ctx.cwd, id);
	try {
		const job = loadJob(ctx.cwd, id);
		if (action === 'drop') {
			// Plano confirmado não sai (dropJob explica); a worktree fica para o arquivamento.
			if (!job.planConfirmed) await removeWorktree(ctx.cwd, job, ctx.worktreeRoot);
			dropJob(ctx.cwd, id, { locked: true });
			return { job, lost: [] };
		}
		let saved: string | undefined;
		let lost: string[] = [];
		const dir = job.worktree;
		if (dir && fs.existsSync(dir)) {
			const files = await g.changedFiles(dir);
			if (files.length) {
				const copy = backupFiles({ ...ctx, cwd: dir, store: ctx.cwd }, job, 'archive', files);
				saved = copy.dir;
				lost = copy.skipped;
				note(ctx, job, `uncommitted worktree changes ${saved ? `copied to ${saved}/` : 'not copied'}${lost.length ? `; removed without a copy: ${lost.slice(0, 20).join(', ')}${lost.length > 20 ? ', …' : ''}` : ''}`);
			}
		}
		if (await removeWorktree(ctx.cwd, job, ctx.worktreeRoot)) saveJob(ctx.cwd, job, nowOf(ctx));
		archiveJob(ctx.cwd, id, { locked: true });
		return { job, saved: saved && saved.replace(/^\.orquestra\/jobs\//, '.orquestra/jobs/archive/'), lost };
	} finally {
		lock.release();
	}
}

export async function planJob(ctx: Context, job: Job): Promise<Outcome> {
	const work = await jobContext(ctx, job);
	if (!work) return 'halted';
	ctx = work;
	let retryNote: string | undefined;
	let turnHits = job.planTurnLimitHits ?? 0;
	const cal = loadCalibration(ctx.calibrationPath ?? calibrationFile());
	while (!job.plan) {
		if (job.planAttempts >= MAX_PLAN_ATTEMPTS) {
			// Falha do processo (timeout, turnos, erro) não é plano inválido: reescrever o pedido não ajudaria.
			const failed = retryNote?.startsWith('planner failed:') ?? false;
			return stopForHuman(ctx, job, failed
				? `the planner failed ${MAX_PLAN_ATTEMPTS} times (${retryNote})`
				: `the planner returned an invalid plan ${MAX_PLAN_ATTEMPTS} times${retryNote ? ` (${retryNote})` : ''}`, { code: failed ? 'planner_failed' : 'planner_invalid' });
		}
		const pick = await pickProvider(job, ctx.providers);
		if (!pick.provider) return haltNoProvider(ctx, job, pick.reasons);
		const provider = pick.provider;
		if (job.state !== 'planning') transition(job, 'planning', nowOf(ctx), `planning on ${provider.id}`);
		const packet = buildPacket({
			jobId: job.id,
			kind: 'plan',
			cwd: ctx.cwd,
			path: 'plan',
			goal: job.request,
			request: job.request,
			doneTitles: [],
			allowedFiles: [],
			deny: ctx.project.deny,
			retryNote,
			// Um planner que ficou sem turnos tenta de novo com o dobro.
			maxTurns: Math.min(CAPS.plan.maxTurns * 2 ** turnHits, MAX_TURNS),
			model: modelFor(ctx, provider.id, 'plan'),
			planning: {
				testCommand: commandLabel(ctx.project.test),
				language: ctx.project.language,
				stepTurns: CAPS.full.maxTurns,
				previousPlan: job.previousPlan,
				dialog: job.dialog,
				attachments: job.attachments,
			},
		});
		job.plannerProvider = provider.id;
		log(ctx, `Planning with ${provider.id}${packet.model ? ` (${packet.model})` : ''}…`);
		const result = await callProvider(ctx, job, provider, packet);
		// O planner é só leitura. A árvore ainda é o branch da pessoa, então nada é desfeito aqui.
		const touched = await g.changedFiles(ctx.cwd);
		if (touched.length) {
			// O planner não tem ferramenta de escrita (Claude) nem sandbox gravável (Codex fora do Windows; no Windows ele
			// roda com `--approve-for-me`, e o prompt o proíbe de escrever): quem mudou foi, quase sempre, a pessoa.
			return stopForHuman(ctx, job, `files changed while the planner was reading (${touched.join(', ')}); the planner cannot write, so they are probably yours: commit, stash or revert them, then resume`, { code: 'planner_edited' });
		}
		if (hitQuota(provider, result, plannerReplied(ctx, result))) {
			discardUsage(job, result);
			blockForQuota(ctx, job, provider, result, 'planning');
			save(ctx, job);
			continue;
		}
		if (result.error || result.exitCode !== 0) {
			discardUsage(job, result);
			if (result.hitTurnLimit) {
				turnHits += 1;
				job.planTurnLimitHits = turnHits;
			}
			job.planAttempts += 1;
			retryNote = `planner failed: ${firstLine(result)}`;
			save(ctx, job);
			continue;
		}
		try {
			const reply = parsePlannerReply(result.output, ctx.project.deny);
			if (reply.kind === 'questions') {
				job.questions = reply.questions;
				addDialog(job, 'planner', reply.questions.map((q) => `- ${q}`).join('\n'), nowOf(ctx));
				return stopForHuman(ctx, job, `the planner needs ${reply.questions.length === 1 ? 'an answer' : 'answers'} before it can plan: ${reply.questions.join(' ')}`, { code: 'questions' });
			}
			job.plan = reply.plan;
			job.questions = undefined;
			job.planTurnLimitHits = undefined;
			job.steps = reply.plan.steps.map((s): Step => ({ ...s, status: 'pending', attempts: 0, route: routeFor(ctx, s, cal) }));
			note(ctx, job, `plan ready with ${reply.plan.steps.length} step(s)`);
		} catch (err) {
			discardUsage(job, result);
			job.planAttempts += 1;
			retryNote = (err as Error).message;
		}
		save(ctx, job);
	}
	if (ctx.project.baselineTest && !job.baselineTest && !job.planConfirmed) await runBaseline(ctx, job);
	return 'continue';
}

/**
 * Tira um passo do caminho. Antes da confirmação ele sai do plano. Depois, fica `skipped` e nunca roda;
 * um passo já commitado não pode ser pulado.
 */
export function skipStep(job: Job, stepId: string): Step {
	const step = job.steps.find((s) => s.id === stepId);
	if (!step) throw new Error(`Job ${job.id} has no step ${stepId}`);
	if (step.status === 'done') throw new Error(`Step ${stepId} is already committed${step.commit ? ` (${step.commit.slice(0, 8)})` : ''}; it cannot be skipped`);
	if (step.status === 'skipped') return step;
	if (!job.steps.some((s) => s !== step && s.status !== 'skipped')) {
		throw new Error(`Step ${stepId} is the last one left; ${job.planConfirmed ? `archive the job instead (orquestra archive ${job.id})` : `drop the job instead (orquestra drop ${job.id})`}`);
	}
	if (job.planConfirmed) {
		step.status = 'skipped';
	} else {
		job.steps = job.steps.filter((s) => s !== step);
		if (job.plan) job.plan = { ...job.plan, steps: job.plan.steps.filter((s) => s.id !== stepId) };
	}
	return step;
}

// ---------------------------------------------------------------- passos

/** O branch é a verdade: commit do passo presente, passo feito. Passo rodando sem commit volta para pending. */
export async function reconcile(ctx: Context, job: Job): Promise<void> {
	const commits = await g.stepCommits(ctx.cwd, job.branch, job.baseCommit, job.id);
	const byStep = new Map(commits.map((c) => [c.stepId, c.sha]));
	for (const step of job.steps) {
		const sha = byStep.get(step.id);
		if (sha) {
			step.status = 'done';
			step.commit = sha;
		} else if (step.status !== 'pending' && step.status !== 'skipped') {
			step.status = 'pending';
			step.commit = undefined;
		}
	}
	const repairs = commits.filter((c) => c.stepId.startsWith('repair-')).length;
	job.repairCycles = Math.max(job.repairCycles, repairs);
}

async function shortCheck(ctx: Context): Promise<string | undefined> {
	if (!ctx.project.check) return undefined;
	const r = await runCommand(ctx.project.check, ctx.cwd, ctx.project.testTimeoutSec * 1000);
	if (r.exitCode === 0 && !r.timedOut) return undefined;
	const tail = r.output.trim().split(/\r?\n/).slice(-5).join(' | ');
	return `short check failed (${r.timedOut ? 'timeout' : `exit ${String(r.exitCode)}`}): ${tail}`;
}

interface Failure {
	code: ReasonCode;
	/** O que a pessoa vê no motivo. */
	text: string;
	/** O que a próxima tentativa recebe, quando difere do motivo. */
	retry?: string;
}

/** Falhas que uma segunda chamada corrige em cima das edições da primeira, em vez de jogá-las fora. */
const FIXABLE: ReadonlySet<ReasonCode> = new Set<ReasonCode>(['check_failed', 'max_turns']);

/**
 * Guarda na calibração quantos turnos-base o passo pediu (só o Claude conta turnos). Relê o arquivo antes de
 * gravar, para não apagar o que outra tarefa gravou nele, e devolve a calibração nova.
 */
function learnTurns(ctx: Context, route: RoutePath, step: Step, turns: number): Calibration | undefined {
	if ((route !== 'cheap' && route !== 'full') || !(turns > 0)) return undefined;
	try {
		const file = ctx.calibrationPath ?? calibrationFile();
		const cal = recordTurns(loadCalibration(file), route, turns - stepExtraTurns(step));
		saveCalibration(cal, file);
		return cal;
	} catch {
		// Falhar ao gravar a calibração nunca para a tarefa.
		return undefined;
	}
}

async function executeSteps(ctx: Context, job: Job): Promise<Outcome> {
	let cal = loadCalibration(ctx.calibrationPath ?? calibrationFile());
	const retryNotes = new Map<string, string>();
	let handoff: { from: ProviderId; results: RunResult[] } | undefined;
	steps: for (;;) {
		const step = job.steps.find((s) => s.status === 'pending');
		if (!step) return 'continue';
		const pick = await pickProvider(job, ctx.providers, { sticky: step.attempts > 0 ? step.provider : undefined });
		if (!pick.provider) {
			if (handoff) {
				for (const r of handoff.results) discardUsage(job, r);
				await discard(ctx, job, `step-${step.id}`);
			}
			return haltNoProvider(ctx, job, pick.reasons);
		}
		const provider = pick.provider;
		if (job.state !== 'running') transition(job, 'running', nowOf(ctx), `step ${step.id} on ${provider.id}`);
		step.status = 'running';
		step.provider = provider.id;
		save(ctx, job);

		const before = await g.head(ctx.cwd);
		const guard = await g.gitGuardSnapshot(ctx.cwd);
		// O caminho mostrado no plano é o que roda; a calibração pode ter mudado desde então.
		const route = step.route?.path === 'cheap' || step.route?.path === 'full' ? step.route.path : choosePath(step, cal);
		const model = modelFor(ctx, provider.id, route);
		const input = {
			jobId: job.id,
			kind: 'step' as const,
			cwd: ctx.cwd,
			path: route,
			goal: job.plan?.goal ?? job.request,
			step,
			doneTitles: job.steps.filter((s) => s.status === 'done').map((s) => s.title),
			allowedFiles: step.files,
			context: step.context,
			deny: ctx.project.deny,
			maxTurns: stepTurns(route, step, cal),
			model,
		};
		// O motivo da última falha também volta depois de uma retomada, guardado no passo.
		const inherited = handoff?.results ?? [];
		const continuing = !!handoff;
		const packet = buildPacket({ ...input, retryNote: retryNotes.get(step.id) ?? step.lastFailure,
			handoff: handoff?.from, diff: handoff ? await g.workingDiff(ctx.cwd) : undefined });
		handoff = undefined;
		const live = job.steps.filter((s) => s.status !== 'skipped');
		const position = `${live.indexOf(step) + 1}/${live.length}`;
		log(ctx, `Step ${step.id} (${position}) "${step.title}" on ${provider.id}${model ? ` (${model})` : ''} (${route}, ${packet.maxTurns} turns, ~${packet.estimatedTokens} tokens)…`);
		let result = await callProvider(ctx, job, provider, packet);
		// Todas as chamadas desta tentativa: se ela for descartada, o uso de todas conta como descartado.
		const results = [result];
		const allResults = () => [...inherited, ...results];
		let fixed = false;
		let failure: Failure | undefined;
		let changed: string[] = [];
		for (;;) {
			// Só o Claude conta turnos de ferramenta; com o Codex, um número velho do Claude ficaria no card.
			step.turns = provider.id === 'claude' && results.some((r) => r.turns !== undefined) ? results.reduce((n, r) => n + (r.turns ?? 0), 0) : undefined;
			step.model = result.model ?? model ?? step.model;

			const moved = (await gitTouched(ctx, guard)) ?? (await checkoutMoved(ctx, job, before));
			if (moved) {
				step.status = 'pending';
				return stopForHuman(ctx, job, `${moved.text} (step ${step.id}, ${provider.id})`, { code: moved.code, step: step.id });
			}

			// Na correção, a árvore já tinha as edições da primeira chamada: só a resposta dela diz se houve entrega.
			const usable = fixed || continuing ? !result.error && result.exitCode === 0 : (await g.changedFiles(ctx.cwd)).length > 0;

			changed = await g.changedFiles(ctx.cwd);
			const denied = changed.filter((f) => isDenied(f, ctx.project.deny));
			if (denied.length) {
				for (const r of allResults()) discardUsage(job, r);
				await discard(ctx, job, `step-${step.id}`);
				step.status = 'pending';
				return stopForHuman(ctx, job, `step ${step.id} touched denied files (${denied.join(', ')}); changes discarded`, { code: 'denied_files', step: step.id });
			}
			if (hitQuota(provider, result, usable)) {
				const outside = step.files.length ? changed.filter((f) => !isAllowed(f, step.files)) : [];
				if (outside.length) {
					const saved = backupFiles(ctx, job, `outside-${step.id}`, outside);
					await g.revertFiles(ctx.cwd, outside);
					note(ctx, job, `step ${step.id}: reverted the changes outside the step (${outside.join(', ')})${saved.dir ? `; a copy is in ${saved.dir}/` : ''}`);
					if (saved.skipped.length) note(ctx, job, `discarded without a copy: ${saved.skipped.join(', ')}`);
				}
				if ((await g.changedFiles(ctx.cwd)).length) {
					handoff = { from: provider.id, results: allResults() };
					note(ctx, job, `step ${step.id}: keeping partial edits for the next model`);
				} else for (const r of allResults()) discardUsage(job, r);
				step.status = 'pending';
				blockForQuota(ctx, job, provider, result, `step ${step.id}`);
				save(ctx, job);
				continue steps;
			}

			failure = undefined;
			const callTurns = fixed ? input.maxTurns : packet.maxTurns;
			if (result.error || result.exitCode !== 0) {
				if (result.hitTurnLimit) {
					const next = stepTurns(route, { ...step, turnLimitHits: (step.turnLimitHits ?? 0) + 1 }, cal);
					failure = {
						code: 'max_turns',
						text: `worker failed: ${firstLine(result)} (it used all ${callTurns} turns; ${next > callTurns ? `the next attempt gets ${next}` : 'that is the ceiling: split the step or try the other model'})`,
						retry: `you ran out of turns (${callTurns}) before finishing. Read only what this step needs and edit directly.`,
					};
				} else {
					failure = { code: 'worker_failed', text: `worker failed: ${firstLine(result)}` };
				}
			} else if (!changed.length) failure = { code: 'no_change', text: 'worker changed no files' };
			else {
				// Arquivo fora do passo volta ao que era (com cópia), e o resto do trabalho segue: descartar tudo e
				// refazer o passo daria, na melhor hipótese, o mesmo resultado pelo dobro da cota.
				const outside = step.files.length ? changed.filter((f) => !isAllowed(f, step.files)) : [];
				if (outside.length) {
					const saved = backupFiles(ctx, job, `outside-${step.id}`, outside);
					await g.revertFiles(ctx.cwd, outside);
					note(ctx, job, `step ${step.id}: reverted the changes outside the step (${outside.join(', ')})${saved.dir ? `; a copy is in ${saved.dir}/` : ''}`);
					if (saved.skipped.length) note(ctx, job, `discarded without a copy: ${saved.skipped.slice(0, 20).join(', ')}${saved.skipped.length > 20 ? ', …' : ''}`);
					changed = await g.changedFiles(ctx.cwd);
				}
				if (!changed.length) failure = { code: 'outside_files', text: `changed only files outside the step: ${outside.join(', ')}` };
				else {
					const check = await shortCheck(ctx);
					if (check) failure = { code: 'check_failed', text: check };
					else {
						const extra = (await g.changedFiles(ctx.cwd)).filter((f) => !changed.includes(f));
						if (!(await g.changedFiles(ctx.cwd)).length) {
							// A checagem (um formatador) desfez o que o worker mudou: nada a commitar.
							failure = { code: 'no_change', text: 'worker changed no files (the short check undid the change)' };
						} else if (extra.length) {
							// Sem isso, o que a checagem gera entraria como mudança do passo seguinte, ou no commit dele.
							for (const r of allResults()) discardUsage(job, r);
							await discard(ctx, job, `step-${step.id}`);
							step.status = 'pending';
							return stopForHuman(ctx, job, `the short check leaves files behind (${extra.join(', ')}); add them to .gitignore (or .git/info/exclude), then resume; the changes of step ${step.id} were discarded`, { code: 'test_dirty', step: step.id });
						}
					}
				}
			}

			// Uma correção por tentativa, em cima do que já está na árvore. Só se ela também falhar a tentativa vai fora.
			if (failure && !fixed && FIXABLE.has(failure.code) && (await g.changedFiles(ctx.cwd)).length) {
				fixed = true;
				note(ctx, job, `step ${step.id} on ${provider.id}: ${failure.text}; fixing the edits in place`);
				const fixPacket = buildPacket({
					...input,
					fix: failure.code === 'max_turns' ? 'you ran out of turns before finishing it.' : failure.text,
					diff: await g.workingDiff(ctx.cwd),
				});
				log(ctx, `Fixing step ${step.id} in place on ${provider.id} (${fixPacket.maxTurns} turns, ~${fixPacket.estimatedTokens} tokens)…`);
				result = await callProvider(ctx, job, provider, fixPacket);
				results.push(result);
				continue;
			}
			break;
		}

		if (failure) {
			for (const r of allResults()) discardUsage(job, r);
			await discard(ctx, job, `step-${step.id}`);
			step.status = 'pending';
			step.attempts += 1;
			if (failure.code === 'max_turns') {
				step.turnLimitHits = (step.turnLimitHits ?? 0) + 1;
				// Precisava de mais do que teve: entra na calibração com um quarto a mais do que as chamadas da tentativa tiveram.
				if (provider.id === 'claude') cal = learnTurns(ctx, route, step, Math.ceil((packet.maxTurns + (fixed ? input.maxTurns : 0)) * 1.25)) ?? cal;
			}
			retryNotes.set(step.id, failure.retry ?? failure.text);
			step.lastFailure = failure.retry ?? failure.text;
			note(ctx, job, `step ${step.id} failed on ${provider.id}: ${failure.text}`);
			if (step.attempts >= MAX_STEP_ATTEMPTS) {
				return stopForHuman(ctx, job, `step ${step.id} failed ${step.attempts} times: ${failure.text}`, { code: failure.code, step: step.id });
			}
			save(ctx, job);
			continue;
		}

		step.summary = summaryOf(result.output);
		// A lista de agora, não a de antes da checagem: ela pode ter apagado um arquivo novo do worker.
		const toCommit = (await g.changedFiles(ctx.cwd)).filter((f) => changed.includes(f));
		step.commit = await g.commitFiles(ctx.cwd, toCommit, step.title, job.id, step.id, step.summary);
		step.status = 'done';
		if (provider.id === 'claude' && step.turns) cal = learnTurns(ctx, route, step, step.turns) ?? cal;
		note(ctx, job, `step ${step.id} committed ${step.commit.slice(0, 8)}${fixed ? ' after fixing in place' : ''}${step.summary ? `: ${step.summary}` : ''}`);
		save(ctx, job);
	}
}

// ---------------------------------------------------------------- teste e reparo

type RepairResult = 'committed' | 'nochange' | 'halted';

/** `reviewProblems`: reparo pedido pela revisão, com o teste verde; sem ele, o reparo é do teste que falhou. */
async function repairOnce(ctx: Context, job: Job, cycle: number, reviewProblems?: string[]): Promise<RepairResult> {
	let handoff: { from: ProviderId; results: RunResult[] } | undefined;
	const last = [...job.steps].reverse().find((s) => s.provider)?.provider ?? job.preferredProvider;
	// No segundo reparo, o outro modelo vê só o diff, se estiver disponível.
	const prefer = cycle >= 2 ? otherProvider(last, ctx.providers) ?? last : last;
	for (;;) {
		const pick = await pickProvider(job, ctx.providers, { prefer });
		if (!pick.provider) {
			if (handoff) {
				for (const r of handoff.results) discardUsage(job, r);
				await discard(ctx, job, `repair-${cycle}`);
			}
			haltNoProvider(ctx, job, pick.reasons);
			return 'halted';
		}
		const provider = pick.provider;
		if (job.state === 'blocked_quota') transition(job, 'blocked_test', nowOf(ctx), `repair ${cycle} on ${provider.id}`);
		const before = await g.head(ctx.cwd);
		const guard = await g.gitGuardSnapshot(ctx.cwd);
		// Passo pulado nunca rodou: os arquivos dele não entram no reparo. Um passo sem lista libera qualquer arquivo.
		const ran = job.steps.filter((s) => s.status !== 'skipped');
		const anyFile = ran.some((s) => !s.files.length);
		const allowed = anyFile ? [] : [...new Set(ran.flatMap((s) => s.files))];
		const model = modelFor(ctx, provider.id, 'repair');
		const packet = buildPacket({
			jobId: job.id,
			kind: 'repair',
			cwd: ctx.cwd,
			path: 'repair',
			goal: job.plan?.goal ?? job.request,
			doneTitles: cycle >= 2 ? [] : job.steps.filter((s) => s.status === 'done').map((s) => s.title),
			allowedFiles: allowed,
			deny: ctx.project.deny,
			diff: [await g.diffSince(ctx.cwd, job.baseCommit), ...(handoff ? ['Uncommitted repair edits:', await g.workingDiff(ctx.cwd)] : [])].join('\n'),
			handoff: handoff?.from,
			testTail: reviewProblems ? undefined : job.lastTest?.tail,
			...(reviewProblems ? { reviewProblems } : {}),
			model,
			maxTurns: Math.min(CAPS.repair.maxTurns * 2 ** (job.repairTurnLimitHits ?? 0), MAX_TURNS),
		});
		log(ctx, `Repair ${cycle} on ${provider.id}${model ? ` (${model})` : ''} (~${packet.estimatedTokens} tokens)…`);
		const result = await callProvider(ctx, job, provider, packet);
		const results = [...(handoff?.results ?? []), result];
		const continuing = !!handoff;
		handoff = undefined;

		const moved = (await gitTouched(ctx, guard)) ?? (await checkoutMoved(ctx, job, before));
		if (moved) {
			stopForHuman(ctx, job, `${moved.text} (repair ${cycle}, ${provider.id})`, { code: moved.code });
			return 'halted';
		}
		const changed = await g.changedFiles(ctx.cwd);
		const denied = changed.filter((f) => isDenied(f, ctx.project.deny));
		if (denied.length) {
			for (const r of results) discardUsage(job, r);
			await discard(ctx, job, `repair-${cycle}`);
			stopForHuman(ctx, job, `repair ${cycle} touched denied files (${denied.join(', ')}); changes discarded`, { code: 'denied_files' });
			return 'halted';
		}
		// O reparo fica nos arquivos do plano: apagar o teste ou trocar o script de teste não conserta nada.
		const outside = anyFile ? [] : changed.filter((f) => !isAllowed(f, allowed));
		if (outside.length) {
			for (const r of results) discardUsage(job, r);
			await discard(ctx, job, `repair-${cycle}`);
			stopForHuman(ctx, job, `repair ${cycle} changed files outside the plan (${outside.join(', ')}); changes discarded`, { code: 'outside_files' });
			return 'halted';
		}
		if (hitQuota(provider, result, continuing ? !result.error && result.exitCode === 0 : changed.length > 0)) {
			if (changed.length) {
				handoff = { from: provider.id, results };
				note(ctx, job, `repair ${cycle}: keeping partial edits for the next model`);
			} else for (const r of results) discardUsage(job, r);
			blockForQuota(ctx, job, provider, result, `repair ${cycle}`);
			save(ctx, job);
			continue;
		}
		if (result.error || result.exitCode !== 0 || !changed.length) {
			if (result.hitTurnLimit) job.repairTurnLimitHits = (job.repairTurnLimitHits ?? 0) + 1;
			for (const r of results) discardUsage(job, r);
			await discard(ctx, job, `repair-${cycle}`);
			note(ctx, job, `repair ${cycle} on ${provider.id} produced no usable change: ${changed.length ? firstLine(result) : 'no files changed'}`);
			return 'nochange';
		}
		const summary = summaryOf(result.output);
		const subject = reviewProblems ? `Repair ${cycle}: address the review` : `Repair ${cycle}: fix failing test`;
		const sha = await g.commitFiles(ctx.cwd, changed, subject, job.id, `repair-${cycle}`, summary);
		note(ctx, job, `repair ${cycle} committed ${sha.slice(0, 8)}${summary ? `: ${summary}` : ''}`);
		return 'committed';
	}
}

// ---------------------------------------------------------------- revisão

/** Duas revisões no máximo: a primeira, e outra depois do reparo que ela pediu. */
export const MAX_REVIEWS = 2;

/** A última revisão é do commit testado e achou problemas: o PR automático espera a pessoa. */
export function reviewOpen(job: Job): boolean {
	return !!job.review && !job.review.approved && job.review.sha === job.lastTest?.sha;
}

/** O modelo que fez mais passos: a revisão vai para o outro, que não escreveu o código. */
function authorOf(job: Job): ProviderId {
	const count = new Map<ProviderId, number>();
	for (const s of job.steps) if (s.status === 'done' && s.provider) count.set(s.provider, (count.get(s.provider) ?? 0) + 1);
	let best: ProviderId = job.preferredProvider;
	let most = 0;
	for (const [id, n] of count) if (n > most) [best, most] = [id, n];
	return best;
}

type ReviewOutcome = 'approved' | 'problems' | 'skipped' | 'halted';

/**
 * Uma revisão só leitura do branch testado. Ela nunca para a tarefa por conta própria: sem modelo, com cota ou
 * com resposta inválida, a tarefa segue sem revisão e o motivo fica nos eventos.
 */
async function reviewOnce(ctx: Context, job: Job): Promise<ReviewOutcome> {
	const author = authorOf(job);
	const prefer = otherProvider(author, ctx.providers) ?? author;
	for (;;) {
		const pick = await pickProvider(job, ctx.providers, { prefer });
		if (!pick.provider) {
			note(ctx, job, `review skipped: no model available (${pick.reasons.join('; ') || 'none configured'})`);
			save(ctx, job);
			return 'skipped';
		}
		const provider = pick.provider;
		const before = await g.head(ctx.cwd);
		const guard = await g.gitGuardSnapshot(ctx.cwd);
		const model = modelFor(ctx, provider.id, 'review') ?? modelFor(ctx, provider.id, 'plan');
		const packet = buildPacket({
			jobId: job.id,
			kind: 'review',
			cwd: ctx.cwd,
			path: 'review',
			goal: job.plan?.goal ?? job.request,
			request: job.request,
			doneTitles: [],
			allowedFiles: [],
			deny: ctx.project.deny,
			diff: await g.diffSince(ctx.cwd, job.baseCommit),
			model,
			review: {
				steps: job.steps.filter((s) => s.status === 'done').map((s) => ({ title: s.title, doneWhen: s.doneWhen })),
				testCommand: commandLabel(ctx.project.test),
				language: ctx.project.language,
			},
		});
		log(ctx, `Review on ${provider.id}${model ? ` (${model})` : ''}${provider.id === author ? ', the same model that wrote the steps: the other one is not available' : ''}…`);
		const result = await callProvider(ctx, job, provider, packet);
		const moved = (await gitTouched(ctx, guard)) ?? (await checkoutMoved(ctx, job, before));
		if (moved) {
			stopForHuman(ctx, job, `${moved.text} (review, ${provider.id})`, { code: moved.code });
			return 'halted';
		}
		const touched = await g.changedFiles(ctx.cwd);
		if (touched.length && !ctx.store) {
			// Sem worktree, a árvore é o checkout da pessoa: como no planner, quem mudou foi quase sempre ela. Nada é desfeito.
			discardUsage(job, result);
			stopForHuman(ctx, job, `files changed while the reviewer was reading (${touched.join(', ')}); the reviewer cannot write, so they are probably yours: stash or revert them (a commit on the job branch would stop it), then resume`, { code: 'review_edited' });
			return 'halted';
		}
		if (touched.length) {
			// Na worktree da tarefa só o modelo escreve. O revisor é só leitura (Claude sem ferramenta de escrita, Codex
			// com sandbox só leitura fora do Windows): o que mudou sai, com cópia.
			discardUsage(job, result);
			await discard(ctx, job, 'review');
			note(ctx, job, `review ignored: files changed while the reviewer was reading (${touched.join(', ')}); they were discarded with a copy`);
			save(ctx, job);
			return 'skipped';
		}
		let reply: { approved: boolean; problems: string[] } | undefined;
		let invalid = '';
		try {
			reply = parseReviewReply(result.output, MAX_REVIEW_PROBLEMS);
		} catch (err) {
			invalid = (err as Error).message;
		}
		if (hitQuota(provider, result, !!reply)) {
			// Cota na revisão não pausa a tarefa: o outro modelo tenta, e sem ele a revisão fica para trás.
			discardUsage(job, result);
			const resetsAt = parseResetAt([result.error, result.stderr, result.output, result.raw].filter(Boolean).join('\n'), nowOf(ctx));
			job.quota[provider.id] = { at: nowOf(ctx).toISOString(), reason: firstLine(result), ...(resetsAt ? { resetsAt: resetsAt.toISOString() } : {}) };
			log(ctx, `${provider.id} hit its quota during the review.`);
			save(ctx, job);
			continue;
		}
		if (!reply) {
			discardUsage(job, result);
			note(ctx, job, `review skipped: ${result.error || result.exitCode !== 0 ? firstLine(result) : `the reviewer did not reply as asked (${invalid})`}`);
			save(ctx, job);
			return 'skipped';
		}
		job.review = { provider: provider.id, approved: reply.approved, problems: reply.problems, sha: before, at: nowOf(ctx).toISOString() };
		job.reviewRounds = (job.reviewRounds ?? 0) + 1;
		note(ctx, job, reply.approved ? `review by ${provider.id}: approved` : `review by ${provider.id}: ${reply.problems.length} problem(s)`);
		save(ctx, job);
		return reply.approved ? 'approved' : 'problems';
	}
}

/**
 * Com `review` no projeto e o teste verde: revisa o commit testado e, se a revisão achar problemas e ainda houver
 * reparo, conserta e pede o teste de novo (`retest`). Sem reparo, a tarefa termina com os problemas à vista.
 */
async function reviewWhenAsked(ctx: Context, job: Job): Promise<'done' | 'retest' | 'halted'> {
	if (!ctx.project.review || !job.lastTest?.sha) return 'done';
	if (job.review?.sha === job.lastTest.sha || (job.reviewRounds ?? 0) >= MAX_REVIEWS) return 'done';
	const outcome = await reviewOnce(ctx, job);
	if (outcome === 'halted') return 'halted';
	if (outcome !== 'problems' || !job.review) return 'done';
	if ((job.reviewRounds ?? 0) >= MAX_REVIEWS || job.repairCycles >= ctx.project.maxRepairCycles) return 'done';
	const cycle = job.repairCycles + 1;
	transition(job, 'blocked_test', nowOf(ctx), `review found problems; repair ${cycle}`);
	save(ctx, job);
	const repaired = await repairOnce(ctx, job, cycle, job.review.problems);
	if (repaired === 'halted') return 'halted';
	job.repairCycles = cycle;
	save(ctx, job);
	return repaired === 'committed' ? 'retest' : 'done';
}

async function verifyAndRepair(ctx: Context, job: Job): Promise<Outcome> {
	let runTest = true;
	for (;;) {
		if (runTest) {
			log(ctx, `Running the project test: ${commandLabel(ctx.project.test)}`);
			const test = await verify(ctx.project.test, ctx.cwd, ctx.project.testTimeoutSec, () => nowOf(ctx));
			job.lastTest = { ...test, sha: await g.head(ctx.cwd) };
			job.timing.testMs += test.durationMs;
			if (!job.calibrationRecorded) {
				// Só a primeira rodada conta: é ela que diz se a confiança declarada acertou. Passo pulado não conta.
				const file = ctx.calibrationPath ?? calibrationFile();
				const confidences = job.steps.filter((s) => s.status !== 'skipped').map((s) => s.confidence);
				saveCalibration(recordOutcome(loadCalibration(file), confidences, test.passed), file);
				job.calibrationRecorded = true;
			}
			save(ctx, job);
			if (test.passed) {
				const reviewed = await reviewWhenAsked(ctx, job);
				if (reviewed === 'halted') return 'halted';
				if (reviewed === 'retest') {
					runTest = true;
					continue;
				}
				transition(job, 'passed', nowOf(ctx), `test passed: ${test.command}`);
				save(ctx, job);
				if (reviewOpen(job)) {
					log(ctx, `Test passed, but the review by ${job.review?.provider} found problems in ${job.branch}:\n${job.review?.problems.map((p) => `  - ${p}`).join('\n')}`);
				} else {
					log(ctx, `Test passed. Branch ${job.branch} is ready.`);
				}
				return 'continue';
			}
			log(ctx, `Test failed (${test.timedOut ? 'timeout' : `exit ${String(test.exitCode)}`}).`);
			// A árvore estava limpa antes do teste: o que mudou foi ele. Um reparo commitaria esses arquivos.
			const left = await g.changedFiles(ctx.cwd);
			if (left.length) {
				return stopForHuman(ctx, job, `the project test leaves files behind (${left.join(', ')}); add them to .gitignore (or .git/info/exclude) and delete them, or a repair would commit them, then resume`, { code: 'test_dirty' });
			}
		}
		if (job.repairCycles >= ctx.project.maxRepairCycles) {
			return stopForHuman(ctx, job, `the test still fails after ${job.repairCycles} repair cycle(s); branch ${job.branch} is kept`, { code: 'test_failed' });
		}
		const cycle = job.repairCycles + 1;
		if (job.state !== 'blocked_test') transition(job, 'blocked_test', nowOf(ctx), `test failed; repair ${cycle}`);
		save(ctx, job);
		const outcome = await repairOnce(ctx, job, cycle);
		if (outcome === 'halted') return 'halted';
		job.repairCycles = cycle;
		save(ctx, job);
		runTest = outcome === 'committed';
	}
}

// ---------------------------------------------------------------- entradas

export interface RunOptions {
	/** Descarta mudanças deixadas por um passo interrompido, só no branch da própria tarefa. */
	discard?: boolean;
	/** Abre o PR depois do teste verde. Fica gravado na tarefa, então `resume` continua pedindo. */
	pr?: boolean;
	/** Desiste do PR pedido antes (`--no-pr`): a tarefa termina no teste verde. */
	noPr?: boolean;
	/** Pula um passo que ainda não foi commitado antes de seguir. */
	skip?: string;
	/** Troca o modelo preferido da tarefa a partir daqui. */
	provider?: ProviderId;
}

// ---------------------------------------------------------------- PR

/** Recusa antes de qualquer chamada de modelo: sem `gh` com login, `--pr` gastaria cota à toa. */
async function ensurePublisher(ctx: Context): Promise<void> {
	if (!ctx.publisher) throw new Error('--pr needs a publisher, and none is configured');
	const status = await ctx.publisher.available();
	if (!status.ok) throw new Error(`--pr cannot open a pull request: ${status.reason ?? 'gh is unavailable'}`);
}

/** Envia o branch e abre o PR. Uma falha deixa a tarefa em `passed`, com o motivo, para `resume --pr`. */
async function publish(ctx: Context, job: Job): Promise<void> {
	try {
		if (!ctx.publisher) throw new Error('no publisher configured');
		// O corpo do PR diz que o teste passou no último commit: um commit novo no branch, depois do teste, não vai junto.
		const tip = (await g.git(ctx.cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${job.branch}`], true)).stdout.trim();
		if (job.lastTest?.sha && tip && tip !== job.lastTest.sha) {
			throw new Error(`${job.branch} has commits after the tested one (${job.lastTest.sha.slice(0, 8)}), and the pull request only leaves from the commit that passed the test: move those commits to another branch and run \`orquestra resume ${job.id} --pr\` again, or open the PR yourself`);
		}
		// O `git push` roda o `pre-push` da pessoa. Um hook que a tarefa mudou rodaria sem ninguém ter olhado.
		// Um commit que não passou pelas conferências (feito pelo worker, retomado depois) pode ter levado um segredo.
		const secrets = (await g.filesChangedSince(ctx.cwd, job.baseCommit, job.branch)).filter((f) => isDenied(f, ctx.project.deny));
		if (secrets.length) {
			throw new Error(`the branch changes files on the deny list (${secrets.join(', ')}); they never leave the machine through a pull request: remove them from ${job.branch} first`);
		}
		const hooks = await g.hookChangesSince(ctx.cwd, job.baseCommit, job.branch);
		if (hooks.length) {
			throw new Error(`the job changed git hooks (${hooks.join(', ')}), and git push would run them: review them, then push ${job.branch} and open the pull request yourself`);
		}
		log(ctx, `Pushing ${job.branch} and opening the pull request…`);
		const { url, reused } = await ctx.publisher.open(job, ctx.cwd);
		job.pr = { url };
		job.prError = undefined;
		transition(job, 'pr_open', nowOf(ctx), `${reused ? 'pull request already open' : 'pull request opened'}: ${url}`);
		log(ctx, `${reused ? 'Pull request already open' : 'Pull request opened'}: ${url}`);
	} catch (err) {
		job.prError = (err as Error).message;
		note(ctx, job, `could not open the pull request: ${job.prError}`);
		log(ctx, `The branch is tested; run \`orquestra resume ${job.id} --pr\` to try the pull request again.`);
	} finally {
		// Push e `gh` não são teste: o tempo deles fica fora do `test` do status.
		save(ctx, job);
	}
}

async function ensureCleanOnBranch(ctx: Context, job: Job, opts: RunOptions): Promise<void> {
	const dirty = await g.changedFiles(ctx.cwd);
	if (!dirty.length) {
		await g.switchToBranch(ctx.cwd, job.branch, job.baseCommit);
		return;
	}
	const onJobBranch = (await g.currentBranch(ctx.cwd)) === job.branch;
	if (opts.discard && onJobBranch) {
		await discard(ctx, job, 'leftovers');
		note(ctx, job, `discarded leftover changes: ${dirty.join(', ')}`);
		return;
	}
	throw new DirtyTreeError(
		dirty,
		onJobBranch
			? `They may be left over from an interrupted step. Commit or stash them, or run \`orquestra resume ${job.id} --discard\` to drop them.`
			: 'Commit or stash your work before running the job.',
	);
}

/** Leva a tarefa até onde der: teste verde, pausa por cota ou parada para a pessoa. */
export async function runJob(ctx: Context, job: Job, opts: RunOptions = {}): Promise<Job> {
	const lock = acquireLock(ctx.cwd, job.id);
	try {
		const repo = await lockRepository(ctx.cwd, job.id);
		try {
			return await drive(ctx, job, opts);
		} finally {
			repo.release();
		}
	} finally {
		lock.release();
	}
}

async function drive(ctx: Context, job: Job, opts: RunOptions): Promise<Job> {
	if (job.state === 'pr_open') return job;
	if (opts.noPr && job.wantPr && !job.pr) {
		job.wantPr = false;
		job.prError = undefined;
		note(ctx, job, 'pull request no longer wanted');
		save(ctx, job);
	}
	// O PR pedido agora é conferido antes de qualquer gravação: sem `gh`, nada muda e a tarefa segue como estava.
	if (opts.pr) await ensurePublisher(ctx);
	if (opts.pr && !job.wantPr) {
		job.wantPr = true;
		save(ctx, job);
	} else if (job.wantPr && !opts.pr && job.state !== 'passed') {
		// Pedido de antes: sem `gh` agora, os passos seguem e o PR espera um `resume --pr`.
		const status = await ctx.publisher?.available();
		if (!status?.ok) log(ctx, `gh is not ready (${status?.reason ?? 'no publisher'}); the pull request will wait for \`orquestra resume ${job.id} --pr\`.`);
	}
	if (job.state === 'passed') {
		// O push leva o ref do branch e o `gh` recebe `--head`: a árvore da pessoa e o checkout ficam como estão.
		if (job.wantPr && !job.pr) await publish(ctx, job);
		return job;
	}
	await g.excludeJobsDir(ctx.cwd);
	// Com `worktree` no projeto, daqui em diante tudo roda na worktree da tarefa; os jobs continuam na raiz.
	const work = await jobContext(ctx, job);
	if (!work) return job;
	ctx = work;
	if (!job.plan) {
		const dirty = await g.changedFiles(ctx.cwd);
		if (dirty.length) throw dirtyBeforePlanning(job, dirty);
		await startHere(ctx, job);
		if ((await planJob(ctx, job)) === 'halted') return job;
	}
	if (!job.planConfirmed) {
		const ok = ctx.confirmPlan ? await ctx.confirmPlan(job) : false;
		if (!ok) {
			save(ctx, job);
			log(ctx, `Plan saved. Nothing was edited. Run \`orquestra resume ${job.id}\` to confirm and start.`);
			return job;
		}
		// Antes de gravar a confirmação: com a árvore suja nada roda, e o plano continua editável e descartável.
		const dirty = await g.changedFiles(ctx.cwd);
		if (dirty.length) {
			if (onlyTestLeftovers(job, dirty)) return stopForTestLeftovers(ctx, job, dirty);
			// O teste na base não terminou (parado no meio): o que sobrou pode ser dele, não da pessoa.
			const interrupted = ctx.project.baselineTest && !job.baselineTest;
			throw new DirtyTreeError(dirty, interrupted
				? 'The base test did not finish (it was probably stopped): if it wrote these files, delete them or add them to .gitignore, then confirm again; if they are yours, commit or stash them.'
				: 'Commit or stash your work before running the job.');
		}
		// A pessoa commitou no mesmo branch depois do plano (o .gitignore que o teste na base pediu, por exemplo):
		// o branch nasce do commit novo, que contém o antigo, e o teste na base roda de novo nele.
		const headNow = await g.head(ctx.cwd);
		const branchNow = await g.currentBranch(ctx.cwd);
		const sameBranch = (branchNow === 'HEAD' ? undefined : branchNow) === job.startBranch;
		if (headNow !== job.baseCommit && sameBranch && (await g.isAncestor(ctx.cwd, job.baseCommit, headNow))) {
			await startHere(ctx, job);
		}
		// Teste na base que falta (a base mudou, ou ele foi parado no meio): roda uma vez, antes de confirmar.
		if (ctx.project.baselineTest && !job.baselineTest) {
			await runBaseline(ctx, job);
			const left = await g.changedFiles(ctx.cwd);
			if (left.length) return stopForTestLeftovers(ctx, job, left);
		}
		job.planConfirmed = true;
		note(ctx, job, 'plan confirmed');
		save(ctx, job);
	}
	// Passo commitado num branch que sumiu: recriar o branch refaria tudo calado. A pessoa decide.
	const committed = job.steps.filter((s) => s.commit).map((s) => s.id);
	if (committed.length && !(await g.branchExists(ctx.cwd, job.branch))) {
		stopForHuman(ctx, job, `branch ${job.branch} no longer exists, but step(s) ${committed.join(', ')} were committed on it; restore the branch and resume, or archive the job (orquestra archive ${job.id})`, { code: 'branch_missing' });
		return job;
	}
	// O teste na base deixou arquivos: sem `.gitignore` para eles, um reparo os commitaria. No branch da tarefa,
	// `--discard` os tira do caminho.
	const dirty = await g.changedFiles(ctx.cwd);
	if (dirty.length && onlyTestLeftovers(job, dirty)) {
		const discarding = opts.discard && (await g.currentBranch(ctx.cwd)) === job.branch;
		if (!discarding) return stopForTestLeftovers(ctx, job, dirty);
	}
	await ensureCleanOnBranch(ctx, job, opts);
	if (ctx.reloadProject) Object.assign(ctx, ctx.reloadProject(ctx.cwd));
	await reconcile(ctx, job);
	save(ctx, job);
	if ((await executeSteps(ctx, job)) === 'halted') return job;
	if ((await verifyAndRepair(ctx, job)) === 'halted') return job;
	if (job.wantPr && reviewOpen(job)) {
		// O PR sai só depois de alguém olhar: `resume --pr` (ou "Abrir PR" na aba) é essa decisão.
		job.prError = `the review found problems; check them, then open the pull request with \`orquestra resume ${job.id} --pr\``;
		note(ctx, job, 'pull request held back by the review');
		save(ctx, job);
	} else if (job.wantPr) {
		await publish(ctx, job);
	}
	// Tarefa pronta: o branch tem tudo, e a worktree só segurava o branch (a pessoa não conseguiria trocar para ele).
	// `job.state` mudou dentro das chamadas acima; o TypeScript ainda o vê como antes delas.
	const finished = ['passed', 'pr_open'].includes(job.state as string);
	if (ctx.store && finished && (await removeWorktree(ctx.store, job, ctx.worktreeRoot))) {
		note(ctx, job, `worktree removed; branch ${job.branch} is kept`);
		save(ctx, job);
	}
	return job;
}

/** Retomar: tenta de novo o mesmo modelo, nada é apagado e nenhum passo `done` é refeito. */
export async function resumeJob(ctx: Context, id: string, opts: RunOptions = {}): Promise<Job> {
	const lock = acquireLock(ctx.cwd, id);
	try {
		const repo = await lockRepository(ctx.cwd, id);
		try {
			const job = loadJob(ctx.cwd, id);
			// Sem `gh`, um `--pr` recusado não deixa nada mudado (perguntas, cota, passo pulado).
			if (opts.pr && job.state !== 'pr_open') await ensurePublisher(ctx);
			if (job.state === 'pr_open' || (job.state === 'passed' && !(opts.pr || job.wantPr))) {
				log(ctx, `Job ${id} is already ${job.state}.`);
				return job;
			}
			if (job.state === 'passed') {
				// Teste já verde: só falta o PR. Nada de modelo, nada de teste de novo.
				return await drive(ctx, job, opts);
			}
			// As conferências de árvore suja abaixo valem para onde a tarefa roda: a worktree, quando há uma.
			const work = await jobContext(ctx, job);
			if (!work) return job;
			ctx = work;
			if ((opts.skip || opts.provider) && job.planConfirmed) {
				// Pular e trocar de modelo só ficam gravados se a retomada consegue começar.
				const dirty = await g.changedFiles(ctx.cwd);
				const onJobBranch = (await g.currentBranch(ctx.cwd)) === job.branch;
				if (dirty.length && !(opts.discard && onJobBranch)) {
					throw new DirtyTreeError(dirty, onJobBranch
						? `They may be left over from an interrupted step. Commit or stash them, or run \`orquestra resume ${job.id} --discard\` to drop them.`
						: 'Commit or stash your work before running the job.');
				}
			}
			if (opts.skip) {
				const skipped = skipStep(job, opts.skip);
				note(ctx, job, `step ${skipped.id} skipped`);
			}
			if (opts.provider && opts.provider !== job.preferredProvider) {
				job.preferredProvider = opts.provider;
				note(ctx, job, `preferred model is now ${opts.provider}`);
			}
			if (!job.plan) {
				// Sem plano, retomar é planejar: com a árvore suja, nada muda (as perguntas continuam lá).
				const dirty = await g.changedFiles(ctx.cwd);
				if (dirty.length) throw dirtyBeforePlanning(job, dirty);
			}
			job.quota = {};
			for (const step of job.steps) if (step.status !== 'done') step.attempts = 0;
			// Sem plano, retomar é planejar de novo: as duas tentativas voltam, inclusive depois de um Parar no meio.
			if (!job.plan) job.planAttempts = 0;
			if (job.state === 'needs_human' && !job.plan) {
				if (job.questions?.length) {
					// Retomar sem responder: o planner segue com as melhores suposições e as diz no plano.
					addDialog(job, 'person', 'No answer. Plan with your best assumptions and state them in doneWhen.', nowOf(ctx));
					job.questions = undefined;
				}
			}
			note(ctx, job, 'resumed');
			save(ctx, job);
			return await drive(ctx, job, opts);
		} finally {
			repo.release();
		}
	} finally {
		lock.release();
	}
}

/**
 * Responde às perguntas do planner ou pede mudanças num plano ainda não confirmado. A fala entra na conversa,
 * o plano anterior fica de referência e o planner faz um plano novo. Nada é editado.
 */
export async function replanJob(ctx: Context, id: string, text: string, contextFiles: readonly string[] = [], from = ctx.cwd): Promise<Job> {
	if (!text.trim()) throw new Error('Say what to change in the plan, or answer the questions');
	const lock = acquireLock(ctx.cwd, id);
	try {
		const repo = await lockRepository(ctx.cwd, id);
		try {
			const job = loadJob(ctx.cwd, id);
			if (job.planConfirmed) throw new Error(`Job ${id} already started editing; its plan can no longer change`);
			// Um arquivo recusado para tudo antes de o plano mudar.
			const added = resolveAttachments(ctx.cwd, from, contextFiles, ctx.project.deny, job.attachments);
			const work = await jobContext(ctx, job);
			if (!work) return job;
			ctx = work;
			await g.excludeJobsDir(ctx.cwd);
			const dirty = await g.changedFiles(ctx.cwd);
			if (dirty.length) throw dirtyBeforePlanning(job, dirty);
			// Sem plano novo, o anterior volta como era: sem o pedido de mudança na conversa (pedir de novo não o repete)
			// nem os arquivos anexados com ele, e partindo do commit onde foi feito, com o teste na base dele.
			const kept = job.plan
				? { plan: job.plan, steps: job.steps, previousPlan: job.previousPlan, dialog: job.dialog, baseCommit: job.baseCommit,
					startBranch: job.startBranch, prBase: job.prBase, baselineTest: job.baselineTest, attachments: job.attachments }
				: undefined;
			await startHere(ctx, job);
			const restore = () => {
				if (!kept || job.plan) return false;
				Object.assign(job, kept);
				// O plano volta para a pessoa revisar: a espera da cota não continua correndo enquanto ela lê.
				if (job.timing.quotaSince) {
					job.timing.quotaWaitMs += Math.max(0, nowOf(ctx).getTime() - Date.parse(job.timing.quotaSince));
					job.timing.quotaSince = undefined;
				}
				return true;
			};
			if (job.plan) job.previousPlan = job.plan;
			addDialog(job, 'person', text, nowOf(ctx));
			if (added.length) job.attachments = [...(job.attachments ?? []), ...added];
			job.plan = undefined;
			job.steps = [];
			job.questions = undefined;
			job.planAttempts = 0;
			job.quota = {};
			note(ctx, job, 'replanning with the reply of the person');
			save(ctx, job);
			try {
				await planJob(ctx, job);
			} catch (err) {
				if (restore()) save(ctx, job);
				throw err;
			}
			// `planJob` pode ter gravado perguntas: o tipo não sabe disso depois do `undefined` acima.
			const asked = job.questions as string[] | undefined;
			// Sem plano novo (cota, nenhum modelo, plano inválido): o anterior volta, e ainda pode ser confirmado.
			if (!asked?.length && restore()) {
				note(ctx, job, 'no new plan came out; the previous plan is back and the change was not applied');
				save(ctx, job);
			}
			return job;
		} finally {
			repo.release();
		}
	} finally {
		lock.release();
	}
}
