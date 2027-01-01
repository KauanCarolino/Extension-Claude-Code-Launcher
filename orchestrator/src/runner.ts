// O dono do fluxo. Os modelos só executam o passo que ele entrega; quem commita e testa é ele.
// As fases ficam em `phases/`: planejar, executar, testar, reparar, revisar e publicar. Aqui ficam as entradas.
import * as g from './git';
import { acquireLock, archiveJob, dropJob, jobFile, loadJob, newJob, releaseQuotaBlocks, saveJob } from './job';
import { resolveAttachments } from './attach';
import { validationChanges } from './repair-check';
import type { Attachment, Job, ProviderId } from './types';
import { DirtyTreeError, lockRepository, log, note, nowOf, save, stopForHuman, type Context } from './phases/context';
import { ensurePublisher, publish } from './phases/publish';
import { addDialog, choosePrBase, planJob, runBaseline, skipStep, startHere } from './phases/planning';
import { reviewOpen } from './phases/review';
import { executeSteps, reconcile } from './phases/steps';
import { verifyAndRepair } from './phases/testing';
import { backupFiles, discard, dirtyBeforePlanning, noteMoved, onlyTestLeftovers, stopForTestLeftovers } from './phases/tree';
import { jobContext, removeWorktree, strayFiles } from './phases/worktree';

export { DirtyTreeError, lockRepository, type Context } from './phases/context';
export { summaryOf } from './phases/calls';
export { addDialog, MAX_DIALOG, MAX_DIALOG_TEXT, MAX_PLAN_ATTEMPTS, planJob, skipStep } from './phases/planning';
export { MAX_REVIEWS, reviewOpen } from './phases/review';
export { MAX_STEP_ATTEMPTS, reconcile } from './phases/steps';
export { jobContext, removeWorktree, worktreePath } from './phases/worktree';

export async function createJob(ctx: Context, request: string, provider?: ProviderId | 'team', attachments?: Attachment[]): Promise<Job> {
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
			preferredProvider: provider === 'team' ? 'codex' : provider ?? ctx.project.defaultProvider,
			now: nowOf(ctx),
		});
		if (provider === 'team') job.teamPlanner = 'claude';
		save(ctx, job);
		log(ctx, `Job ${job.id} created.`);
		return job;
	} finally {
		repo.release();
	}
}

