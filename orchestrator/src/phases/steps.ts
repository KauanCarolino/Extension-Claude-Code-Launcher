// Executar: um passo por vez, cada um num commit, com a correção no lugar e a guarda dos arquivos do passo.
import { buildPacket } from '../budget';
import { calibrationFile, loadCalibration, recordTurns, saveCalibration, type Calibration } from '../calibrate';
import { debug } from '../debug';
import * as g from '../git';
import { transition } from '../job';
import { isAllowed, isDenied } from '../project';
import { checkRepair, concernLines } from '../repair-check';
import { choosePath, pickProvider, stepExtraTurns, stepTurns } from '../router';
import { clipAtWord } from '../text';
import type { FlaggedRepair, Job, ProviderId, ReasonCode, RoutePath, RunResult, Step } from '../types';
import { runCommand } from '../verify';
import { blockForQuota, callProvider, discardUsage, hitQuota, summaryOf } from './calls';
import { firstLine, haltNoProvider, log, modelFor, note, nowOf, save, stopForHuman, type Context, type Outcome } from './context';
import { backupFiles, checkoutMoved, discard, gitTouched, noteMoved } from './tree';

/** Devolve ao que eram (com cópia) os arquivos mudados fora do passo e diz quais foram. */
async function revertOutside(ctx: Context, job: Job, step: Step, changed: string[]): Promise<string[]> {
	const outside = step.files.length ? changed.filter((f) => !isAllowed(f, step.files)) : [];
	if (!outside.length) return outside;
	// `pasta/`, com a barra, é um repositório que apareceu ali: o git não o devolve nem o apaga. Um submódulo vem sem ela e volta pelo checkout.
	const saved = backupFiles(ctx, job, `outside-${step.id}`, outside, (rel) => rel.endsWith('/'));
	await g.revertFiles(ctx.cwd, outside);
	note(ctx, job, `step ${step.id}: reverted the changes outside the step (${outside.join(', ')})${saved.dir ? `; a copy is in ${saved.dir}/` : ''}`);
	noteMoved(ctx, job, saved);
	return outside;
}

/** Falhas de tarefa no mesmo passo antes de parar para a pessoa. */
export const MAX_STEP_ATTEMPTS = 2;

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
	// As marcas vêm dos commits de reparo do branch, não só do job: uma parada entre o commit e a gravação do job
	// não perde a marca, e um reparo cujo commit saiu do branch (reescrito pela pessoa) não segura mais o PR.
	const flagged: FlaggedRepair[] = [];
	for (const c of commits.filter((c) => c.stepId.startsWith('repair-'))) {
		const check = checkRepair(await g.commitChanges(ctx.cwd, c.sha));
		if (!check.concerns.length) continue;
		const known = job.flaggedRepairs?.find((f) => f.sha === c.sha);
		flagged.push({ step: c.stepId, sha: c.sha, concerns: check.concerns, files: check.files, at: known?.at ?? nowOf(ctx).toISOString() });
		if (!known) note(ctx, job, `${c.stepId} needs a person before merge (read from its commit ${c.sha.slice(0, 8)}): ${concernLines(check).join('; ')}`);
	}
	job.flaggedRepairs = flagged.length ? flagged : undefined;
}

export async function shortCheck(ctx: Context): Promise<string | undefined> {
	if (!ctx.project.check) return undefined;
	const r = await runCommand(ctx.project.check, ctx.cwd, ctx.project.testTimeoutSec * 1000);
	if (r.exitCode === 0 && !r.timedOut) return undefined;
	// Vai para o motivo no card e para o prompt: uma linha gigante não pode encher nenhum dos dois.
	const tail = r.output.trim().split(/\r?\n/).slice(-5).map((l) => clipAtWord(l, 400)).join(' | ');
	return `short check failed (${r.timedOut ? 'timeout' : `exit ${String(r.exitCode)}`}): ${tail}`;
}

export interface Failure {
	code: ReasonCode;
	/** O que a pessoa vê no motivo. */
	text: string;
	/** O que a próxima tentativa recebe, quando difere do motivo. */
	retry?: string;
}

/** Falhas que uma segunda chamada corrige em cima das edições da primeira, em vez de jogá-las fora. */
export const FIXABLE: ReadonlySet<ReasonCode> = new Set<ReasonCode>(['check_failed', 'max_turns']);

/**
 * Guarda na calibração quantos turnos-base o passo pediu (só o Claude conta turnos). Relê o arquivo antes de
 * gravar, para não apagar o que outra tarefa gravou nele, e devolve a calibração nova.
 */
export function learnTurns(ctx: Context, route: RoutePath, step: Step, turns: number): Calibration | undefined {
	if ((route !== 'cheap' && route !== 'full') || !(turns > 0)) return undefined;
	try {
		const file = ctx.calibrationPath ?? calibrationFile();
		const cal = recordTurns(loadCalibration(file), route, turns - stepExtraTurns(step));
		saveCalibration(cal, file);
		return cal;
	} catch (err) {
		// Falhar ao gravar a calibração nunca para a tarefa.
		debug(`saving the turns of step ${step.id} to the calibration`, err);
		return undefined;
	}
}

export async function executeSteps(ctx: Context, job: Job): Promise<Outcome> {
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
				await revertOutside(ctx, job, step, changed);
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
				const outside = await revertOutside(ctx, job, step, changed);
				if (outside.length) changed = await g.changedFiles(ctx.cwd);
				if (!changed.length) failure = { code: 'outside_files', text: `changed only files outside the step: ${outside.join(', ')}` };
				else {
					const check = await shortCheck(ctx);
					if (check) failure = { code: 'check_failed', text: check };
					else {
						const after = await g.changedFiles(ctx.cwd);
						const extra = after.filter((f) => !changed.includes(f));
						if (!after.length) {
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
		step.commit = (await g.commitFiles(ctx.cwd, toCommit, step.title, job.id, step.id, { summary: step.summary })).sha;
		step.status = 'done';
		if (provider.id === 'claude' && step.turns) cal = learnTurns(ctx, route, step, step.turns) ?? cal;
		note(ctx, job, `step ${step.id} committed ${step.commit.slice(0, 8)}${fixed ? ' after fixing in place' : ''}${step.summary ? `: ${step.summary}` : ''}`);
		save(ctx, job);
	}
}
