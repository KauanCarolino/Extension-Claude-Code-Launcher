// Reparar: depois de um teste vermelho (ou de uma revisão com problemas), um modelo conserta em cima do diff.
import { CAPS, buildPacket } from '../budget';
import * as g from '../git';
import { transition } from '../job';
import { isAllowed, isDenied } from '../project';
import { checkRepair, concernLines } from '../repair-check';
import { MAX_TURNS, otherProvider, pickProvider } from '../router';
import type { Job, ProviderId, RunResult, TestRecord } from '../types';
import { blockForQuota, callProvider, discardUsage, hitQuota, summaryOf } from './calls';
import { firstLine, haltNoProvider, log, modelFor, note, nowOf, save, stopForHuman, type Context } from './context';
import { checkoutMoved, discard, gitTouched } from './tree';

export type RepairResult = 'committed' | 'nochange' | 'halted';

/** `reviewProblems`: reparo pedido pela revisão, com o teste verde; sem ele, o reparo é do teste que falhou. */
export async function repairOnce(ctx: Context, job: Job, cycle: number, reviewProblems?: string[]): Promise<RepairResult> {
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
		// O corpo diz o que o commit muda pelo diff do índice; o resumo do worker vai junto, marcado como relato dele.
		const files = await g.stageFiles(ctx.cwd, changed);
		const check = checkRepair(files);
		const failures = reviewProblems ? [] : job.lastTest?.failures ?? [];
		const sha = await g.commitStaged(ctx.cwd, g.commitMessage(repairSubject(cycle, reviewProblems ? undefined : job.lastTest), job.id, `repair-${cycle}`,
			{ summary, files, failures, review: concernLines(check) }));
		note(ctx, job, `repair ${cycle} committed ${sha.slice(0, 8)}${summary ? `: ${summary}` : ''}`);
		if (check.concerns.length) {
			job.flaggedRepairs = [...(job.flaggedRepairs ?? []).filter((f) => f.step !== `repair-${cycle}`),
				{ step: `repair-${cycle}`, sha, concerns: check.concerns, files: check.files, at: nowOf(ctx).toISOString() }];
			note(ctx, job, `repair ${cycle} needs a person before merge: ${concernLines(check).join('; ')}`);
		}
		return 'committed';
	}
}

/**
 * Assunto do commit de um reparo: o teste que falhou, pelo nome, quando a saída do teste diz; senão, o comando.
 * Sem `test`, o reparo foi pedido pela revisão.
 */
export function repairSubject(cycle: number, test?: Pick<TestRecord, 'command' | 'exitCode' | 'timedOut' | 'failures'>): string {
	if (!test) return `Repair ${cycle}: address the review`;
	const names = test.failures ?? [];
	if (names.length === 1) return `Repair ${cycle}: fix failing test "${names[0]}"`;
	if (names.length > 1) return `Repair ${cycle}: fix "${names[0]}" and ${names.length - 1} more failing test${names.length > 2 ? 's' : ''}`;
	return `Repair ${cycle}: fix \`${test.command}\` (${test.timedOut ? 'timeout' : `exit ${String(test.exitCode)}`})`;
}
