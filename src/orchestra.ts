/**
 * Aba do orquestrador: a parte sem VS Code. Acha a CLI `orquestra`, monta os argumentos de cada ação
 * e lê os jobs de `.orquestra/jobs/`. Quem planeja, edita, commita, testa e abre o PR é sempre a CLI,
 * num processo separado: a extensão só envia o pedido e mostra o estado.
 */
import { execFile, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { t } from './i18n';

export const PROVIDERS = ['claude', 'codex'] as const;
export type OrchestraProvider = typeof PROVIDERS[number];

/** Teto do pedido digitado na aba. O planner recebe isso quase literalmente. */
export const MAX_REQUEST = 8000;

export interface CliCommand {
	/** Executável: o node, ou o próprio `orquestra` quando ele não é um script. */
	file: string;
	/** Argumentos antes dos da ação (o caminho do `cli.js`, quando roda pelo node). */
	prefix: string[];
	/** De onde veio, para a mensagem de ajuda. */
	source: 'setting' | 'workspace' | 'bundled' | 'path';
	/** Rodar o Electron do editor como node (só quando não há `node` no PATH). */
	electronAsNode?: boolean;
}

export interface CliLookup {
	setting: string | undefined;
	/** Pasta da extensão: em desenvolvimento, o orquestrador compilado fica em `orchestrator/out`. */
	extensionPath: string;
	/** `orquestra` no PATH, já resolvido. */
	onPath: string | undefined;
	/** `node` no PATH; sem ele, `fallbackNode` roda como node. */
	node: string | undefined;
	fallbackNode: string;
	platform: string;
	exists?: (file: string) => boolean;
	realpath?: (file: string) => string;
	mtime?: (file: string) => number;
}

const isScript = (file: string) => /\.(?:c|m)?js$/i.test(file);

/** Caminho do `cli.js` atrás do `orquestra.cmd` que o `npm link` cria no Windows. */
function windowsShimTarget(shim: string, exists: (file: string) => boolean): string | undefined {
	const candidate = path.win32.join(path.win32.dirname(shim), 'node_modules', 'orquestra', 'out', 'src', 'cli.js');
	return exists(candidate) ? candidate : undefined;
}

/**
 * A CLI que a aba usa, na ordem: a opção `claudeCodeLauncher.orchestrator.cliPath` (só da máquina), o
 * orquestrador compilado ao lado da extensão (desenvolvimento), a CLI que vai dentro do `.vsix`
 * (`dist/orchestrator/cli.js`) e o `orquestra` do PATH. Nunca passa por shell.
 */
export function resolveCli(lookup: CliLookup): CliCommand | undefined {
	const exists = lookup.exists ?? ((file: string) => fs.existsSync(file));
	const realpath = lookup.realpath ?? ((file: string) => fs.realpathSync(file));
	const viaNode = (script: string, source: CliCommand['source']): CliCommand => lookup.node
		? { file: lookup.node, prefix: [script], source }
		: { file: lookup.fallbackNode, prefix: [script], source, electronAsNode: true };
	const setting = lookup.setting?.trim();
	if (setting) {
		// O teste de caminho absoluto segue a plataforma da busca, não a de quem roda o código.
		const absolute = lookup.platform === 'win32' ? path.win32.isAbsolute(setting) : path.posix.isAbsolute(setting);
		if (!absolute || !exists(setting)) { return undefined; }
		if (isScript(setting)) { return viaNode(setting, 'setting'); }
		if (lookup.platform === 'win32' && /\.(?:cmd|bat)$/i.test(setting)) {
			// Sem shell, o Windows não roda um .cmd: vale o script atrás do shim do npm, ou nada.
			const script = windowsShimTarget(setting, exists);
			return script ? viaNode(script, 'setting') : undefined;
		}
		return { file: setting, prefix: [], source: 'setting' };
	}
	const bundled = path.join(lookup.extensionPath, 'orchestrator', 'out', 'src', 'cli.js');
	// A do pacote vem antes da do PATH: é da mesma versão da extensão, então lê e grava o mesmo formato de job.
	const packaged = path.join(lookup.extensionPath, 'dist', 'orchestrator', 'cli.js');
	const mtime = lookup.mtime ?? ((file: string) => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } });
	if (exists(bundled) && exists(packaged)) {
		// As duas em desenvolvimento: vale a compilada por último (o `npm run watch` só renova a do dist).
		return mtime(packaged) > mtime(bundled) ? viaNode(packaged, 'bundled') : viaNode(bundled, 'workspace');
	}
	if (exists(bundled)) { return viaNode(bundled, 'workspace'); }
	if (exists(packaged)) { return viaNode(packaged, 'bundled'); }
	if (!lookup.onPath) { return undefined; }
	let target = lookup.onPath;
	try { target = realpath(lookup.onPath); } catch { /* fica o caminho do PATH */ }
	if (isScript(target)) { return viaNode(target, 'path'); }
	if (lookup.platform === 'win32' && /\.(?:cmd|bat)$/i.test(target)) {
		// Um .cmd só roda pelo cmd.exe; o script atrás dele roda direto pelo node.
		const script = windowsShimTarget(target, exists);
		return script ? viaNode(script, 'path') : undefined;
	}
	return { file: target, prefix: [], source: 'path' };
}

