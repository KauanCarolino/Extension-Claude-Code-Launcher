// O que o `status` mostra: estado, passos e os quatro tempos, com a espera de cota à parte.
import { attachmentName } from './attach';
import { quotaWaitMs, wallMs } from './job';
import { concernText } from './repair-check';
import type { Job, Step, TestRecord } from './types';

export function formatDuration(ms: number): string {
	const s = Math.round(ms / 1000);
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;
	return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

function mark(step: Step): string {
	if (step.status === 'done') return 'x';
	if (step.status === 'running') return '>';
	if (step.status === 'skipped') return '-';
	return ' ';
}

/** Arquivos de contexto do pedido; o de fora do repositório leva o nome e a marca. */
function contextLine(job: Job): string | undefined {
	if (!job.attachments?.length) return undefined;
	return job.attachments.map((a) => (a.text === undefined && !a.image ? a.path : `${attachmentName(a)} (outside the repository)`)).join(', ');
}

function testLine(t: TestRecord): string {
	return `${t.passed ? 'passed' : 'failed'} — ${t.command} (${t.timedOut ? 'timeout' : `exit ${String(t.exitCode)}`}, ${formatDuration(t.durationMs)})`;
}

/** Perguntas do planner ainda sem resposta, com o comando que responde. */
export function formatQuestions(job: Job): string {
	const lines = ['The planner needs answers before it can plan:'];
	for (const q of job.questions ?? []) lines.push(`  - ${q}`);
	lines.push('', `Answer with \`orquestra replan ${job.id} "<answers>"\`, or run \`orquestra resume ${job.id}\` to plan with its best assumptions.`);
	return lines.join('\n');
}

export function formatStatus(job: Job, now: Date): string {
	const lines: string[] = [];
	lines.push(`Job ${job.id}  ${job.state}${job.reason ? ` — ${job.reason}` : ''}`);
	lines.push(`Request: ${job.request}`);
	const context = contextLine(job);
	if (context) lines.push(`Context: ${context}`);
	lines.push(`Branch:  ${job.branch}`);
	if (job.questions?.length) {
		lines.push('Questions:');
		for (const q of job.questions) lines.push(`  - ${q}`);
	}
	if (job.plan) {
		if (!job.planConfirmed) lines.push('Plan:    waiting for confirmation');
		lines.push(`Goal:    ${job.plan.goal}`);
		for (const s of job.steps) {
			const extra = [s.status === 'skipped' ? 'skipped' : '', s.provider, s.commit?.slice(0, 8), `conf ${s.confidence.toFixed(2)}`, s.risk].filter(Boolean).join(', ');
			lines.push(`  [${mark(s)}] ${s.id}. ${s.title} (${extra})`);
			if (s.summary) lines.push(`        ${s.summary}`);
		}
	}
	for (const [id, block] of Object.entries(job.quota)) {
		if (block) lines.push(`Quota:   ${id} — ${block.reason}${block.resetsAt ? `; resets at ${block.resetsAt}` : ''}`);
	}
	if (job.repairCycles) lines.push(`Repairs: ${job.repairCycles}`);
	for (const f of job.flaggedRepairs ?? []) {
		lines.push(`Check:   ${f.step} (${f.sha.slice(0, 8)}) needs a person before merge:`, ...f.concerns.map((c) => `  - ${concernText(c, f.files)}`));
	}
	if (job.validationFiles?.length) lines.push('Check:   Validation files changed:', ...job.validationFiles.map((file) => `  - ${JSON.stringify(file)}`));
	const model = Object.entries(job.timing.modelMs)
		.map(([id, ms]) => `${id} ${formatDuration(ms ?? 0)}`)
		.join(', ');
	lines.push('Time:');
	lines.push(`  wall    ${formatDuration(wallMs(job, now))}`);
	lines.push(`  model   ${model || '0s'}`);
	lines.push(`  test    ${formatDuration(job.timing.testMs)}`);
	lines.push(`  quota   ${formatDuration(quotaWaitMs(job, now))}`);
	lines.push(`Input:   ~${job.budget.inputTokensEstimate} tokens sent in ${job.budget.calls} call(s) (local estimate, not your subscription usage)`);
	if (job.budget.reportedInputTokens !== undefined) {
		const discarded = job.budget.discardedInputTokens
			? `; ${job.budget.discardedInputTokens} in / ${job.budget.discardedOutputTokens ?? 0} out went to discarded attempts`
			: '';
		lines.push(`Usage:   ${job.budget.reportedInputTokens} in / ${job.budget.reportedOutputTokens ?? 0} out, as reported by the CLIs (with cache and tool turns)${discarded}`);
	}
	if (job.baselineTest) {
		const leftovers = job.baselineTest.leftovers?.length ? `; left files behind: ${job.baselineTest.leftovers.join(', ')}` : '';
		lines.push(`Base test: ${testLine(job.baselineTest)}${leftovers}`);
	}
	if (job.lastTest) lines.push(`Last test: ${testLine(job.lastTest)}`);
	if (job.teamPlanner && job.state === 'passed' && (!job.review || job.review.sha !== job.lastTest?.sha)) lines.push('No cross review of the tested commit. Check the diff.');
	if (job.review) {
		const stale = job.review.sha !== job.lastTest?.sha ? ` (of ${job.review.sha.slice(0, 8)}, before the last commit)` : '';
		if (job.review.approved) lines.push(`Review:  approved by ${job.review.provider}${stale}`);
		else lines.push(`Review:  ${job.review.provider} found problems${stale}:`, ...job.review.problems.map((p) => `  - ${p}`));
	}
	if (job.worktree) lines.push(`Worktree: ${job.worktree}`);
	const base = job.prBase ?? job.baseBranch;
	if (job.pr) lines.push(`PR:      ${job.pr.url}`);
	else if (job.prError) lines.push(`PR:      not opened — ${job.prError}`);
	else if (job.wantPr) lines.push(`PR:      opens after the test passes, into ${base}`);
	return lines.join('\n');
}

export function formatPlan(job: Job): string {
	if (!job.plan) return job.questions?.length ? formatQuestions(job) : 'No plan yet.';
	const lines = [`Goal: ${job.plan.goal}`];
	if (job.teamPlanner) lines.push(`Team: planned by ${job.plannerProvider ?? job.teamPlanner}, preferred worker ${job.preferredProvider}, cross review after tests.`);
	const context = contextLine(job);
	if (context) lines.push(`Context: ${context}`);
	let turns = 0;
	for (const s of job.steps.length ? job.steps : job.plan.steps.map((p): Step => ({ ...p, status: 'pending', attempts: 0 }))) {
		lines.push(`  ${s.id}. ${s.title}${s.status === 'skipped' ? ' (skipped)' : ''}`);
		const route = s.route ? `  ${s.route.path}, up to ${s.route.maxTurns} turns` : '';
		lines.push(`     files: ${s.files.join(', ') || '(any file outside the deny list)'}  confidence ${s.confidence.toFixed(2)}  risk ${s.risk}${route}`);
		if (s.context?.length) lines.push(`     reads: ${s.context.join(', ')}`);
		if (s.doneWhen) lines.push(`     done when: ${s.doneWhen}`);
		if (s.status !== 'skipped') turns += s.route?.maxTurns ?? 0;
	}
	if (turns) lines.push(`Up to ${turns} model turns in all, before any repair.`);
	if (job.baselineTest) {
		lines.push(`Base test: ${testLine(job.baselineTest)}`);
		if (job.baselineTest.leftovers?.length) lines.push(`  It left files behind (${job.baselineTest.leftovers.join(', ')}): add them to .gitignore before confirming.`);
	}
	const base = job.prBase ?? job.baseBranch;
	// Sem `prBase` é um job de antes desses campos: a falta de `startBranch` não quer dizer HEAD solto.
	if (!job.startBranch && job.prBase) lines.push(`Starts from a detached HEAD; a pull request would go into ${base}, carrying any commit between it and the start.`);
	else if (job.startBranch && base !== job.startBranch) lines.push(`Starts from ${job.startBranch}; a pull request would go into ${base}.`);
	else if (job.startBranch && base !== job.baseBranch) lines.push(`Starts from ${job.startBranch}, which is not in ${job.baseBranch}; a pull request would go into ${base}.`);
	return lines.join('\n');
}

export function formatList(jobs: Job[]): string {
	if (!jobs.length) return 'No jobs in .orquestra/jobs.';
	return jobs
		.map((j) => {
			const done = j.steps.filter((s) => s.status === 'done').length;
			// Passo pulado não conta no total: uma tarefa com passo pulado também chega ao fim.
			const live = j.steps.filter((s) => s.status !== 'skipped').length;
			return `${j.id}  ${j.state.padEnd(13)}  ${done}/${live} steps  ${j.request.slice(0, 60)}`;
		})
		.join('\n');
}
