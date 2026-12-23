#!/usr/bin/env node
// orquestra plan | replan | run | status | resume | skip | list | drop | archive | providers
import * as fs from 'node:fs';
import * as readline from 'node:readline/promises';
import { resolveAttachments } from './attach';
import { diffBetween, git, repoRoot } from './git';
import { acquireLock, listJobs, loadJob, releaseHeldLocks, resumeAt, saveJob } from './job';
import { killActiveChildren } from './proc';
import { loadProject } from './project';
import { GhPublisher } from './pr';
import { ClaudeProvider } from './providers/claude';
import { CodexProvider } from './providers/codex';
import { closeJob, createJob, DirtyTreeError, lockRepository, planJob, replanJob, resumeJob, runJob, skipStep, type Context } from './runner';
import { formatList, formatPlan, formatQuestions, formatStatus } from './status';
import { PROVIDER_IDS, type Job, type ProjectConfig, type Provider, type ProviderId } from './types';
import { cliVersion } from './version';

const USAGE = `Usage:
  orquestra --version
  orquestra providers [--json]
  orquestra plan "<request>" [--provider claude|codex | --team] [--context <file>]...
  orquestra replan <id> "<answers or changes>" [--context <file>]...
  orquestra run "<request>" [--yes] [--pr] [--provider claude|codex | --team] [--context <file>]...
  orquestra status [id] [--json]
  orquestra diff <id>
  orquestra resume [id] [--yes] [--discard] [--pr | --no-pr] [--provider claude|codex] [--skip <step>] [--wait]
  orquestra skip <id> <step>
  orquestra list [--json]
  orquestra drop <id>
  orquestra archive <id>

  --wait, on a job paused by quota, waits until the time the quota message gave, then resumes.
  --no-pr drops a pull request asked for before (run --pr, resume --pr): the job ends when the test passes.
  --context attaches a file the planner reads before planning; repeat it for more files. A file of the repository goes
    by its path; external text goes in full (up to 60000 characters), images as visual input (PNG/JPEG/GIF/WebP, up to 5 MB each).
  --team prefers Claude for planning and Codex for implementation, then asks the other agent to review.
  --stdin reads the request of plan/run, or the reply of replan, from standard input instead of the arguments.
  --json prints machine-readable output for list, status and providers.`;

interface Args {
	command: string;
	positional: string[];
	flags: Set<string>;
	provider?: ProviderId;
	skip?: string;
	context: string[];
}

function parseArgs(argv: string[]): Args {
	const [command = 'help', ...rest] = argv;
	const positional: string[] = [];
	const flags = new Set<string>();
	let provider: ProviderId | undefined;
	let skip: string | undefined;
	const context: string[] = [];
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i];
		if (a === '--provider') {
			const v = rest[++i];
			if (!PROVIDER_IDS.includes(v as ProviderId)) throw new Error(`--provider must be one of ${PROVIDER_IDS.join(', ')}`);
			provider = v as ProviderId;
		} else if (a === '--skip') {
			const v = rest[++i];
			if (!v || v.startsWith('-')) throw new Error('--skip needs the id of a step');
			skip = v;
		} else if (a === '--context') {
			const v = rest[++i];
			if (!v) throw new Error('--context needs a file');
			context.push(v);
		} else if (a.startsWith('--')) {
			if (!['--yes', '--pr', '--no-pr', '--discard', '--json', '--stdin', '--wait', '--team'].includes(a)) throw new Error(`Unknown option ${a}`);
			flags.add(a);
		} else {
			positional.push(a);
		}
	}
	if (flags.has('--team') && (provider || !['plan', 'run'].includes(command))) throw new Error('--team works with plan or run, without --provider');
	if (flags.has('--pr') && flags.has('--no-pr')) throw new Error('Use --pr or --no-pr, not both');
	if (context.length && !['plan', 'replan', 'run'].includes(command)) throw new Error('--context works with plan, replan and run');
	return { command, positional, flags, provider, skip, context };
}

