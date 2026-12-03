// Git pelo `execFile`, com argumentos em lista: o PowerShell não reinterpreta aspas no caminho.
import { execFile } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { clipAtWord } from './text';

export const JOB_TRAILER = 'Orquestra-Job';
export const STEP_TRAILER = 'Orquestra-Step';

export interface GitResult {
	code: number;
	stdout: string;
	stderr: string;
}

/**
 * Comandos que rodam com os hooks da pessoa. Nos outros (commit, switch, add, reset, status), um hook escrito pelo
 * worker na árvore (`.githooks/post-commit`, o `.husky/<hook>` do husky 9) rodaria fora da sandbox do modelo antes de
 * alguém ver. `push` leva o pre-push da pessoa; `rev-parse` diz onde ficam os hooks de verdade, para a guarda do `.git`.
 */
const WITH_HOOKS = new Set(['push', 'rev-parse']);

export function git(cwd: string, args: string[], allowFail = false): Promise<GitResult> {
	const command = args.find((a) => !a.startsWith('-'));
	const full = command && WITH_HOOKS.has(command) ? args : ['-c', `core.hooksPath=${os.devNull}`, ...args];
	return new Promise((resolve, reject) => {
		execFile('git', full, { cwd, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
			const e = err as (Error & { code?: number | string }) | null;
			if (e?.code === 'ENOENT') {
				reject(new Error('git was not found on PATH'));
				return;
			}
			const code = !e ? 0 : typeof e.code === 'number' ? e.code : 1;
			const result = { code, stdout: String(stdout), stderr: String(stderr) };
			if (code !== 0 && !allowFail) {
				reject(new Error(`git ${args.join(' ')} failed (${code}): ${result.stderr.trim() || result.stdout.trim()}`));
				return;
			}
			resolve(result);
		});
	});
}

export async function repoRoot(cwd: string): Promise<string> {
	const r = await git(cwd, ['rev-parse', '--show-toplevel'], true);
	if (r.code !== 0) throw new Error('This folder is not inside a git repository');
	return path.resolve(r.stdout.trim());
}

export async function head(cwd: string): Promise<string> {
	return (await git(cwd, ['rev-parse', 'HEAD'])).stdout.trim();
}

export async function currentBranch(cwd: string): Promise<string> {
	return (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
}

export async function branchExists(cwd: string, branch: string): Promise<boolean> {
	const r = await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], true);
	return r.code === 0;
}

/** Arquivos que o próprio orquestrador escreve e que nunca contam como sujeira. */
export function isOrquestraLocal(file: string): boolean {
	const f = file.replace(/\\/g, '/');
	return f.startsWith('.orquestra/jobs/') || f === '.orquestra/jobs';
}

/** Arquivos alterados, novos ou apagados na árvore, relativos à raiz. */
export async function changedFiles(cwd: string): Promise<string[]> {
	const r = await git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
	const parts = r.stdout.split('\0');
	const files: string[] = [];
	for (let i = 0; i < parts.length; i++) {
		const entry = parts[i];
		if (entry.length < 4) continue;
		const x = entry[0];
		files.push(entry.slice(3));
		// Em renomeação e cópia, o caminho de origem vem no campo seguinte.
		if (x === 'R' || x === 'C') {
			files.push(parts[i + 1]);
			i++;
		}
	}
	return [...new Set(files)].filter((f) => !isOrquestraLocal(f));
}

export async function isClean(cwd: string): Promise<boolean> {
	return (await changedFiles(cwd)).length === 0;
}

/** Caminho de um arquivo dentro do diretório do git desta árvore de trabalho (`.git/<nome>`, ou o do worktree). */
export async function gitPath(cwd: string, name: string): Promise<string> {
	const r = await git(cwd, ['rev-parse', '--git-path', name]);
	return path.resolve(cwd, r.stdout.trim());
}

