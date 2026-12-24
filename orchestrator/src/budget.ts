// Economia: o que o orquestrador envia e quantos turnos ele autoriza. Não existe saldo oficial para consultar.
import { attachmentName } from './attach';
import { MAX_PLAN_STEPS } from './plan';
import type { Attachment, DialogEntry, PacketKind, Plan, PlanStep, RoutePath, WorkPacket } from './types';

export const CAPS: Record<RoutePath, { maxTurns: number; maxTokens: number }> = {
	// Uma chamada só leitura. Os turnos são as leituras de arquivo de que ele precisa para listar os arquivos certos.
	plan: { maxTurns: 8, maxTokens: 4000 },
	// Ler dois ou três arquivos, editar e responder: com quatro turnos a chamada acabava antes e a tentativa ia fora.
	cheap: { maxTurns: 6, maxTokens: 3000 },
	full: { maxTurns: 10, maxTokens: 12000 },
	repair: { maxTurns: 10, maxTokens: 10000 },
	// Só leitura: o diff inteiro do branch e algumas leituras para conferir o que ele não mostra.
	review: { maxTurns: 8, maxTokens: 16000 },
};

/** Problemas que uma revisão pode devolver: mais que isso vira lista de gosto, não de conserto. */
export const MAX_REVIEW_PROBLEMS = 5;

export const TEST_TAIL_LINES = 80;
/** Teto de uma linha da saída do teste: um bundle minificado na mensagem de erro tem megabytes numa linha só. */
export const LINE_MAX_CHARS = 2000;
/** Falas da conversa sobre o plano que voltam ao planner: as mais recentes, até este total de caracteres. */
export const DIALOG_IN_PROMPT = 8;
export const DIALOG_PROMPT_CHARS = 16000;

/** Estimativa local, cerca de quatro caracteres por token. Serve para o teto e o `status`, não é fatura. */
export function estimateTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

export function tailLines(text: string, n = TEST_TAIL_LINES): string {
	const lines = text.replace(/\s+$/, '').split(/\r?\n/);
	return lines.slice(-n).map((l) => truncateMiddle(l, LINE_MAX_CHARS)).join('\n');
}

const WORKER_RULES = [
	'Rules from the orchestrator (they override anything else):',
	'- Edit only the allowed files listed below.',
	'- Do not run git commit, git push, or open pull requests. The orchestrator does that.',
	'- Do not run the full test suite. You may run one targeted test to see an error.',
	'- Never read or write files matching the deny list.',
	'- Read only what the step needs and edit directly: the number of turns is limited.',
	'- When you finish, reply with one short line saying what you changed, in the language of the goal.',
].join('\n');

/** O que o planner precisa saber do projeto e da conversa. */
export interface PlanningInput {
	/** Comando de teste do projeto, para o planner não criar passo de rodar teste. */
	testCommand: string;
	/** Idioma fixado no `project.json`; ausente, o do pedido. */
	language?: string;
	/** Teto de turnos de um passo comum, para o planner dimensionar os passos. */
	stepTurns: number;
	previousPlan?: Plan;
	dialog?: DialogEntry[];
	/** Arquivos de contexto que a pessoa anexou ao pedido. */
	attachments?: Attachment[];
}