function providers(project: ProjectConfig): Provider[] {
	return [
		new ClaudeProvider({ timeoutMs: project.modelTimeoutSec * 1000, allowBash: project.allowBash }),
		new CodexProvider({ timeoutMs: project.modelTimeoutSec * 1000 }),
	];
}

/** Terminou como pedido: teste verde, e PR aberto quando a tarefa pediu um. */
function finished(job: Job): boolean {
	if (job.state === 'pr_open' || job.state === 'planning') return true;
	return job.state === 'passed' && !(job.wantPr && !job.pr);
}

async function askConfirm(job: Job): Promise<boolean> {
	process.stdout.write(`\n${formatPlan(job)}\n\n`);
	if (!process.stdin.isTTY) return false;
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	try {
		const answer = await rl.question('Start editing with this plan? [y/N] ');
		return /^y(es)?$/i.test(answer.trim());
	} finally {
		rl.close();
	}
}

function latest(cwd: string): Job {
	const job = listJobs(cwd)[0];
	if (!job) throw new Error('No jobs in .orquestra/jobs.');
	return job;
}

/** O que `plan` e `replan` mostram: o plano, as perguntas do planner ou, se nada saiu, o status. */
function planOutput(job: Job): { text: string; code: number } {
	if (job.plan) return { text: `${formatPlan(job)}\n\nNothing was edited. Run \`orquestra resume ${job.id}\` to confirm and start.\n`, code: 0 };
	if (job.questions?.length) return { text: `${formatQuestions(job)}\n`, code: 0 };
	return { text: `${formatStatus(job, new Date())}\n`, code: 1 };
}

/** `resume --wait`: dorme até a cota voltar, na hora que a mensagem de limite deu, com meio minuto de folga. */
async function waitForQuota(job: Job): Promise<void> {
	if (job.state !== 'blocked_quota') return;
	const at = resumeAt(job);
	if (!at) throw new Error(`the quota message did not say when it resets; run \`orquestra resume ${job.id}\` later`);
	const until = at.getTime() + 30_000;
	if (until <= Date.now()) return;
	process.stderr.write(`Waiting until ${new Date(until).toLocaleString()} for the quota to reset (Ctrl+C to stop)…\n`);
	// Em pedaços de uma hora: o setTimeout do Node não passa de ~24 dias, e o relógio pode pular numa suspensão.
	while (Date.now() < until) await new Promise((resolve) => setTimeout(resolve, Math.min(until - Date.now(), 3600_000)));
}

/** Argumento posicional obrigatório; sem ele, `message` explica o que faltou. */
function required(value: string | undefined, message: string): string {
	if (!value) throw new Error(message);
	return value;
}

