// A árvore de trabalho: cópia antes de descartar, sobras do teste e as guardas do checkout e do `.git`.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as g from '../git';
import { jobsDir } from '../job';
import { isDenied } from '../project';
import type { Job, ReasonCode } from '../types';
import { DirtyTreeError, log, note, stopForHuman, storeOf, type Context } from './context';

/** Teto da cópia de segurança do que é descartado. */
const BACKUP_MAX_FILES = 200;
const BACKUP_MAX_FILE_BYTES = 5 * 1024 * 1024;
const BACKUP_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Guarda em `.orquestra/jobs/<id>.runs/discarded-…/` o que está para ser descartado. A árvore é a mesma em
 * que a pessoa trabalha: um arquivo que ela salvou durante o passo não se perde no `reset`. Arquivos da deny
 * list (para nenhum segredo ganhar uma cópia), grandes ou além do limite são movidos para lá em vez de copiados.
 * Uma falha para o comando: nada é descartado.
 */
export function backupFiles(ctx: Context, job: Job, label: string, files: string[], moveDir: (rel: string) => boolean = () => false): { dir?: string; moved: string[] } {
	try {
		const runs = path.join(jobsDir(storeOf(ctx)), `${job.id}.runs`);
		const base = `discarded-${String(job.budget.calls).padStart(3, '0')}-${label}`;
		let name = base;
		for (let n = 2; fs.existsSync(path.join(runs, name)); n++) name = `${base}-${n}`;
		const dir = path.join(runs, name);
		let total = 0;
		let copied = 0;
		const aside = files.slice(BACKUP_MAX_FILES);
		for (const rel of files.slice(0, BACKUP_MAX_FILES)) {
			if (isDenied(rel, ctx.project.deny)) {
				aside.push(rel);
				continue;
			}
			const source = path.join(ctx.cwd, rel);
			let stat: fs.Stats;
			try {
				stat = fs.lstatSync(source);
			} catch {
				continue;
			}
			if (!stat.isFile() || stat.size > BACKUP_MAX_FILE_BYTES || total + stat.size > BACKUP_MAX_BYTES) {
				aside.push(rel);
				continue;
			}
			const target = path.join(dir, rel);
			fs.mkdirSync(path.dirname(target), { recursive: true });
			fs.copyFileSync(source, target);
			total += stat.size;
			copied++;
		}
		// Só depois das cópias: uma cópia que falha deixa a árvore como estava.
		const moved = aside.filter((rel) => moveAside(path.join(ctx.cwd, rel), path.join(dir, rel), moveDir(rel)));
		return { dir: copied || moved.length ? path.relative(storeOf(ctx), dir).replace(/\\/g, '/') : undefined, moved };
	} catch (err) {
		throw new Error(`could not copy the files about to be discarded, so nothing was discarded (${(err as Error).message}); solve it and run the command again`);
	}
}

/**
 * Move um arquivo ou link. Pastas (submódulo, repositório aninhado) ficam, porque o `reset` e o `clean` não as
 * apagam; com `moveDir`, para quando a worktree inteira vai sair ou a pasta está fora do passo, vão junto.
 * Devolve `false` quando não havia o que mover.
 */
function moveAside(source: string, target: string, moveDir: boolean): boolean {
	const stat = fs.lstatSync(source, { throwIfNoEntry: false });
	if (!stat || (stat.isDirectory() && !moveDir)) return false;
	fs.mkdirSync(path.dirname(target), { recursive: true });
	try {
		fs.renameSync(source, target);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
		// Worktree em outro disco: copia, e o descarte tira o original.
		fs.cpSync(source, target, { recursive: true, verbatimSymlinks: true });
	}
	return true;
}

/** Tudo o que está sujo apareceu durante o teste na base. */
export function onlyTestLeftovers(job: Job, dirty: string[]): boolean {
	const leftovers = job.baselineTest?.leftovers ?? [];
	return leftovers.length > 0 && dirty.every((f) => leftovers.includes(f));
}

