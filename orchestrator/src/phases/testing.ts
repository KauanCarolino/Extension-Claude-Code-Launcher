// Testar: o comando de teste do projeto decide. Vermelho pede um reparo; verde passa pela revisão, se houver.
import { calibrationFile, loadCalibration, recordOutcome, saveCalibration } from '../calibrate';
import { debug } from '../debug';
import * as g from '../git';
import { transition } from '../job';
import { commandLabel } from '../project';
import { validationChanges } from '../repair-check';
import type { Job } from '../types';
import { verify } from '../verify';
import { log, nowOf, save, stopForHuman, type Context, type Outcome } from './context';
import { repairOnce } from './repair';
import { reviewOpen, reviewWhenAsked } from './review';
import { noteIgnored } from './worktree';

export async function verifyAndRepair(ctx: Context, job: Job): Promise<Outcome> {
	let runTest = true;
	for (;;) {
		if (runTest) {
			job.lastTest = undefined;
			job.validationFiles = undefined;
			if ((await g.currentBranch(ctx.cwd)) !== job.branch) {
				return stopForHuman(ctx, job, `the checkout moved away from ${job.branch} before testing; return to the job branch and resume`, { code: 'checkout_changed' });
			}
			const before = await g.changedFiles(ctx.cwd);
			if (before.length) return stopForHuman(ctx, job, `the working tree must be clean before testing (${before.join(', ')}); keep or remove the changes, then resume`, { code: 'test_dirty' });
			const sha = await g.head(ctx.cwd);
			save(ctx, job);
			log(ctx, `Running the project test: ${commandLabel(ctx.project.test)}`);
			const test = await verify(ctx.project.test, ctx.cwd, ctx.project.testTimeoutSec, () => nowOf(ctx));
			job.timing.testMs += test.durationMs;
			await noteIgnored(ctx, job);
			if ((await g.currentBranch(ctx.cwd)) !== job.branch) {
				return stopForHuman(ctx, job, `the checkout moved away from ${job.branch} while testing; return to the job branch and resume`, { code: 'checkout_changed' });
			}
			if ((await g.head(ctx.cwd)) !== sha) {
				return stopForHuman(ctx, job, `the commit changed while testing ${sha.slice(0, 8)}; review the branch and resume to test it again`, { code: 'foreign_commit' });
			}
			const left = await g.changedFiles(ctx.cwd);
			if (left.length) {
				return stopForHuman(ctx, job, `the project test leaves files behind (${left.join(', ')}); review the changes, make sure the test leaves the working tree clean, then resume`, { code: 'test_dirty' });
			}
			job.lastTest = { ...test, sha };
			if (!job.calibrationRecorded) {
				// Só a primeira rodada conta: é ela que diz se a confiança declarada acertou. Passo pulado não conta.
				const file = ctx.calibrationPath ?? calibrationFile();
				const confidences = job.steps.filter((s) => s.status !== 'skipped').map((s) => s.confidence);
				try {
					saveCalibration(recordOutcome(loadCalibration(file), confidences, test.passed), file);
				} catch (err) {
					// Falhar ao gravar a calibração nunca para a tarefa.
					debug('saving the outcome of the first test to the calibration', err);
				}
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
				job.validationFiles = await validationChanges(ctx.cwd, job.baseCommit, sha, ctx.project.test);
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