/**
 * Raiz do repositório que contém `folder`, como a CLI acha com `git rev-parse --show-toplevel`: a primeira pasta,
 * subindo, que tem `.git` (pasta, ou arquivo num worktree ou submódulo). A extensão não roda git. Sem `.git`,
 * a própria pasta, e a CLI recusa com a mensagem dela.
 */
export function repoRootOf(folder: string, exists: (file: string) => boolean = (file) => fs.existsSync(file)): string {
	let dir = path.resolve(folder);
	for (;;) {
		if (exists(path.join(dir, '.git'))) { return dir; }
		const parent = path.dirname(dir);
		if (parent === dir) { return path.resolve(folder); }
		dir = parent;
	}
}

/** Diretório do git da árvore em `root`: `.git` como pasta, ou o `gitdir:` de um `.git` arquivo (worktree, submódulo). */
export function gitDirOf(root: string): string | undefined {
	const dotGit = path.join(root, '.git');
	try {
		if (fs.statSync(dotGit).isDirectory()) { return dotGit; }
		const match = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
		return match ? path.resolve(root, match[1].trim()) : undefined;
	} catch { return undefined; }
}

/**
 * Locks que citam o pid de uma CLI morta à força. No Windows o "Parar" usa `taskkill /F`, e a CLI não chega a
 * apagar os locks; o Windows reaproveita pids, e um lock com o pid de outro programa travaria o repositório.
 */
export function locksOwnedBy(root: string, pid: number): string[] {
	const files: string[] = [];
	const jobs = path.join(root, '.orquestra', 'jobs');
	try { for (const name of fs.readdirSync(jobs)) { if (name.endsWith('.lock')) { files.push(path.join(jobs, name)); } } } catch { /* sem jobs */ }
	const gitDir = gitDirOf(root);
	if (gitDir) { files.push(path.join(gitDir, 'orquestra.lock')); }
	return files.filter((file) => {
		try { return Number.parseInt(fs.readFileSync(file, 'utf8'), 10) === pid; } catch { return false; }
	});
}

/** Tempo que a CLI tem para encerrar o modelo e o teste depois do SIGTERM, antes do SIGKILL. */
export const STOP_GRACE_MS = 10_000;

/**
 * Mata a CLI. No Windows vai a árvore inteira; no resto, a CLI recebe SIGTERM e encerra o modelo e o teste ela mesma.
 * Uma CLI que não sai no prazo leva SIGKILL: sem isso, a aba ficaria em "parando" para sempre. Os locks que ela
 * deixar são apagados no fim da ação (ver `locksOwnedBy`).
 */
export function stopProcess(child: ChildProcess, graceMs = STOP_GRACE_MS, platform: string = process.platform): void {
	if (!child.pid || child.exitCode !== null || child.signalCode !== null) { return; }
	if (platform === 'win32') {
		execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => { /* já saiu */ });
		return;
	}
	child.kill('SIGTERM');
	const timer = setTimeout(() => {
		if (child.exitCode === null && child.signalCode !== 'SIGKILL') { child.kill('SIGKILL'); }
	}, graceMs);
	timer.unref?.();
	child.once('exit', () => clearTimeout(timer));
}

/** Id de job como a CLI cria (`20261126-a1b2c3`): nada que vire opção ou caminho. */
export function validJobId(id: unknown): id is string {
	return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) && !id.startsWith('-');
}

/** Id de passo como o planner dá (`1`, `2b`, `docs.1`): curto, e nunca uma opção da linha de comando. */
export function validStepId(id: unknown): id is string {
	return typeof id === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(id) && !id.startsWith('-');
}

/** Pedido digitado: texto com quebras de linha e tabs, sem outros caracteres de controle. */
export function validRequest(text: unknown): text is string {
	return typeof text === 'string' && text.trim().length > 0 && text.length <= MAX_REQUEST
		&& !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text);
}

export type OrchestraAction =
	| { kind: 'plan'; provider?: OrchestraProvider; context?: string[] }
	| { kind: 'replan'; id: string }
	| { kind: 'confirm'; id: string; pr: boolean; dropPr?: boolean }
	| { kind: 'resume'; id: string; discard: boolean; skip?: string; provider?: OrchestraProvider }
	| { kind: 'skip'; id: string; step: string }
	| { kind: 'pr'; id: string }
	| { kind: 'drop'; id: string }
	| { kind: 'archive'; id: string }
	| { kind: 'status'; id: string }
	| { kind: 'providers' };

/**
 * Argumentos da CLI para cada ação. Pedido e resposta vão pelo stdin (`--stdin`), nunca na linha de comando.
 * Só "Confirmar" leva `--yes`: um `resume` de job sem plano confirmado (planner que falhou, "planejar sem
 * responder") faz o plano e para nele, porque sem terminal a CLI não confirma nada sozinha.
 */
