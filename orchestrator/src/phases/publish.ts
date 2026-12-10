// Publicar: depois do teste verde, o orquestrador (nunca o worker) envia o branch e abre o PR.
import * as g from '../git';
import { transition } from '../job';
import { isDenied } from '../project';
import type { Job } from '../types';
import { log, note, nowOf, save, type Context } from './context';

/** Recusa antes de qualquer chamada de modelo: sem `gh` com login, `--pr` gastaria cota à toa. */
export async function ensurePublisher(ctx: Context): Promise<void> {
	if (!ctx.publisher) throw new Error('--pr needs a publisher, and none is configured');
	const status = await ctx.publisher.available();
	if (!status.ok) throw new Error(`--pr cannot open a pull request: ${status.reason ?? 'gh is unavailable'}`);
}

/** Envia o branch e abre o PR. Uma falha deixa a tarefa em `passed`, com o motivo, para `resume --pr`. */
export async function publish(ctx: Context, job: Job): Promise<void> {
	try {
		if (!ctx.publisher) throw new Error('no publisher configured');
		const tested = job.lastTest?.passed ? job.lastTest.sha : undefined;
		if (!tested) throw new Error('the pull request needs a passing test tied to a commit');
		// O corpo do PR diz que o teste passou no último commit: um commit novo no branch, depois do teste, não vai junto.
		const tip = (await g.git(ctx.cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${job.branch}`], true)).stdout.trim();
		if (!tip) throw new Error(`the branch ${job.branch} does not exist in this repository`);
		if (tip !== tested) {
			throw new Error(`${job.branch} has commits after the tested one or moved away from it (${tested.slice(0, 8)}); restore the tested branch before opening the pull request`);
		}
		// O `git push` roda o `pre-push` da pessoa. Um hook que a tarefa mudou rodaria sem ninguém ter olhado.
		// Um commit que não passou pelas conferências (feito pelo worker, retomado depois) pode ter levado um segredo.
		const secrets = (await g.changedPathsBetween(ctx.cwd, job.baseCommit, tested)).filter((f) => isDenied(f, ctx.project.deny));
		if (secrets.length) {
			throw new Error(`the branch changes files on the deny list (${secrets.join(', ')}); they never leave the machine through a pull request: remove them from ${job.branch} first`);
		}
		const hooks = await g.hookChangesSince(ctx.cwd, job.baseCommit, tested);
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