export interface Closed {
	job: Job;
	/** Pasta, relativa à raiz, com o que a worktree tinha sem commit. */
	saved?: string;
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
			if (!job.planConfirmed) {
				// Apagar leva junto a pasta da tarefa: não há onde guardar, então quem guarda é o arquivamento.
				const stray = await strayFiles(ctx.cwd, job, ctx.worktreeRoot);
				if (stray.length) throw new Error(`The worktree of job ${id} has files that would be lost (${stray.slice(0, 10).join(', ')}): move them, or archive the job (orquestra archive ${id}), which keeps them`);
				await removeWorktree(ctx.cwd, job, ctx.worktreeRoot);
			}
			dropJob(ctx.cwd, id, { locked: true });
			return { job };
		}
		let saved: string | undefined;
		const dir = job.worktree;
		if (dir) {
			const files = await strayFiles(ctx.cwd, job, ctx.worktreeRoot);
			if (files.length) {
				const copy = backupFiles({ ...ctx, cwd: dir, store: ctx.cwd }, job, 'archive', files, () => true);
				// O arquivamento leva a pasta: a nota e a mensagem já dizem o caminho final.
				saved = copy.dir?.replace(/^\.orquestra\/jobs\//, '.orquestra/jobs/archive/');
				if (saved) note(ctx, job, `uncommitted worktree changes saved in ${saved}/`);
				noteMoved(ctx, job, { ...copy, dir: saved });
			}
		}
		if (await removeWorktree(ctx.cwd, job, ctx.worktreeRoot)) saveJob(ctx.cwd, job, nowOf(ctx));
		archiveJob(ctx.cwd, id, { locked: true });
		return { job, saved };
	} finally {
		lock.release();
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

/**
 * Segura o PR que precisa de uma pessoa antes: problemas que a revisão deixou, ou um reparo marcado (só apaga, ou
 * mexe em teste ou tradução: verde não prova conserto). Só `resume --pr` (ou "Abrir PR" na aba) o libera, e só
 * numa tarefa que já passou. Devolve se segurou. O motivo vai para `prError` e para os eventos uma vez, não a cada
 * `resume`.
 */
function holdPr(ctx: Context, job: Job): boolean {
	let reason: string;
	let event: string;
	if (reviewOpen(job)) {
		reason = `the review found problems; check them, then open the pull request with \`orquestra resume ${job.id} --pr\``;
		event = 'pull request held back by the review';
	} else if (job.teamPlanner && (!job.review || job.review.sha !== job.lastTest?.sha)) {
		reason = `no cross review of the tested commit; check the diff, then run \`orquestra resume ${job.id} --pr\``;
		event = 'pull request held back: cross review missing';
	} else if (job.flaggedRepairs?.length) {
		const which = job.flaggedRepairs.map((f) => `${f.step} (${f.sha.slice(0, 8)})`).join(', ');
		reason = `${which} ${job.flaggedRepairs.length === 1 ? 'needs' : 'need'} a person before merge (see \`orquestra status ${job.id}\`); check, then open the pull request with \`orquestra resume ${job.id} --pr\``;
		event = 'pull request held back: a repair needs a person';
	} else if (job.validationFiles?.length) {
		reason = `the branch changes test files or configuration (see \`orquestra diff ${job.id}\`); review the diff, then open the pull request with \`orquestra resume ${job.id} --pr\``;
		event = 'pull request held back: validation files changed';
	} else {
		return false;
	}
	if (job.prError === reason) {
		log(ctx, `The pull request is still held back: ${reason}`);
	} else {
		job.prError = reason;
		note(ctx, job, event);
		save(ctx, job);
	}
	return true;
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
		// O push leva o SHA testado e o `gh` recebe `--head`, sem trocar o checkout.
		// Um PR retido só sai com `--pr`, que é a decisão da pessoa: um `resume` sem ele não passa por cima da retenção.
		if (job.wantPr && !job.pr) {
			if (!job.validationFiles && job.lastTest?.sha) {
				job.validationFiles = await validationChanges(ctx.cwd, job.baseCommit, job.lastTest.sha, job.lastTest.command);
				save(ctx, job);
			}
			if (opts.pr || !holdPr(ctx, job)) await publish(ctx, job);
		}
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
	// Aqui nem `--pr` libera a retenção: ele veio antes de a pessoa ver o que a revisão ou o reparo trouxe.
	if (job.wantPr && !holdPr(ctx, job)) await publish(ctx, job);
	// Tarefa pronta: o branch tem tudo, e a worktree só segurava o branch (a pessoa não conseguiria trocar para ele).
	// `job.state` mudou dentro das chamadas acima; o TypeScript ainda o vê como antes delas.
	const finished = ['passed', 'pr_open'].includes(job.state as string);
	if (ctx.store && finished) {
		const stray = await strayFiles(ctx.store, job, ctx.worktreeRoot);
		if (stray.length) {
			note(ctx, job, `worktree kept in ${job.worktree}, it has files that would be lost (${stray.slice(0, 10).join(', ')}); archive the job to keep them and remove it`);
			save(ctx, job);
		} else if (await removeWorktree(ctx.store, job, ctx.worktreeRoot)) {
			note(ctx, job, `worktree removed; branch ${job.branch} is kept`);
			save(ctx, job);
		}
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
			// Uma tarefa é sempre local. A que veio num commit foi escrita por outra pessoa, já com o plano "confirmado".
			if (await g.isTracked(ctx.cwd, jobFile(ctx.cwd, id))) {
				throw new Error(`Job ${id} is committed in this repository, so it may not be yours; it will not run. If it is, run \`git rm --cached .orquestra/jobs/${id}.json\` and resume again`);
			}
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
			if (opts.provider && job.teamPlanner && !job.plan) {
				job.teamPlanner = opts.provider;
				note(ctx, job, `preferred planner is now ${opts.provider}`);
			} else if (opts.provider && opts.provider !== job.preferredProvider) {
				job.preferredProvider = opts.provider;
				note(ctx, job, `preferred model is now ${opts.provider}`);
			}
			if (!job.plan) {
				// Sem plano, retomar é planejar: com a árvore suja, nada muda (as perguntas continuam lá).
				const dirty = await g.changedFiles(ctx.cwd);
				if (dirty.length) throw dirtyBeforePlanning(job, dirty);
			}
			releaseQuotaBlocks(job, nowOf(ctx));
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
			releaseQuotaBlocks(job, nowOf(ctx));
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