export function actionArgs(action: OrchestraAction): string[] {
	switch (action.kind) {
		case 'plan': return ['plan', '--stdin', ...(action.provider ? ['--provider', action.provider] : []),
			...(action.context ?? []).flatMap((file) => ['--context', file])];
		case 'replan': return ['replan', action.id, '--stdin'];
		case 'confirm': return ['resume', action.id, '--yes', ...(action.pr ? ['--pr'] : action.dropPr ? ['--no-pr'] : [])];
		case 'resume': return ['resume', action.id, ...(action.discard ? ['--discard'] : []),
			...(action.skip ? ['--skip', action.skip] : []), ...(action.provider ? ['--provider', action.provider] : [])];
		case 'skip': return ['skip', action.id, action.step];
		case 'pr': return ['resume', action.id, '--yes', '--pr'];
		case 'drop': return ['drop', action.id];
		case 'archive': return ['archive', action.id];
		case 'status': return ['status', action.id];
		case 'providers': return ['providers', '--json'];
	}
}

// ---------------------------------------------------------------- jobs

export interface JobStepView {
	id: string; title: string; files: string[]; context: string[]; doneWhen: string; status: string; provider?: string; commit?: string;
	confidence: number; risk: string; summary?: string; turns?: number; model?: string; route?: { path: string; maxTurns: number; ceiling?: number };
	turnLimitHits?: number;
}

export interface TestView { passed: boolean; command: string; exitCode: number | null; timedOut: boolean; durationMs: number }

/** O que a página recebe de cada job: só os campos que ela mostra, com tipos conferidos. */
export interface JobView {
	id: string; state: string; reason?: string; reasonCode?: string; reasonStep?: string; request: string; branch: string;
	/** Arquivos de contexto do pedido: o caminho no repositório, ou o nome de um arquivo de fora. O texto não vem. */
	attachments: Array<{ name: string; outside: boolean }>;
	/** Parado por cota: quando a primeira cota volta, se a mensagem de limite disse (ISO). */
	resumeAt?: string;
	/** Última revisão do branch. `current`: é do commit testado por último. */
	review?: { provider: string; approved: boolean; problems: string[]; current: boolean };
	/** Pasta da worktree da tarefa, enquanto ela existe. */
	worktree?: string;
	baseBranch: string; startBranch?: string; prBase?: string; preferredProvider?: string; plannerProvider?: string; createdAt: string; updatedAt: string;
	goal?: string; planConfirmed: boolean; questions: string[]; dialog: Array<{ from: 'planner' | 'person'; text: string }>;
	steps: JobStepView[]; repairCycles: number;
	lastTest?: TestView & { tail: string };
	baselineTest?: TestView & { leftovers: string[] };
	wantPr: boolean; prUrl?: string; prError?: string;
	timing: { modelMs: Record<string, number>; testMs: number; quotaWaitMs: number; quotaSince?: string; endedAt?: string };
	budget: { calls: number; reportedInputTokens?: number; reportedOutputTokens?: number; discardedInputTokens?: number; discardedOutputTokens?: number };
	providers: string[];
}

const str = (v: unknown, max = 4000): string | undefined => typeof v === 'string' ? v.slice(0, max) : undefined;
const num = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) ? v : 0;
const optNum = (v: unknown): number | undefined => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const strings = (v: unknown, count: number, max: number): string[] => Array.isArray(v)
	? v.filter((item): item is string => typeof item === 'string').slice(0, count).map((item) => item.slice(0, max)) : [];

/** Só links https de PR seguem para "abrir no navegador". */
export function safePrUrl(url: unknown): string | undefined {
	if (typeof url !== 'string' || url.length > 2048) { return undefined; }
	try { return new URL(url).protocol === 'https:' ? url : undefined; } catch { return undefined; }
}

function testView(raw: unknown): TestView | undefined {
	if (!raw || typeof raw !== 'object') { return undefined; }
	const t = obj(raw);
	return { passed: t.passed === true, command: str(t.command, 300) ?? '', exitCode: typeof t.exitCode === 'number' ? t.exitCode : null,
		timedOut: t.timedOut === true, durationMs: num(t.durationMs) };
}

/** A primeira cota que volta, entre as que disseram quando. Data inválida ou ausente não conta. */
function resumeAtView(raw: unknown): string | undefined {
	const times = Object.values(obj(raw)).map((q) => Date.parse(str(obj(q).resetsAt, 64) ?? '')).filter((n) => Number.isFinite(n));
	return times.length ? new Date(Math.min(...times)).toISOString() : undefined;
}

function reviewView(raw: unknown, testedSha: unknown): JobView['review'] {
	const r = obj(raw);
	if (typeof r.approved !== 'boolean' || typeof r.provider !== 'string') { return undefined; }
	return {
		provider: r.provider.slice(0, 16), approved: r.approved, problems: strings(r.problems, 5, 500),
		current: typeof r.sha === 'string' && r.sha === testedSha,
	};
}

function attachmentsView(raw: unknown): JobView['attachments'] {
	if (!Array.isArray(raw)) { return []; }
	return raw.slice(0, 20).map((value) => obj(value)).filter((a) => typeof a.path === 'string' && a.path)
		.map((a) => {
			const outside = typeof a.text === 'string' || !!a.image;
			const file = (a.path as string).replace(/\\/g, '/');
			return { name: (outside ? file.slice(file.lastIndexOf('/') + 1) : file).slice(0, 300), outside };
		});
}