async function main(argv: string[]): Promise<number> {
	const args = parseArgs(argv);
	if (args.command === 'help' || args.command === '--help' || args.command === '-h') {
		process.stdout.write(`${USAGE}\n`);
		return 0;
	}
	// Antes de procurar o repositório: a versão vale em qualquer pasta.
	if (args.command === '--version' || args.command === 'version') {
		process.stdout.write(`orquestra ${cliVersion()}\n`);
		return 0;
	}
	const cwd = await repoRoot(process.cwd());
	if (args.command === 'diff') {
		const job = loadJob(cwd, required(args.positional[0], 'diff needs a job id'));
		const sha = job.lastTest?.passed ? job.lastTest.sha : undefined;
		const commit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
		if (!sha || !commit.test(sha) || !commit.test(job.baseCommit)) throw new Error('the job does not have a validated commit to compare');
		const diff = await diffBetween(cwd, job.baseCommit, sha);
		const repairs = (job.flaggedRepairs ?? []).map((repair) => repair.sha).filter((ref) => commit.test(ref));
		process.stdout.write(diff);
		if (repairs.length) {
			const patches = await git(cwd, ['show', '--format=short', '--no-color', '--no-ext-diff', '--no-textconv', ...repairs, '--']);
			process.stdout.write(`\n# Flagged repair commits\n${patches.stdout}`);
		}
		return 0;
	}
	const yes = args.flags.has('--yes');
	const project = loadProject(cwd);
	const setup = (config: ProjectConfig) => ({
		project: config,
		providers: providers(config),
		publisher: new GhPublisher({ remote: config.remote, draft: config.prDraft }),
	});
	const ctx: Context = {
		cwd,
		...setup(project),
		log: (m) => process.stderr.write(`${m}\n`),
		confirmPlan: async (job) => (yes ? true : askConfirm(job)),
		reloadProject: (dir) => setup(loadProject(dir)),
	};
	const pr = args.flags.has('--pr');
	const json = args.flags.has('--json');
	// A interface do editor manda o texto pelo stdin: texto longo, aspas e quebras de linha chegam intactos.
	const text = (fromArgs: string[]) => (args.flags.has('--stdin') ? fs.readFileSync(0, 'utf8') : fromArgs.join(' '));
	// Caminhos relativos partem da pasta do terminal, que pode ser uma subpasta do repositório.
	const attachments = () => resolveAttachments(cwd, process.cwd(), args.context, project.deny);

	switch (args.command) {
		case 'plan': {
			const repo = await lockRepository(cwd, 'plan');
			try {
				const job = await createJob(ctx, text(args.positional), args.flags.has('--team') ? 'team' : args.provider, attachments());
				const lock = acquireLock(cwd, job.id);
				try {
					await planJob(ctx, job);
				} finally {
					lock.release();
				}
				const out = planOutput(job);
				process.stdout.write(out.text);
				return out.code;
			} finally {
				repo.release();
			}
		}
		case 'replan': {
			const id = required(args.positional[0], 'replan needs a job id');
			const job = await replanJob(ctx, id, text(args.positional.slice(1)), args.context, process.cwd());
			if (job.plan && job.state !== 'planning') {
				process.stdout.write(`${formatStatus(job, new Date())}\n\nNo new plan came out: the plan above is the previous one, and the change was not applied. Once the reason above is solved, ask again with \`orquestra replan ${id} "<changes>"\`.\n`);
				return 1;
			}
			const out = planOutput(job);
			process.stdout.write(out.text);
			return out.code;
		}
		case 'run': {
			if (pr) {
				// Antes de criar a tarefa: sem `gh` com login, nenhuma cota é gasta.
				const status = await ctx.publisher?.available();
				if (!status?.ok) throw new Error(`--pr cannot open a pull request: ${status?.reason ?? 'gh is unavailable'}`);
			}
			const repo = await lockRepository(cwd, 'run');
			try {
				const job = await createJob(ctx, text(args.positional), args.flags.has('--team') ? 'team' : args.provider, attachments());
				await runJob(ctx, job, { discard: false, pr });
				process.stdout.write(`${formatStatus(job, new Date())}\n`);
				return finished(job) ? 0 : 1;
			} finally {
				repo.release();
			}
		}
		case 'resume': {
			const id = args.positional[0] ?? latest(cwd).id;
			if (args.flags.has('--wait')) await waitForQuota(loadJob(cwd, id));
			const job = await resumeJob(ctx, id, { discard: args.flags.has('--discard'), pr, noPr: args.flags.has('--no-pr'), skip: args.skip, provider: args.provider });
			process.stdout.write(`${formatStatus(job, new Date())}\n`);
			return finished(job) ? 0 : 1;
		}
		case 'skip': {
			const id = required(args.positional[0], 'skip needs a job id');
			const stepId = required(args.positional[1], 'skip needs the id of a step');
			const lock = acquireLock(cwd, id);
			try {
				const job = loadJob(cwd, id);
				const step = skipStep(job, stepId);
				const now = new Date();
				job.events.push({ at: now.toISOString(), state: job.state, note: `step ${step.id} ${job.planConfirmed ? 'skipped' : 'removed from the plan'}` });
				saveJob(cwd, job, now);
				process.stdout.write(
					job.planConfirmed
						? `Step ${step.id} will not run. Run \`orquestra resume ${id}\` to continue.\n`
						: `Step ${step.id} was removed from the plan.\n\n${formatPlan(job)}\n`,
				);
				return 0;
			} finally {
				lock.release();
			}
		}
		case 'status': {
			const job = args.positional[0] ? loadJob(cwd, args.positional[0]) : latest(cwd);
			process.stdout.write(json ? `${JSON.stringify(job)}\n` : `${formatStatus(job, new Date())}\n`);
			return 0;
		}
		case 'list':
			process.stdout.write(json ? `${JSON.stringify(listJobs(cwd))}\n` : `${formatList(listJobs(cwd))}\n`);
			return 0;
		case 'drop': {
			const id = required(args.positional[0], 'drop needs a job id');
			await closeJob(ctx, id, 'drop');
			process.stdout.write(`Job ${id} dropped. Nothing had been edited.\n`);
			return 0;
		}
		case 'archive': {
			const id = required(args.positional[0], 'archive needs a job id');
			// O branch fica; a worktree sai, para a pessoa poder trocar para o branch, e o que ela tinha sem commit é copiado.
			const { job, saved, lost } = await closeJob(ctx, id, 'archive');
			process.stdout.write(`Job ${id} archived in .orquestra/jobs/archive.${job.planConfirmed ? ` Branch ${job.branch} is untouched.` : ''}\n`);
			if (saved) process.stdout.write(`The worktree had uncommitted changes; a copy is in ${saved}/.\n`);
			if (lost.length) process.stdout.write(`Removed with the worktree, without a copy: ${lost.join(', ')}\n`);
			return 0;
		}
		case 'providers': {
			// Versão e flags de cada CLI, sem nenhuma chamada de modelo.
			const statuses = await Promise.all(ctx.providers.map(async (p) => ({ id: p.id, ...(await p.available()) })));
			const any = statuses.some((s) => s.ok);
			// O `gh` só importa para `--pr`; ele não muda o código de saída.
			const gh = await ctx.publisher?.available();
			if (json) {
				process.stdout.write(`${JSON.stringify({ providers: statuses, gh: gh ?? { ok: false, reason: 'not configured' }, defaultProvider: project.defaultProvider })}\n`);
				return any ? 0 : 1;
			}
			for (const s of statuses) process.stdout.write(`${s.id.padEnd(7)} ${s.ok ? 'ready' : `unavailable — ${s.reason ?? ''}`}\n`);
			if (gh) process.stdout.write(`${'gh'.padEnd(7)} ${gh.ok ? 'ready (for --pr)' : `unavailable — ${gh.reason ?? ''}`}\n`);
			return any ? 0 : 1;
		}
		default:
			process.stderr.write(`Unknown command ${args.command}\n${USAGE}\n`);
			return 2;
	}
}

// Ctrl+C no terminal ou "Parar" no editor: o modelo e o teste rodam em grupo próprio e precisam ser mortos aqui.
// O passo interrompido fica `running` sem commit; `resume` o devolve para pending.
// SIGHUP: o terminal fechou. SIGBREAK: Ctrl+Break no Windows. Sem tratar, a CLI morreria e o modelo seguiria sozinho.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) {
	process.on(signal, () => {
		killActiveChildren();
		// Os `finally` não rodam depois do `exit`: os arquivos de lock saem aqui.
		releaseHeldLocks();
		process.stderr.write(`orquestra: stopped (${signal}). Run \`orquestra resume\` to continue; add --discard to drop a half-done edit.\n`);
		process.exit(130);
	});
}

main(process.argv.slice(2)).then(
	(code) => {
		process.exitCode = code;
	},
	(err: unknown) => {
		process.stderr.write(`orquestra: ${(err as Error).message || String(err)}\n`);
		process.exitCode = err instanceof DirtyTreeError ? 3 : 1;
	},
);
