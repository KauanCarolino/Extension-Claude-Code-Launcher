// O que todas as fases dividem: o contexto da tarefa, o relógio, o registro e as paradas.
import * as g from '../git';
import { acquireRepoLock, saveJob, transition, type Lock, type StopDetail } from '../job';
import type { Publisher } from '../pr';
import type { Job, ProjectConfig, Provider, ProviderId, RoutePath, RunResult } from '../types';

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

export type Outcome = 'continue' | 'halted';

export const nowOf = (ctx: Context) => (ctx.now ? ctx.now() : new Date());

export function log(ctx: Context, message: string): void {
	ctx.log?.(message);
}

/** Onde o job é gravado: a raiz do repositório, também quando a tarefa roda numa worktree. */
export const storeOf = (ctx: Context) => ctx.store ?? ctx.cwd;

export function save(ctx: Context, job: Job): void {
	saveJob(storeOf(ctx), job, nowOf(ctx));
}

export function note(ctx: Context, job: Job, text: string): void {
	job.events.push({ at: nowOf(ctx).toISOString(), state: job.state, note: text });
	log(ctx, text);
}

export function firstLine(result: RunResult): string {
	const text = [result.error, result.stderr, result.output].filter(Boolean).join('\n');
	const line = text.split(/\r?\n/).find((l) => l.trim()) ?? '';
	return line.trim().slice(0, 200) || `exit code ${String(result.exitCode)}`;
}

/** `--model` do caminho no CLI escolhido, quando o `project.json` define um. */
export function modelFor(ctx: Context, provider: ProviderId, route: RoutePath): string | undefined {
	return ctx.project.models[provider]?.[route];
}

/** Lock da árvore de trabalho, em `.git/orquestra.lock`: nada é criado na árvore antes de saber se dá para seguir. */
export async function lockRepository(cwd: string, owner: string): Promise<Lock> {
	return acquireRepoLock(await g.gitPath(cwd, 'orquestra.lock'), owner);
}

/** Sem modelo para seguir: pausa por cota, ou para a pessoa se nenhum modelo sequer está instalado. */
export function haltNoProvider(ctx: Context, job: Job, reasons: string[]): Outcome {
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

export function stopForHuman(ctx: Context, job: Job, reason: string, detail: StopDetail = {}): Outcome {
	transition(job, 'needs_human', nowOf(ctx), reason, detail);
	save(ctx, job);
	log(ctx, `Needs a person: ${reason}`);
	return 'halted';
}