/** Converte o JSON gravado pela CLI. Um arquivo de outra versão, ou ilegível, vira `undefined`. */
export function jobView(raw: unknown): JobView | undefined {
	const j = obj(raw);
	if (j.version !== 1 || !validJobId(j.id) || typeof j.state !== 'string') { return undefined; }
	const plan = obj(j.plan);
	const steps = Array.isArray(j.steps) ? j.steps.slice(0, 100).map((value): JobStepView => {
		const s = obj(value);
		const route = obj(s.route);
		return {
			id: str(s.id, 32) ?? '', title: str(s.title, 500) ?? '', files: strings(s.files, 50, 300), context: strings(s.context, 50, 300),
			doneWhen: str(s.doneWhen, 2000) ?? '', status: str(s.status, 16) ?? 'pending', provider: str(s.provider, 16), commit: str(s.commit, 64)?.slice(0, 8),
			confidence: num(s.confidence), risk: str(s.risk, 16) ?? '', summary: str(s.summary, 300), turns: optNum(s.turns), model: str(s.model, 64),
			route: typeof route.path === 'string' && optNum(route.maxTurns) !== undefined ? { path: route.path.slice(0, 16), maxTurns: num(route.maxTurns), ...(optNum(route.ceiling) ? { ceiling: num(route.ceiling) } : {}) } : undefined,
			turnLimitHits: optNum(s.turnLimitHits),
		};
	}) : [];
	const lastTest = testView(j.lastTest);
	const baseline = testView(j.baselineTest);
	const timing = obj(j.timing);
	const budget = obj(j.budget);
	const modelMs = Object.fromEntries(Object.entries(obj(timing.modelMs)).map(([k, v]) => [k, num(v)]));
	const pr = obj(j.pr);
	const dialog = Array.isArray(j.dialog) ? j.dialog.slice(-6).map((d) => obj(d))
		.filter((d) => (d.from === 'planner' || d.from === 'person') && typeof d.text === 'string')
		.map((d) => ({ from: d.from as 'planner' | 'person', text: (d.text as string).slice(0, 1000) })) : [];
	return {
		id: j.id, state: j.state, reason: str(j.reason, 1000), reasonCode: str(j.reasonCode, 32), reasonStep: str(j.reasonStep, 32),
		attachments: attachmentsView(j.attachments),
		resumeAt: j.state === 'blocked_quota' ? resumeAtView(j.quota) : undefined,
		review: reviewView(j.review, obj(j.lastTest).sha),
		worktree: typeof j.worktree === 'string' && j.worktree.length < 1000 && path.isAbsolute(j.worktree) ? j.worktree : undefined,
		request: str(j.request, 8000) ?? '', branch: str(j.branch, 300) ?? '', baseBranch: str(j.baseBranch, 300) ?? '',
		startBranch: str(j.startBranch, 300), prBase: str(j.prBase, 300), preferredProvider: str(j.preferredProvider, 16), plannerProvider: str(j.plannerProvider, 16),
		createdAt: str(j.createdAt, 64) ?? '', updatedAt: str(j.updatedAt, 64) ?? '',
		goal: str(plan.goal, 1000), planConfirmed: j.planConfirmed === true, questions: strings(j.questions, 3, 300), dialog,
		steps, repairCycles: num(j.repairCycles),
		lastTest: lastTest ? { ...lastTest, tail: str(obj(j.lastTest).tail, 4000) ?? '' } : undefined,
		baselineTest: baseline ? { ...baseline, leftovers: strings(obj(j.baselineTest).leftovers, 20, 300) } : undefined,
		wantPr: j.wantPr === true, prUrl: safePrUrl(pr.url), prError: str(j.prError, 1000),
		timing: { modelMs, testMs: num(timing.testMs), quotaWaitMs: num(timing.quotaWaitMs), quotaSince: str(timing.quotaSince, 64), endedAt: str(timing.endedAt, 64) },
		budget: { calls: num(budget.calls), reportedInputTokens: optNum(budget.reportedInputTokens), reportedOutputTokens: optNum(budget.reportedOutputTokens),
			discardedInputTokens: optNum(budget.discardedInputTokens), discardedOutputTokens: optNum(budget.discardedOutputTokens) },
		providers: [...new Set(steps.map((s) => s.provider).filter((p): p is string => !!p))],
	};
}

export const MAX_JOBS = 20;

/** Jobs da pasta, do mais novo para o mais antigo. Não chama a CLI: só lê os arquivos que ela grava. */
export async function readJobs(root: string, limit = MAX_JOBS): Promise<JobView[]> {
	const dir = path.join(root, '.orquestra', 'jobs');
	let names: string[];
	try { names = await fs.promises.readdir(dir); } catch { return []; }
	const jobs = await Promise.all(names.filter((n) => /^[A-Za-z0-9_-]+\.json$/.test(n)).map(async (name) => {
		try {
			const file = path.join(dir, name);
			// Um job tem poucos KB; um arquivo enorme ali não é do orquestrador.
			if ((await fs.promises.stat(file)).size > 2 * 1024 * 1024) { return undefined; }
			return jobView(JSON.parse(await fs.promises.readFile(file, 'utf8')));
		} catch { return undefined; }
	}));
	return jobs.filter((j): j is JobView => !!j).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
}