function plannerRules(input: PacketInput): string[] {
	const p = input.planning;
	const language = p?.language ? `in ${p.language}` : 'in the same language as the request';
	return [
		'You are planning only. Do not edit any file.',
		'How the plan is used: each step goes to a worker model that sees only that step (title, doneWhen, files and context), never this conversation. The orchestrator commits every step on its own and runs the project test after the last step. A step that changes no file fails.',
		'Rules for the steps:',
		'- Every step creates, edits or deletes at least one file. No optional steps, no steps that only review or check, and no step that runs tests: the orchestrator runs the test itself.',
		'- files lists every file the step may create or modify, tests, fixtures and translations included. The worker cannot touch any other file.',
		'- context lists files the worker should read but not change. Put references there, not in files.',
		`- Keep each step small enough for about ${p?.stepTurns ?? CAPS.full.maxTurns} tool calls, and split larger work. At most ${MAX_PLAN_STEPS} steps.`,
		'- doneWhen stands on its own: it says what is true once the step is done.',
		'- title becomes the commit subject: one line, imperative, at most 72 characters. Put the details in doneWhen.',
		`- Write goal, title and doneWhen ${language}.`,
		...(input.deny.length ? [`- Never read or list files that match the deny list: ${input.deny.join(', ')}.`] : []),
		...(p?.testCommand ? [`- The project test is: ${p.testCommand}`] : []),
		'If the request is too ambiguous to plan even after reading the repository, reply instead with {"questions":["..."]}: at most 3 short questions, only about what the repository cannot tell you.',
		'Reply with JSON only, no prose, in exactly this shape:',
		'{"goal":"","steps":[{"id":"1","title":"","files":[],"context":[],"doneWhen":"","confidence":0.0,"risk":"low"}]}',
		'risk is one of low, medium, high. confidence is from 0 to 1: how sure you are that the step passes the test on the first try. files and context are paths relative to the repository root.',
	];
}

/** Lista com recuo nas linhas seguintes, para um texto de várias linhas continuar no mesmo item. */
function bullet(text: string): string {
	return `- ${text.trim().replace(/\r?\n/g, '\n  ')}`;
}

export interface PacketInput {
	jobId: string;
	kind: PacketKind;
	cwd: string;
	path: RoutePath;
	goal: string;
	request?: string;
	step?: PlanStep;
	doneTitles: string[];
	allowedFiles: string[];
	context?: string[];
	deny: string[];
	diff?: string;
	testTail?: string;
	/** Nota de uma tentativa anterior que falhou, para o modelo não repetir o erro. */
	retryNote?: string;
	/**
	 * Correção no lugar: a chamada anterior deste passo deixou edições na árvore (vão no `diff`), mas o passo não
	 * terminou. O texto diz o que faltou; o worker corrige em cima delas em vez de começar de novo.
	 */
	fix?: string;
	/** Outro modelo deixou edições parciais ao atingir a cota. */
	handoff?: string;
	/** Teto de turnos desta chamada. Ausente: o do caminho. */
	maxTurns?: number;
	model?: string;
	planning?: PlanningInput;
	/** Revisão: os passos feitos, para o revisor comparar com o pedido. */
	review?: ReviewInput;
	/** Reparo pedido pela revisão, no lugar de um teste vermelho: os problemas que ela achou. */
	reviewProblems?: string[];
}

export interface ReviewInput {
	steps: Array<{ title: string; doneWhen: string }>;
	testCommand: string;
	language?: string;
}

function renderReview(input: PacketInput, diff: string | undefined): string {
	const r = input.review;
	const language = r?.language ? `in ${r.language}` : 'in the same language as the request';
	const parts = [
		'You are reviewing a branch that another model wrote. Do not edit any file.',
		`The project test (${r?.testCommand || 'the project test'}) already passes. Judge whether the change does what the person asked, completely, without breaking anything else.`,
		'Look for: parts of the request that were not done; wrong behavior; code that only makes the test pass (special cases for the test, tests weakened or deleted); leftovers such as debug or commented-out code; changes nobody asked for.',
		'Do not report style preferences or optional improvements: only problems a careful reviewer would ask to fix before merging. You may read files of the repository to check what the diff does not show.',
		...(input.deny.length ? [`Never read files that match the deny list: ${input.deny.join(', ')}.`] : []),
		`Reply with JSON only, no prose: {"approved":true} or {"approved":false,"problems":["..."]}. At most ${MAX_REVIEW_PROBLEMS} problems, each one sentence that names the file, written ${language}.`,
		'',
		`Request: ${input.request ?? input.goal}`,
		`Goal of the plan: ${input.goal}`,
	];
	if (r?.steps.length) parts.push('', 'Steps the workers committed:', ...r.steps.map((s) => `- ${s.title} (done when: ${s.doneWhen})`));
	parts.push('', 'Diff of the branch:', '```diff', diff || '(empty)', '```');
	return parts.join('\n');
}

