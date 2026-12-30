// Uma worktree por tarefa (`worktree` no projeto): criada, preparada pelo `setup` e tirada no fim.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as g from '../git';
import { commandLabel } from '../project';
import { warn } from '../debug';
import type { Job } from '../types';
import { verify } from '../verify';
import { log, note, nowOf, save, stopForHuman, type Context } from './context';

/** Pasta da worktree de uma tarefa: fora do repositório, para nenhuma ferramenta do projeto ver duas cópias do código. */
export function worktreePath(ctx: Pick<Context, 'cwd' | 'worktreeRoot'>, jobId: string): string {
	const root = ctx.worktreeRoot ?? path.join(os.homedir(), '.orquestra', 'worktrees');
	const repo = path.resolve(ctx.cwd);
	const tag = crypto.createHash('sha256').update(process.platform === 'win32' ? repo.toLowerCase() : repo).digest('hex').slice(0, 8);
	return path.join(root, `${path.basename(repo)}-${tag}`, jobId);
}

/**
 * Caminho comparável: o git escreve o nome longo, e o `os.tmpdir()` do Windows pode vir com o curto (`KAUAN~1`).
 * `realpath` resolve os dois quando a pasta existe; no Windows a caixa não conta.
 */
export function samePath(p: string): string {
	let full = path.resolve(p);
	try {
		full = fs.realpathSync.native(full);
	} catch {
		// Pasta que já não existe: fica o caminho como veio.
	}
	return process.platform === 'win32' ? full.toLowerCase() : full;
}

/** Worktrees que o git conhece neste repositório. */
export async function listWorktrees(root: string): Promise<Set<string>> {
	const out = (await g.git(root, ['worktree', 'list', '--porcelain'], true)).stdout;
	return new Set(out.split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => samePath(l.slice('worktree '.length))));
}

export async function isWorktree(root: string, dir: string): Promise<boolean> {
	return (await listWorktrees(root)).has(samePath(dir));
}

/**
 * O contexto em que a tarefa roda. Sem `worktree` no projeto, o próprio. Com ele, a worktree da tarefa (criada aqui
 * na primeira vez, no commit base ou no branch da tarefa, e preparada pelo `setup`), com os jobs ainda na raiz.
 * `undefined`: o `setup` falhou e a tarefa parou para a pessoa.
 */
export async function jobContext(ctx: Context, job: Job): Promise<Context | undefined> {
	if (ctx.store || !ctx.project.worktree) return ctx;
	const root = ctx.cwd;
	const dir = job.worktree ?? worktreePath(ctx, job.id);
	const known = await isWorktree(root, dir);
	if (!known) {
		if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
			throw new Error(`${dir} exists and is not a worktree of this repository; move it away and resume`);
		}
		fs.mkdirSync(path.dirname(dir), { recursive: true });
		await g.git(root, ['worktree', 'prune']);
		// Tarefa que já tem branch (a worktree sumiu no meio): a nova parte dele, com os passos já commitados.
		const onBranch = job.planConfirmed && (await g.branchExists(root, job.branch));
		await g.git(root, onBranch ? ['worktree', 'add', dir, job.branch] : ['worktree', 'add', '--detach', dir, job.baseCommit]);
		job.worktree = undefined;
		note(ctx, job, `worktree created in ${dir}`);
	}
	const work: Context = { ...ctx, cwd: dir, store: root };
	if (!job.worktree) {
		// `worktree` só fica gravado depois do `setup`: um que falhou roda de novo na retomada.
		if (ctx.project.setup) {
			log(ctx, `Preparing the worktree: ${commandLabel(ctx.project.setup)}`);
			const setup = await verify(ctx.project.setup, dir, ctx.project.testTimeoutSec, () => nowOf(ctx));
			job.timing.testMs += setup.durationMs;
			if (!setup.passed) {
				stopForHuman(ctx, job, `the setup command failed in the worktree ${dir} (${setup.timedOut ? 'timeout' : `exit ${String(setup.exitCode)}`}): fix \`setup\` in .orquestra/project.json, or the project, then resume. Last lines:\n${setup.tail.split('\n').slice(-10).join('\n')}`, { code: 'setup_failed' });
				return undefined;
			}
			// O que o setup gerou (node_modules, build) tem de estar no .gitignore, ou viraria mudança do primeiro passo.
			const left = await g.changedFiles(dir);
			if (left.length) {
				stopForHuman(ctx, job, `the setup command leaves files in the worktree that git sees (${left.slice(0, 10).join(', ')}): add them to .gitignore, commit it and resume`, { code: 'setup_failed' });
				return undefined;
			}
		}
		job.worktree = dir;
		await noteIgnored(work, job);
		save(ctx, job);
	}
	return work;
}

/**
 * Guarda o que o projeto gera e o git ignora, para não confundir com arquivo da pessoa.
 * shortcut: um arquivo ignorado salvo pela pessoa enquanto o teste roda entra na lista; comparar datas se acontecer.
 */
export async function noteIgnored(ctx: Context, job: Job): Promise<void> {
	if (ctx.store) job.ignored = await g.ignoredFiles(ctx.cwd);
}

/** O que há na worktree da tarefa e seria perdido com ela: sem commit, ou ignorado que o projeto não gerou. */
export async function strayFiles(root: string, job: Job, worktreeRoot?: string): Promise<string[]> {
	const dir = job.worktree;
	// Só a pasta da própria tarefa: o caminho vem de um arquivo que pode ter chegado com o repositório.
	if (!dir || !fs.existsSync(dir) || samePath(dir) !== samePath(worktreePath({ cwd: root, worktreeRoot }, job.id))) return [];
	const known = new Set(job.ignored);
	const ignored = job.ignored ? (await g.ignoredFiles(dir)).filter((file) => !known.has(file)) : [];
	return [...(await g.changedFiles(dir)), ...ignored];
}

/** Tira a worktree da tarefa, se houver. O branch fica. Chamado no fim da tarefa, ao descartar e ao arquivar. */
export async function removeWorktree(root: string, job: Job, worktreeRoot?: string): Promise<boolean> {
	// Sem `worktree` gravado, pode haver uma pela metade (setup que falhou) no lugar de sempre.
	const own = worktreePath({ cwd: root, worktreeRoot }, job.id);
	const dir = job.worktree ?? own;
	if (samePath(dir) !== samePath(own)) {
		// O caminho vem do arquivo da tarefa, que pode ter chegado com o repositório: `"."` apagaria o projeto inteiro.
		warn(`${dir} is not the worktree folder of job ${job.id} (${own}), so it was left alone; remove it yourself if you do not need it`);
		return false;
	}
	const known = await isWorktree(root, dir);
	if (!job.worktree && !known) return false;
	if (known) {
		const removed = await g.git(root, ['worktree', 'remove', '--force', dir], true);
		// No Windows um arquivo aberto (um editor, um antivírus) segura a pasta: o git desiste e a pasta sai à mão.
		if (removed.code !== 0) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
	} else if (fs.existsSync(dir)) {
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
	}
	await g.git(root, ['worktree', 'prune'], true);
	job.worktree = undefined;
	return true;
}