export type JobAction = 'confirm' | 'replan' | 'answer' | 'planAnyway' | 'drop' | 'resume' | 'discard' | 'skip' | 'switch' | 'chat'
	| 'pr' | 'openPr' | 'archive';

/** O modelo que trabalhava no ponto da parada, e o outro, para "tentar com o outro modelo". */
export function otherProviderOf(job: JobView): OrchestraProvider | undefined {
	// Sem passo (planner que falhou), o modelo que planejou por último; ele pode não ser o preferido, depois de uma cota.
	const current = job.steps.find((s) => s.id === job.reasonStep)?.provider ?? (job.goal === undefined ? job.plannerProvider : undefined) ?? job.preferredProvider;
	return PROVIDERS.find((p) => p !== current);
}

/** O passo onde a tarefa parou, se ainda dá para pulá-lo: sem commit, e não o último que sobrou (a CLI recusa). */
function skippableStep(job: JobView): JobStepView | undefined {
	const step = job.steps.find((s) => s.id === job.reasonStep && s.status !== 'done' && s.status !== 'skipped');
	return step && job.steps.some((s) => s !== step && s.status !== 'skipped') ? step : undefined;
}

/** Teto absoluto de turnos quando o job não diz o dele (jobs de antes do campo `route.ceiling`). */
const DEFAULT_TURN_CEILING = 40;

/** O passo parado já rodou com o teto absoluto de turnos: retomar dá os mesmos turnos, não o dobro. */
export function atTurnCeiling(job: JobView): boolean {
	const step = job.steps.find((s) => s.id === job.reasonStep);
	return !!step?.route && !!step.turnLimitHits && step.route.maxTurns * 2 ** (step.turnLimitHits - 1) >= (step.route.ceiling ?? DEFAULT_TURN_CEILING);
}

/** Ações que fazem sentido para o job, na ordem dos botões. `ready` diz quais modelos estão prontos agora. */
export function jobActions(job: JobView, ready: readonly string[] = PROVIDERS): JobAction[] {
	if (job.state === 'pr_open') { return job.prUrl ? ['openPr', 'archive'] : ['archive']; }
	if (job.state === 'passed') { return [job.prUrl ? 'openPr' : 'pr', 'archive']; }
	if (!job.planConfirmed) {
		if (job.reasonCode === 'questions' && job.questions.length) { return ['answer', 'planAnyway', 'drop']; }
		// Plano pronto e esperando: confirmar, pedir mudanças ou descartar. Sem plano (o planner falhou): tentar de novo ou descartar.
		if (job.goal !== undefined) { return ['confirm', 'replan', 'drop']; }
		// Planner que falhou: tentar de novo, ou com o outro modelo, se ele estiver pronto.
		const otherPlanner = otherProviderOf(job);
		const canSwitch = ['planner_failed', 'planner_invalid'].includes(job.reasonCode ?? '') && !!otherPlanner && ready.includes(otherPlanner);
		return canSwitch ? ['resume', 'switch', 'drop'] : ['resume', 'drop'];
	}
	const step = skippableStep(job);
	const other = otherProviderOf(job);
	// Trocar de modelo só vale para um passo: no reparo, quem escolhe o modelo é a ordem dos reparos.
	const extra = (...actions: JobAction[]): JobAction[] => actions.filter((a) => (a !== 'skip' || !!step) && (a !== 'switch' || (!!job.reasonStep && !!other && ready.includes(other))));
	switch (job.reasonCode) {
		case 'branch_missing': return ['archive'];
		case 'quota': return ['resume', 'discard', 'archive'];
		case 'no_change': return extra('skip', 'resume', 'chat', 'archive');
		case 'max_turns': case 'worker_failed': case 'outside_files': case 'check_failed': case 'denied_files':
			return extra('resume', 'switch', 'skip', 'chat', 'archive');
		case 'test_failed': return ['chat', 'resume', 'discard', 'archive'];
		case 'checkout_changed': case 'foreign_commit': return ['resume', 'discard', 'chat', 'archive'];
		// Retomar roda git (status, switch, reset), e um `core.fsmonitor` plantado rodaria junto: a aba não oferece.
		// Depois de conferir o .git, a pessoa retoma pelo terminal (`orquestra resume`).
		case 'git_touched': return ['archive'];
		case 'test_dirty': return ['resume', 'discard', 'archive'];
		default: return ['resume', 'discard', 'archive'];
	}
}

/**
 * Frase da parada no idioma da interface, com o que fazer. `reason` (o detalhe em inglês da CLI) continua
 * disponível como segunda linha. Código desconhecido, de uma CLI mais nova: só o detalhe.
 */