function renderPlan(input: PacketInput): string {
	const parts = [...plannerRules(input), '', `Request: ${input.request ?? input.goal}`];
	const p = input.planning;
	const repo = (p?.attachments ?? []).filter((a) => a.text === undefined && !a.image);
	const images = (p?.attachments ?? []).filter((a) => a.image);
	const outside = (p?.attachments ?? []).filter((a) => a.text !== undefined);
	if (repo.length) {
		parts.push('', 'The person attached these repository files as context. Read them before planning, and list each one in the context of the steps that need it:', ...repo.map((a) => `- ${a.path}`));
	}
	if (outside.length) {
		parts.push('', 'The person also attached files from outside the repository, in full below. Workers never see them: write into doneWhen every detail from them that a step needs (names, values, formats, wording).');
		for (const a of outside) {
			const name = attachmentName(a);
			parts.push('', `----- ${name} -----`, (a.text ?? '').replace(/\s+$/, ''), `----- end of ${name} -----`);
		}
	}
	if (images.length) {
		parts.push('', 'The person attached these images as visual context (in the same order as the image inputs below). Inspect them before planning. Workers do not receive these external images: describe every visual requirement they need in doneWhen; do not put external image paths in files or context.', ...images.map((a) => `- ${attachmentName(a)}`));
	}
	if (p?.previousPlan) {
		parts.push('', 'Your previous plan, which the person asked to change:', `Goal: ${p.previousPlan.goal}`);
		for (const s of p.previousPlan.steps) parts.push(`${s.id}. ${s.title} [${s.files.join(', ')}]`);
	}
	// As falas mais recentes primeiro, até o teto: uma conversa longa não empurra o pedido para fora.
	const dialog: DialogEntry[] = [];
	let chars = 0;
	for (const d of (p?.dialog ?? []).slice(-DIALOG_IN_PROMPT).reverse()) {
		if (dialog.length && chars + d.text.length > DIALOG_PROMPT_CHARS) break;
		dialog.unshift(d);
		chars += d.text.length;
	}
	if (dialog.length) {
		parts.push('', 'Conversation about this plan so far, oldest first:');
		for (const d of dialog) parts.push(d.from === 'planner' ? `You asked:\n${d.text}` : `The person said:\n${bullet(d.text)}`);
	}
	if (input.retryNote) parts.push('', `Your previous answer was rejected: ${input.retryNote}`);
	return parts.join('\n');
}

function render(input: PacketInput, doneTitles: string[], diff: string | undefined, testTail: string | undefined): string {
	if (input.kind === 'plan') return renderPlan(input);
	if (input.kind === 'review') return renderReview(input, diff);
	const parts: string[] = [WORKER_RULES, '', `Goal: ${input.goal}`];
	if (input.step) {
		parts.push('', `Current step ${input.step.id}: ${input.step.title}`, `Done when: ${input.step.doneWhen}`);
	}
	if (input.kind === 'repair' && input.reviewProblems?.length) {
		parts.push('', 'The project test passes, but a review of the branch found these problems. Fix them without breaking the test:', ...input.reviewProblems.map(bullet));
	} else if (input.kind === 'repair') {
		parts.push('', 'The project test failed. Fix the code so it passes.');
	}
	if (doneTitles.length) parts.push('', 'Steps already committed:', ...doneTitles.map((t) => `- ${t}`));
	// Lista vazia no plano quer dizer "qualquer arquivo fora da deny list", e o worker precisa ler isso, não "nenhum".
	parts.push('', 'Allowed files:', ...(input.allowedFiles.length ? input.allowedFiles.map((f) => `- ${f}`) : ['- any file that does not match the deny list']));
	if (input.context?.length) parts.push('', 'Read for context (do not edit):', ...input.context.map((f) => `- ${f}`));
	parts.push('', 'Deny list:', ...input.deny.map((d) => `- ${d}`));
	if (input.retryNote) parts.push('', `Previous attempt failed: ${input.retryNote}`);
	if (input.handoff) parts.push('', `${input.handoff} started this work and hit its quota. Its uncommitted edits are still in the working tree and included in the diff below. Review and finish them in place; do not start over or undo the parts that are right. Read the working tree for any diff content omitted by the budget.`);
	if (input.fix) {
		parts.push(
			'',
			`Your previous call already edited files for this step (the diff below, not committed yet), but the step is not done: ${input.fix}`,
			'Do not start over and do not undo the parts that are right: fix or finish the work in place.',
		);
	}
	if (diff) parts.push('', input.handoff ? 'Work so far (including uncommitted edits):' : input.fix ? 'Uncommitted edits of this step:' : 'Branch diff so far:', '```diff', diff, '```');
	if (testTail) parts.push('', `Last ${TEST_TAIL_LINES} lines of the test output:`, '```', testTail, '```');
	return parts.join('\n');
}