/** Garante que os jobs locais nunca sujem a árvore, sem tocar no .gitignore da pessoa. */
export async function excludeJobsDir(cwd: string): Promise<void> {
	const file = await gitPath(cwd, 'info/exclude');
	const line = '/.orquestra/jobs/';
	const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
	if (current.split(/\r?\n/).includes(line)) return;
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${current && !current.endsWith('\n') ? '\n' : ''}${line}\n`);
}

export async function switchToBranch(cwd: string, branch: string, startPoint: string): Promise<void> {
	if (await branchExists(cwd, branch)) {
		if ((await currentBranch(cwd)) !== branch) await git(cwd, ['switch', branch]);
		return;
	}
	await git(cwd, ['switch', '-c', branch, startPoint]);
}

/** Devolve a árvore ao último commit. Só é chamada quando a árvore estava limpa antes do worker. */
export async function discardChanges(cwd: string): Promise<void> {
	await git(cwd, ['reset', '--hard', '--quiet', 'HEAD']);
	// Sem `-x`: arquivos ignorados, inclusive `.orquestra/jobs/`, ficam onde estão.
	await git(cwd, ['clean', '-fd', '--quiet']);
}

/** Teto do assunto do commit: o que `git log --oneline` e as telas de PR mostram sem cortar. */
export const SUBJECT_MAX = 72;

/**
 * Mensagem do commit de um passo. Um título longo vira um assunto cortado na última palavra inteira,
 * com "…", e o título completo vai para o corpo, para nada se perder no meio da frase. O resumo do
 * worker, quando há, também vai no corpo.
 */
export function commitMessage(title: string, jobId: string, stepId: string, summary?: string): string {
	const full = title.replace(/\s+/g, ' ').trim() || `Step ${stepId}`;
	const subject = clipAtWord(full, SUBJECT_MAX);
	const body = [subject === full ? '' : full, summary?.replace(/\s+/g, ' ').trim() ?? ''].filter(Boolean);
	return `${subject}\n\n${body.map((b) => `${b}\n\n`).join('')}${JOB_TRAILER}: ${jobId}\n${STEP_TRAILER}: ${stepId}\n`;
}

/** Chaves do git config que rodam um programa ou trazem outro arquivo de config. */
const RISKY_CONFIG = /^(core\.(fsmonitor|hookspath|sshcommand|pager|editor|askpass|gitproxy|alternaterefscommand|worktree|bare)|diff\.external|remote\.[^=]*\.(uploadpack|receivepack|vcs|url|pushurl|proxy)|alias\.|filter\.|diff\.[^=]*\.(textconv|command)|merge\.[^=]*\.driver|include\.|includeif\.|credential\.|gpg\.|sequence\.editor|uploadpack\.|receivepack\.|protocol\.|url\.)/i;

/**
 * Retrato do que, dentro do diretório do git, roda código: as chaves de risco do `config` e do config do worktree
 * (um `core.fsmonitor`, um alias) e os hooks. O `git status` não enxerga `.git/`, então a conferência dos arquivos
 * mudados nunca pegaria uma escrita ali. Cada arquivo pelo caminho absoluto: os hooks pelo conteúdo (tamanho e
 * sha1), o config pelo hash das chaves de risco.
 */
export async function gitGuardSnapshot(cwd: string): Promise<Map<string, string>> {
	const files = new Map<string, string>();
	// Só arquivos: o git roda os hooks do primeiro nível, e uma pasta ali muda de mtime a cada arquivo novo dentro dela.
	// Pelo conteúdo, não pelo mtime: o husky regrava `.husky/_` a cada `npm install` com o mesmo texto, e isso não é
	// o modelo mexendo em hook. Hooks e config são pequenos; um arquivo grande fica no tamanho e no mtime.
	const entry = (file: string) => {
		try {
			const st = fs.statSync(file);
			if (!st.isFile()) return;
			files.set(file, st.size <= 1024 * 1024 ? `${st.size}:${crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex')}` : `${st.size}:${st.mtimeMs}`);
		} catch {}
	};
	// Do config só valem as chaves que fazem o git rodar código: o VS Code e o próprio git gravam ali o tempo todo
	// (`branch.<nome>.*`, `remote.*`), e isso não é o modelo plantando nada.
	for (const name of ['config', 'config.worktree']) {
		const file = await gitPath(cwd, name);
		if (!fs.existsSync(file)) continue;
		const r = await git(cwd, ['config', '--file', file, '--includes', '--list'], true);
		const risky = r.stdout.split(/\r?\n/).filter((l) => RISKY_CONFIG.test(l)).sort().join('\n');
		files.set(file, `keys:${crypto.createHash('sha1').update(risky).digest('hex')}`);
	}
	// `--git-path hooks` já segue um `core.hooksPath` (com `~`), dentro ou fora da árvore.
	const hooks = await gitPath(cwd, 'hooks');
	try {
		for (const name of fs.readdirSync(hooks)) entry(path.join(hooks, name));
	} catch {}
	return files;
}