export function stopHint(job: JobView): string | undefined {
	const step = job.reasonStep ?? '';
	const skip = !!skippableStep(job);
	// Plano esperando confirmação com uma parada do planner: foi um "pedir mudanças" sem plano novo, e a CLI devolveu o anterior.
	if (!job.planConfirmed && job.goal !== undefined && ['quota', 'no_provider', 'planner_invalid', 'planner_failed', 'planner_edited'].includes(job.reasonCode ?? '')) {
		return t('O plano novo não saiu, então o pedido de mudança não foi aplicado: o plano abaixo é o anterior. Peça a mudança de novo quando o motivo abaixo estiver resolvido, ou confirme este plano como está.');
	}
	switch (job.reasonCode) {
		case 'questions': return t('O planner precisa de respostas antes de planejar. Responda abaixo, ou deixe que ele siga com as melhores suposições.');
		case 'planner_invalid': return t('O planner devolveu um plano inválido duas vezes. Tente de novo, ou reescreva o pedido com mais detalhes.');
		case 'planner_failed': return t('O planner falhou duas vezes antes de devolver um plano (tempo, turnos ou erro do CLI). Veja o detalhe abaixo e tente de novo, ou com o outro modelo.');
		case 'planner_edited': return t('Arquivos mudaram enquanto o planner lia o projeto. Ele não tem como escrever, então provavelmente são seus: commite, guarde ou desfaça e tente de novo.');
		case 'review_edited': return t('Arquivos mudaram enquanto o revisor lia o branch da tarefa. Ele não tem como escrever, então provavelmente são seus, e nada foi descartado: guarde (stash) ou desfaça e retome.');
		case 'no_provider': return t('Nenhum modelo está pronto. Confira o claude e o codex no topo da aba.');
		case 'quota': return t('Pausado pela cota do modelo. Retome quando ela voltar; o outro modelo assume se estiver pronto.');
		case 'max_turns':
			if (atTurnCeiling(job)) {
				return skip ? t('O passo {0} usou todos os turnos, e eles já estavam no teto: retomar dá os mesmos turnos. Tente com o outro modelo ou pule o passo.', step)
					: t('O passo {0} usou todos os turnos, e eles já estavam no teto: retomar dá os mesmos turnos. Tente com o outro modelo, ou arquive a tarefa e faça um pedido menor.', step);
			}
			return skip ? t('O passo {0} acabou no teto de turnos. Retomar dá o dobro de turnos; também dá para tentar com o outro modelo ou pular o passo.', step)
				: t('O passo {0} acabou no teto de turnos. Retomar dá o dobro de turnos; também dá para tentar com o outro modelo.', step);
		case 'no_change': return skip ? t('O modelo não mudou nenhum arquivo no passo {0}. Se não havia nada a mudar, pule o passo.', step)
			: t('O modelo não mudou nenhum arquivo no passo {0}. Se não havia nada a mudar, arquive a tarefa: ele é o único passo que sobrou no plano.', step);
		case 'outside_files': return step ? t('O passo {0} só mudou arquivos fora da lista dele. Eles foram revertidos, com uma cópia em .orquestra/jobs.', step)
			: t('Um reparo mudou arquivos fora do plano. As mudanças foram descartadas, com uma cópia em .orquestra/jobs.');
		case 'denied_files': return step ? t('O passo {0} tocou arquivos protegidos pela deny list. As mudanças foram descartadas.', step)
			: t('Um reparo tocou arquivos protegidos pela deny list. As mudanças foram descartadas.');
		case 'git_touched': return t('O modelo mexeu na configuração ou nos hooks do git enquanto trabalhava. Nada foi descartado: confira o .git/config e os hooks antes de rodar qualquer comando git neste repositório. Depois, retome pelo terminal com orquestra resume.');
		case 'check_failed': return t('A checagem curta ainda falhou depois do passo {0} e da correção no lugar. As mudanças foram descartadas.', step);
		case 'worker_failed': return t('O modelo falhou no passo {0}.', step);
		case 'foreign_commit': return t('Apareceu no branch da tarefa um commit que o orquestrador não criou. Revise o branch antes de retomar.');
		case 'checkout_changed': return t('O checkout mudou de branch enquanto o modelo trabalhava. Nada foi descartado: confira a árvore, volte ao branch da tarefa e retome.');
		case 'branch_missing': return t('O branch da tarefa não existe mais, e ele tinha passos commitados. Recupere o branch ou arquive a tarefa.');
		case 'test_failed': return t('O teste ainda falha depois dos reparos. Continue no chat do Claude Code com o contexto da tarefa.');
		case 'test_dirty': if (!job.planConfirmed) {
			return t('Apareceram arquivos na árvore durante o teste do projeto. Se o teste os escreve, ponha-os no .gitignore (ou em .git/info/exclude) e apague-os; se são seus, commite ou guarde. Depois confirme o plano de novo.');
		}
			return t('Apareceram arquivos na árvore durante o teste ou a checagem do projeto. Se o teste os escreve, ponha-os no .gitignore (ou em .git/info/exclude) e apague-os; se são seus, commite ou guarde. Depois retome.');
		case 'setup_failed': return t('O preparo da worktree (setup no .orquestra/project.json) falhou ou deixou arquivos que o git vê. Corrija o setup, ou ponha o que ele gera no .gitignore, e retome.');
		default: return undefined;
	}
}