export function stopForTestLeftovers(ctx: Context, job: Job, dirty: string[]): Job {
	stopForHuman(ctx, job, `files appeared in the working tree while the base test ran (${dirty.join(', ')}): if the test writes them, add them to .gitignore (or .git/info/exclude) and delete them, or a repair would commit them; if they are yours, commit or stash them. Then resume`, { code: 'test_dirty' });
	return job;
}

/**
 * Árvore suja antes de planejar. Quando o que sobra é o que o teste na base deixou, a mensagem diz isso, em
 * vez de pedir para a pessoa commitar um trabalho que não é dela.
 */
export function dirtyBeforePlanning(job: Job, dirty: string[]): DirtyTreeError {
	return new DirtyTreeError(dirty, onlyTestLeftovers(job, dirty)
		? 'The project test left these files behind: add them to .gitignore (or .git/info/exclude) and delete them before planning again.'
		: 'Commit or stash your work before planning.');
}

/** O que foi movido (lista de bloqueio, arquivo grande, limite) é dito pelo nome, para não sumir calado. */
export function noteMoved(ctx: Context, job: Job, saved: { dir?: string; moved: string[] }): void {
	if (saved.moved.length) note(ctx, job, `moved to ${saved.dir}/, not copied: ${saved.moved.slice(0, 20).join(', ')}${saved.moved.length > 20 ? ', …' : ''}`);
}

/** Devolve a árvore ao último commit, depois de guardar uma cópia do que sai dela. */
export async function discard(ctx: Context, job: Job, label: string): Promise<void> {
	const files = await g.changedFiles(ctx.cwd);
	if (files.length) {
		const saved = backupFiles(ctx, job, label, files);
		if (saved.dir) log(ctx, `A copy of the discarded files is in ${saved.dir}/.`);
		noteMoved(ctx, job, saved);
	}
	await g.discardChanges(ctx.cwd);
}

/**
 * Depois de cada chamada, o checkout tem de estar no branch da tarefa e no commit de antes. Trocar de branch
 * no meio (a pessoa, o editor ou outra sessão) não é o mesmo que um commit do worker, e nada é descartado.
 */
export async function checkoutMoved(ctx: Context, job: Job, before: string): Promise<{ code: ReasonCode; text: string } | undefined> {
	const branch = await g.currentBranch(ctx.cwd);
	if (branch !== job.branch) {
		const where = branch === 'HEAD' ? 'a detached HEAD' : branch;
		return {
			code: 'checkout_changed',
			text: `the checkout moved from ${job.branch} to ${where} while the model was working; nothing was discarded, and whatever the model edited after that is in the working tree of ${where}`,
		};
	}
	if ((await g.head(ctx.cwd)) !== before) {
		return { code: 'foreign_commit', text: `a commit appeared on ${job.branch} that the orchestrator did not create` };
	}
	return undefined;
}

/**
 * O modelo escreveu no `config` ou nos hooks do git: código que rodaria no próximo comando git. Nada roda até a
 * pessoa ver. Um hook dentro da árvore que o `git status` mostra (`core.hooksPath=.githooks`) é um arquivo como
 * outro qualquer: a lista do passo e a deny list decidem.
 */
export async function gitTouched(ctx: Context, before: Map<string, string>): Promise<{ code: ReasonCode; text: string } | undefined> {
	const changed = g.guardChanges(before, await g.gitGuardSnapshot(ctx.cwd));
	if (!changed.length) return undefined;
	const inTree = (file: string) => {
		const rel = path.relative(ctx.cwd, file);
		return !!rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && rel.split(path.sep)[0].toLowerCase() !== '.git';
	};
	// Só com tudo dentro da árvore o `git status` roda: um `config` mudado poderia trazer um `core.fsmonitor`.
	if (changed.every(inTree)) {
		const visible = new Set((await g.changedFiles(ctx.cwd)).map((f) => path.resolve(ctx.cwd, f)));
		if (changed.every((f) => visible.has(f))) return undefined;
	}
	return { code: 'git_touched', text: 'the .git config or hooks changed while the model was working; nothing was discarded: check .git/config and the hooks before anything else runs git here' };
}