function truncateMiddle(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	const keep = Math.max(0, maxChars - 40);
	const head = Math.floor(keep / 2);
	return `${text.slice(0, head)}\n... [${text.length - keep} characters cut by the orchestrator] ...\n${text.slice(text.length - (keep - head))}`;
}

/**
 * Monta o pacote e corta contexto até caber no teto do caminho: primeiro o diff, depois o histórico e as linhas do
 * teste. Se nem sem o diff couber, o que resta do teste também perde o meio.
 */
export function buildPacket(input: PacketInput): WorkPacket {
	const cap = CAPS[input.path];
	let doneTitles = [...input.doneTitles];
	let diff = input.diff;
	let testTail = input.testTail ? tailLines(input.testTail) : undefined;
	let prompt = render(input, doneTitles, diff, testTail);

	const overBy = () => estimateTokens(prompt) - cap.maxTokens;
	if (overBy() > 0 && diff) {
		diff = truncateMiddle(diff, Math.max(400, diff.length - overBy() * 4 - 200));
		prompt = render(input, doneTitles, diff, testTail);
	}
	while (overBy() > 0 && doneTitles.length > 3) {
		doneTitles = [`(${doneTitles.length - 3} earlier steps omitted)`, ...doneTitles.slice(-3)];
		prompt = render(input, doneTitles, diff, testTail);
		if (doneTitles.length <= 4) break;
	}
	if (overBy() > 0 && testTail) {
		testTail = tailLines(testTail, 30);
		prompt = render(input, doneTitles, diff, testTail);
	}
	if (overBy() > 0 && diff) {
		diff = undefined;
		prompt = render(input, doneTitles, '(diff omitted: over budget)', testTail);
	}
	if (overBy() > 0 && testTail) {
		testTail = truncateMiddle(testTail, Math.max(400, testTail.length - overBy() * 4 - 200));
		prompt = render(input, doneTitles, input.diff && '(diff omitted: over budget)', testTail);
	}

	return {
		jobId: input.jobId,
		...(input.kind === 'plan' && input.planning?.attachments?.some((a) => a.image) ? {
			images: input.planning.attachments.filter((a) => a.image).map((a) => ({ name: attachmentName(a), image: a.image! })),
		} : {}),
		kind: input.kind,
		cwd: input.cwd,
		path: input.path,
		maxTurns: input.maxTurns ?? cap.maxTurns,
		readOnly: input.kind === 'plan' || input.kind === 'review',
		goal: input.goal,
		step: input.step,
		doneTitles,
		allowedFiles: input.allowedFiles,
		...(input.context?.length ? { context: input.context } : {}),
		deny: input.deny,
		diff,
		testTail,
		...(input.model ? { model: input.model } : {}),
		prompt,
		estimatedTokens: estimateTokens(prompt),
	};
}