/** Arquivos que o branch mudou desde a base, por qualquer commit, inclusive os que o orquestrador não criou. */
export async function filesChangedSince(cwd: string, base: string, branch: string): Promise<string[]> {
	// Sem detecção de renomeação: um `.env` renomeado para um nome liberado aparece com os dois nomes. Um erro do
	// git é erro: lista vazia deixaria passar o que devia barrar.
	const r = await git(cwd, ['diff', '--no-ext-diff', '--no-renames', '--name-only', `${base}..refs/heads/${branch}`]);
	return r.stdout.split(/\r?\n/).filter(Boolean);
}

/**
 * Hooks rastreados que o branch da tarefa mudou desde a base: a pasta dos hooks (dentro da árvore) e, no husky
 * (`.husky/_`), a pasta de cima, onde ficam os scripts que os hooks chamam. O `git push` roda o `pre-push`.
 */
export async function hookChangesSince(cwd: string, base: string, branch: string): Promise<string[]> {
	const hooks = await gitPath(cwd, 'hooks');
	const rel = path.relative(cwd, hooks);
	if (!rel || path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`) || rel.split(path.sep)[0].toLowerCase() === '.git') return [];
	const dirs = [rel, ...(path.basename(rel) === '_' ? [path.dirname(rel)] : [])].map((d) => d.replace(/\\/g, '/'));
	const r = await git(cwd, ['diff', '--no-ext-diff', '--no-renames', '--name-only', `${base}..refs/heads/${branch}`, '--', ...dirs]);
	return r.stdout.split(/\r?\n/).filter(Boolean);
}

/** Arquivos do retrato que apareceram, mudaram ou sumiram. */
export function guardChanges(before: Map<string, string>, after: Map<string, string>): string[] {
	const changed = [...after].filter(([file, stat]) => before.get(file) !== stat).map(([file]) => file);
	return [...changed, ...[...before.keys()].filter((file) => !after.has(file))];
}

export async function commitFiles(cwd: string, files: string[], title: string, jobId: string, stepId: string, summary?: string): Promise<string> {
	// Caminhos literais: um nome com `*` ou começando por `:(` não vira padrão nem "magia" do git.
	await git(cwd, ['--literal-pathspecs', 'add', '-A', '--', ...files]);
	const message = commitMessage(title, jobId, stepId, summary);
	await git(cwd, ['commit', '--quiet', '--no-verify', '-m', message]);
	return head(cwd);
}

export interface StepCommit {
	sha: string;
	stepId: string;
	subject: string;
}

/** Commits do orquestrador para esta tarefa no branch: a fonte de verdade de "passo feito". */
export async function stepCommits(cwd: string, branch: string, baseCommit: string, jobId: string): Promise<StepCommit[]> {
	if (!(await branchExists(cwd, branch))) return [];
	const sep = '\x1f';
	const r = await git(cwd, [
		'log',
		'--reverse',
		`--format=%H${sep}%s${sep}%(trailers:key=${JOB_TRAILER},valueonly,separator=%x2C)${sep}%(trailers:key=${STEP_TRAILER},valueonly,separator=%x2C)%x1e`,
		`${baseCommit}..refs/heads/${branch}`,
	]);
	const out: StepCommit[] = [];
	for (const record of r.stdout.split('\x1e')) {
		const [sha, subject, job, step] = record.trim().split(sep);
		if (!sha || job?.trim() !== jobId || !step?.trim()) continue;
		out.push({ sha, subject, stepId: step.trim() });
	}
	return out;
}

export async function refExists(cwd: string, ref: string): Promise<boolean> {
	return (await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], true)).code === 0;
}

/** `ancestor` já está em `ref`? Falso também quando `ref` não existe. */
export async function isAncestor(cwd: string, ancestor: string, ref: string): Promise<boolean> {
	const exists = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], true);
	if (exists.code !== 0) return false;
	return (await git(cwd, ['merge-base', '--is-ancestor', ancestor, ref], true)).code === 0;
}

export async function remoteExists(cwd: string, remote: string): Promise<boolean> {
	return (await git(cwd, ['remote', 'get-url', remote], true)).code === 0;
}

/** Envia só o branch da tarefa, sem forçar. Os hooks de pre-push da pessoa continuam valendo. */
export async function pushBranch(cwd: string, remote: string, branch: string): Promise<void> {
	await git(cwd, ['push', '--quiet', '--set-upstream', remote, `refs/heads/${branch}:refs/heads/${branch}`]);
}

export async function diffSince(cwd: string, baseCommit: string): Promise<string> {
	// `--no-ext-diff` e `--no-textconv`: nenhum programa de diff configurado roda aqui.
	return (await git(cwd, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', `${baseCommit}..HEAD`])).stdout;
}

/** Teto de um arquivo novo no diff da árvore: acima dele, só o nome. */
export const NEW_FILE_DIFF_BYTES = 64 * 1024;

/**
 * O que ainda não foi commitado, contra o HEAD, com os arquivos novos por inteiro: é o que o worker vê quando
 * corrige no lugar a própria tentativa. Sem `git add -N`, para não mexer no índice da pessoa.
 */
export async function workingDiff(cwd: string): Promise<string> {
	const parts = [(await git(cwd, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', 'HEAD'])).stdout.trimEnd()];
	const untracked = (await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])).stdout.split('\0').filter((f) => f && !isOrquestraLocal(f));
	for (const rel of untracked) {
		let body: string;
		try {
			const stat = fs.lstatSync(path.join(cwd, rel));
			if (!stat.isFile()) continue;
			const data = stat.size > NEW_FILE_DIFF_BYTES ? undefined : fs.readFileSync(path.join(cwd, rel));
			body = !data
				? `(new file of ${stat.size} bytes, not shown)`
				: data.includes(0)
					? '(new binary file, not shown)'
					: `@@ -0,0 +1 @@\n${data.toString('utf8').replace(/\n$/, '').split('\n').map((l) => `+${l}`).join('\n')}`;
		} catch {
			continue;
		}
		parts.push(`diff --git a/${rel} b/${rel}\nnew file\n--- /dev/null\n+++ b/${rel}\n${body}`);
	}
	return parts.filter(Boolean).join('\n');
}

/** Devolve só estes arquivos ao HEAD: os que o HEAD tem voltam ao conteúdo dele, os novos saem. O resto fica. */
export async function revertFiles(cwd: string, files: string[]): Promise<void> {
	if (!files.length) return;
	const inHead = new Set(
		(await git(cwd, ['--literal-pathspecs', 'ls-tree', '-r', '-z', '--name-only', '--full-tree', 'HEAD', '--', ...files])).stdout.split('\0').filter(Boolean),
	);
	const tracked = files.filter((f) => inHead.has(f));
	if (tracked.length) await git(cwd, ['--literal-pathspecs', 'checkout', 'HEAD', '--', ...tracked]);
	for (const rel of files.filter((f) => !inHead.has(f))) fs.rmSync(path.join(cwd, rel), { force: true });
}
