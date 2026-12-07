// Testar: o comando de teste do projeto decide. Vermelho pede um reparo; verde passa pela revisão, se houver.
import { calibrationFile, loadCalibration, recordOutcome, saveCalibration } from '../calibrate';
import * as g from '../git';
import { transition } from '../job';
import { commandLabel } from '../project';
import type { Job } from '../types';
import { verify } from '../verify';
import { log, nowOf, save, stopForHuman, type Context, type Outcome } from './context';
import { repairOnce } from './repair';
import { reviewOpen, reviewWhenAsked } from './review';

export async function verifyAndRepair(ctx: Context, job: Job): Promise<Outcome> {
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
