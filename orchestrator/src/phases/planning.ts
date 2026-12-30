// Planejar: o planner (só leitura), a conversa sobre o plano, o teste na base e de onde a tarefa parte.
import { CAPS, buildPacket } from '../budget';
import { calibrationFile, loadCalibration, type Calibration } from '../calibrate';
import * as g from '../git';
import { transition } from '../job';
import { parsePlannerReply } from '../plan';
import { commandLabel } from '../project';
import { choosePath, MAX_TURNS, pickProvider, stepTurns } from '../router';
import type { Job, PlanStep, RunResult, Step } from '../types';
import { verify } from '../verify';
import { blockForQuota, callProvider, discardUsage, hitQuota } from './calls';
import { firstLine, haltNoProvider, log, modelFor, note, nowOf, save, stopForHuman, type Context, type Outcome } from './context';
import { jobContext, noteIgnored } from './worktree';

export const MAX_PLAN_ATTEMPTS = 2;

/** Falas guardadas da conversa sobre o plano; as mais antigas saem. */
export const MAX_DIALOG = 12;
/** Teto de uma fala: o mesmo do pedido digitado na aba. */
export const MAX_DIALOG_TEXT = 8000;

/** A pessoa ou o planner falou: a conversa volta ao planner no próximo plano. */
export function addDialog(job: Job, from: 'planner' | 'person', text: string, now: Date): void {
	job.dialog = [...(job.dialog ?? []), { from, text: text.trim().slice(0, MAX_DIALOG_TEXT), at: now.toISOString() }].slice(-MAX_DIALOG);
}

/** O PR vai para `baseBranch` quando a base da tarefa já está nele. Senão, para o branch de origem, para não levar commits alheios. */
export async function choosePrBase(ctx: Context, baseCommit: string, startBranch: string | undefined): Promise<string> {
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

/** A resposta do planner dá um plano ou perguntas? */
export function plannerReplied(ctx: Context, result: RunResult): boolean {
	try {
		parsePlannerReply(result.output, ctx.project.deny);
		return true;
	} catch {
		return false;
	}
}

export function routeFor(step: PlanStep, cal: Calibration): Step['route'] {
	const route = choosePath(step, cal);
	return { path: route, maxTurns: stepTurns(route, step, cal), ceiling: MAX_TURNS };
}

/**
 * Uma tarefa ainda não confirmada não editou nada. Quando o checkout mudou desde que ela foi criada, o plano
 * novo parte do que está no checkout agora: o branch da tarefa nasce desse commit, e o PR vai para onde ele mandar.
 */
export async function startHere(ctx: Context, job: Job): Promise<void> {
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

/** Teste no commit base, antes de qualquer edição. Avisa se ele já falha ou se deixa arquivos na árvore. */
export async function runBaseline(ctx: Context, job: Job): Promise<void> {
	log(ctx, `Running the project test on the base commit, before any edit: ${commandLabel(ctx.project.test)}`);
	const test = await verify(ctx.project.test, ctx.cwd, ctx.project.testTimeoutSec, () => nowOf(ctx));
	job.timing.testMs += test.durationMs;
	await noteIgnored(ctx, job);
	const leftovers = await g.changedFiles(ctx.cwd);
	job.baselineTest = leftovers.length ? { ...test, leftovers } : test;
	note(
		ctx,
		job,
		`base test ${test.passed ? 'passed' : `failed (${test.timedOut ? 'timeout' : `exit ${String(test.exitCode)}`})`}${leftovers.length ? `; files appeared while it ran: ${leftovers.join(', ')}` : ''}`,
	);
	save(ctx, job);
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
		const pick = await pickProvider(job, ctx.providers, { prefer: job.teamPlanner });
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
			job.steps = reply.plan.steps.map((s): Step => ({ ...s, status: 'pending', attempts: 0, route: routeFor(s, cal) }));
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