/** Contexto para colar no chat do Claude Code quando a tarefa para: o que era, onde parou e o que falta. */
export function chatContext(job: JobView): string {
	const lines = [t('Continue esta tarefa do orquestrador no branch {0}.', job.branch), '', t('Pedido: {0}', job.request)];
	if (job.goal) { lines.push(t('Objetivo: {0}', job.goal)); }
	const files = job.attachments.filter((a) => !a.outside).map((a) => a.name);
	if (files.length) { lines.push(t('Arquivos de contexto: {0}', files.join(', '))); }
	if (job.worktree) { lines.push(t('A tarefa roda na worktree {0}: abra essa pasta para continuar nela.', job.worktree)); }
	if (job.review && !job.review.approved && job.review.current) {
		lines.push('', t('A revisão de {0} apontou:', job.review.provider), ...job.review.problems.map((p) => `- ${p}`));
	}
	if (job.reason) { lines.push(t('Onde parou: {0}', job.reason)); }
	const step = job.steps.find((s) => s.id === job.reasonStep);
	if (step) {
		lines.push('', t('Passo {0}: {1}', step.id, step.title), t('Pronto quando: {0}', step.doneWhen));
		if (step.files.length) { lines.push(t('Arquivos do passo: {0}', step.files.join(', '))); }
		if (step.context.length) { lines.push(t('Referências: {0}', step.context.join(', '))); }
	}
	const done = job.steps.filter((s) => s.status === 'done');
	if (done.length) { lines.push('', t('Já commitado:'), ...done.map((s) => (s.commit ? `- ${s.commit} ${s.title}` : `- ${s.title}`))); }
	if (job.lastTest && !job.lastTest.passed) {
		lines.push('', t('Último teste ({0}) falhou:', job.lastTest.command), '```', job.lastTest.tail.slice(-3000), '```');
	}
	return lines.join('\n');
}

export interface ProvidersView {
	providers: Array<{ id: string; ok: boolean; reason?: string }>;
	gh: { ok: boolean; reason?: string };
	defaultProvider?: string;
}

/** Só um resultado conclusivo bloqueia; nunca escolhe outro provedor pela pessoa. */
export function planProviderError(providers: ProvidersView | undefined, provider?: OrchestraProvider): string | undefined {
	const effective = provider ?? (providers?.defaultProvider === 'codex' ? 'codex' : 'claude');
	if (!providers || providers.providers.find((p) => p.id === effective)?.ok) { return undefined; }
	return t('O provedor {0} está indisponível. Escolha outro modelo disponível ou use Conferir de novo. Seu rascunho foi mantido.', effective);
}

/** Lê a saída de `orquestra providers --json`. */
export function parseProviders(stdout: string): ProvidersView | undefined {
	try {
		const raw = obj(JSON.parse(stdout.trim().split(/\r?\n/).pop() ?? ''));
		const providers = raw.providers;
		if (!Array.isArray(providers) || !PROVIDERS.every((id) => providers.filter((p: unknown) => obj(p).id === id && typeof obj(p).ok === 'boolean').length === 1) || typeof obj(raw.gh).ok !== 'boolean') { return undefined; }
		const status = (v: unknown) => { const s = obj(v); return { ok: s.ok === true, reason: str(s.reason, 500) }; };
		return {
			providers: providers.slice(0, 8).map((p) => ({ id: str(obj(p).id, 32) ?? '?', ...status(p) })),
			gh: status(raw.gh),
			defaultProvider: str(raw.defaultProvider, 32),
		};
	} catch { return undefined; }
}

/** Um modelo do Codex para a lista das configurações: o id que vai para `--model` e o nome que a pessoa vê. */
export interface CodexModelView { id: string; name: string; description?: string }

/** Teto da lista: o Codex mostra uma dúzia; mais que isso não é a lista dele. */
const MAX_CODEX_MODELS = 30;
/** O mesmo formato de nome que a CLI aceita em `models` (orchestrator/src/project.ts). */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;

/** Pasta do Codex, como o próprio CLI acha: `CODEX_HOME`, ou `~/.codex`. */
export function codexHome(env: Record<string, string | undefined>, home: string): string {
	const dir = env.CODEX_HOME?.trim();
	return dir && path.isAbsolute(dir) ? dir : path.join(home, '.codex');
}

/**
 * Modelos do `models_cache.json` que o Codex grava para a conta logada: só os que o seletor dele mostra
 * (`visibility: "list"`), na ordem dele (`priority`). Arquivo ausente, ilegível ou de outro formato: lista vazia,
 * e a aba volta ao campo de texto. Do arquivo só saem o id, o nome e a descrição; o resto fica onde está.
 */
