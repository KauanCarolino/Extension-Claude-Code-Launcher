// Revisar: com o teste verde, o outro modelo lê o branch; os problemas que ele achar viram um reparo.
import { buildPacket, MAX_REVIEW_PROBLEMS } from '../budget';
import * as g from '../git';
import { transition } from '../job';
import { parseReviewReply } from '../plan';
import { commandLabel } from '../project';
import { otherProvider, pickProvider } from '../router';
import { parseResetAt } from '../reset';
import type { Job, ProviderId } from '../types';
import { callProvider, discardUsage, hitQuota } from './calls';
import { firstLine, log, modelFor, note, nowOf, save, stopForHuman, type Context } from './context';
import { repairOnce } from './repair';
import { checkoutMoved, discard, gitTouched } from './tree';

/** Duas revisões no máximo: a primeira, e outra depois do reparo que ela pediu. */
export const MAX_REVIEWS = 2;

/** A última revisão é do commit testado e achou problemas: o PR automático espera a pessoa. */
export function reviewOpen(job: Job): boolean {
	return !!job.review && !job.review.approved && job.review.sha === job.lastTest?.sha;
}

/** O modelo que fez mais passos: a revisão vai para o outro, que não escreveu o código. */
export function authorOf(job: Job): ProviderId {
	const count = new Map<ProviderId, number>();
	for (const s of job.steps) if (s.status === 'done' && s.provider) count.set(s.provider, (count.get(s.provider) ?? 0) + 1);
	let best: ProviderId = job.preferredProvider;
	let most = 0;
	for (const [id, n] of count) if (n > most) [best, most] = [id, n];
	return best;
}

export type ReviewOutcome = 'approved' | 'problems' | 'skipped' | 'halted';

/**
 * Uma revisão só leitura do branch testado. Ela nunca para a tarefa por conta própria: sem modelo, com cota ou
 * com resposta inválida, a tarefa segue sem revisão e o motivo fica nos eventos.
 */
export async function reviewOnce(ctx: Context, job: Job): Promise<ReviewOutcome> {
	const author = authorOf(job);
	const prefer = otherProvider(author, ctx.providers) ?? author;
	for (;;) {
		const reviewers = job.teamPlanner ? ctx.providers.filter((p) => p.id !== author) : ctx.providers;
		const pick = await pickProvider(job, reviewers, { prefer });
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
export async function reviewWhenAsked(ctx: Context, job: Job): Promise<'done' | 'retest' | 'halted'> {
	if ((!ctx.project.review && !job.teamPlanner) || !job.lastTest?.sha) return 'done';
	// Problemas à vista antes de revisar: o conserto deste commit parou no meio (cota, Parar) e roda agora, sem pagar outra
	// revisão. Parado para a pessoa, não: ela já viu, e retomar repetiria o mesmo conserto sem fim.
	if (!reviewOpen(job) || job.state === 'needs_human') {
		if (job.review?.sha === job.lastTest.sha || (job.reviewRounds ?? 0) >= MAX_REVIEWS) return 'done';
		const outcome = await reviewOnce(ctx, job);
		if (outcome === 'halted') return 'halted';
		if (outcome !== 'problems') return 'done';
	}
	if (!job.review) return 'done';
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