export function parseCodexModels(text: string): CodexModelView[] {
	let models: unknown;
	try { models = obj(JSON.parse(text)).models; } catch { return []; }
	if (!Array.isArray(models)) { return []; }
	const seen = new Set<string>();
	return models.map((value) => obj(value))
		.filter((m): m is Record<string, unknown> & { slug: string } => m.visibility === 'list' && typeof m.slug === 'string' && MODEL_NAME.test(m.slug))
		.map((m, index) => ({ m, order: optNum(m.priority) ?? Number.MAX_SAFE_INTEGER, index }))
		.sort((a, b) => a.order - b.order || a.index - b.index)
		.filter(({ m }) => !seen.has(m.slug) && !!seen.add(m.slug))
		.slice(0, MAX_CODEX_MODELS)
		.map(({ m }) => {
			const description = str(m.description, 200)?.trim();
			return { id: m.slug, name: str(m.display_name, 80)?.trim() || m.slug, ...(description ? { description } : {}) };
		});
}

/** Última linha de erro da CLI (`orquestra: ...`), para a notificação. */
export function cliError(stderr: string): string | undefined {
	const line = stderr.split(/\r?\n/).reverse().find((l) => l.startsWith('orquestra: '));
	return line ? line.slice('orquestra: '.length).slice(0, 500) : undefined;
}

const PROJECT_DEFAULTS = {
	test: 'npm test', baseBranch: 'main', testTimeoutSec: 900, language: null,
	defaultProvider: 'claude', modelTimeoutSec: 1800, maxRepairCycles: 2,
	review: false, worktree: false, models: {},
};

function projectObject(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error(t('As configurações do projeto devem ser um objeto JSON.'));
	}
	return value as Record<string, unknown>;
}

/** Valores efetivos da CLI e valores explicitamente gravados, sem usar o template de criação. */
export function projectSettings(raw: unknown) {
	const original = projectObject(raw);
	const saved = Object.fromEntries(Object.keys(PROJECT_DEFAULTS)
		.filter((key) => original[key] !== undefined).map((key) => [key, original[key]]));
	return { ...PROJECT_DEFAULTS, ...saved, saved };
}

/** Mescla somente os campos enviados pelo formulário; não interpreta nem executa comandos. */
export function mergeProjectSettings(raw: unknown, patch: unknown): Record<string, unknown> {
	const original = projectObject(raw);
	const input = projectObject(patch);
	const next = { ...original };
	const invalid = (key: string): never => { throw new Error(t('Valor inválido para {0}.', key)); };
	for (const key of ['test', 'baseBranch', 'testTimeoutSec', 'language', 'defaultProvider', 'modelTimeoutSec', 'maxRepairCycles', 'review', 'worktree']) {
		const value = input[key];
		if (value === undefined) { continue; }
		switch (key) {
			case 'test':
				if (!(typeof value === 'string' && value.trim()) &&
					!(Array.isArray(value) && value.length > 0 && value.every((arg) => typeof arg === 'string'))) { invalid(key); }
				break;
			case 'baseBranch': if (typeof value !== 'string' || !value) { invalid(key); } break;
			case 'language':
				if (typeof value !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ()._-]{1,39}$/u.test(value.trim())) { invalid(key); }
				break;
			case 'defaultProvider': if (!PROVIDERS.includes(value as OrchestraProvider)) { invalid(key); } break;
			case 'testTimeoutSec': case 'modelTimeoutSec':
				if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 86400) { invalid(key); } break;
			case 'maxRepairCycles':
				if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 2) { invalid(key); } break;
			case 'review': case 'worktree': if (typeof value !== 'boolean') { invalid(key); } break;
		}
		next[key] = key === 'language' ? (value as string).trim() : value;
	}
	if (input.models !== undefined) {
		const models = projectObject(input.models);
		const chosen = { ...obj(original.models) };
		for (const [provider, routes] of Object.entries(models)) {
			if (!PROVIDERS.includes(provider as OrchestraProvider)) { invalid('models'); }
			const byRoute = { ...obj(chosen[provider]) };
			for (const [route, value] of Object.entries(projectObject(routes))) {
				if (!['plan', 'cheap', 'full', 'repair', 'review'].includes(route) || typeof value !== 'string' || (value && !MODEL_NAME.test(value))) {
					invalid(`models.${provider}.${route}`);
				}
				if (value) { byRoute[route] = value; } else { delete byRoute[route]; }
			}
			if (Object.keys(byRoute).length) { chosen[provider] = byRoute; } else { delete chosen[provider]; }
		}
		next.models = chosen;
	}
	return next;
}

/** Modelo inicial do `.orquestra/project.json`, com o teste adivinhado pelo `package.json`. */
export function projectTemplate(packageJson: string | undefined): string {
	let test = 'npm test';
	try {
		const scripts = obj(obj(JSON.parse(packageJson ?? '')).scripts);
		if (typeof scripts.test !== 'string') { test = 'echo "set the test command in .orquestra/project.json" && exit 1'; }
	} catch { /* sem package.json: fica npm test, para a pessoa trocar */ }
	// Projeto novo já nasce com a revisão cruzada: uma chamada a mais por tarefa, e o PR só sai aprovado ou com o aval da pessoa.
	return `${JSON.stringify({ test, baseBranch: 'main', maxRepairCycles: 2, defaultProvider: 'claude', allowBash: [], remote: 'origin', prDraft: false, review: true }, null, 2)}\n`;
}
