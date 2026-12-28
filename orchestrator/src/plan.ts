// Validação do JSON do planner. JSON inválido ganha uma nova tentativa; a segunda falha para a tarefa.
// O planner também pode responder com perguntas, quando o pedido não basta para planejar.
import * as path from 'node:path';
import { isDenied } from './project';
import { clipAtWord } from './text';
import type { Plan, PlanStep, Risk } from './types';

const RISKS: readonly Risk[] = ['low', 'medium', 'high'];

/** Mais passos que isso é sinal de passos pequenos demais: o planner refaz juntando. */
export const MAX_PLAN_STEPS = 10;
/** Teto do título guardado. O commit corta o assunto em 72 e leva o título inteiro no corpo. */
export const TITLE_MAX = 500;
export const MAX_QUESTIONS = 3;

export type PlannerReply = { kind: 'plan'; plan: Plan } | { kind: 'questions'; questions: string[] };

/** Quantos `{` do texto são tentados como começo do JSON: cada um custa ler o resto da resposta. */
const MAX_JSON_STARTS = 200;

function isJson(text: string): boolean {
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
}

/** Tira cercas de markdown e texto em volta: o modelo às vezes embrulha o JSON. */
function extractJson(text: string): string {
	// Até o último `}` primeiro: um bloco ``` dentro de uma string do JSON não é o fim da cerca.
	const last = text.lastIndexOf('}');
	let whole = '';
	for (let at = text.indexOf('{'), n = 0; !whole && at >= 0 && at < last && n < MAX_JSON_STARTS; at = text.indexOf('{', at + 1), n++) {
		const slice = text.slice(at, last + 1);
		if (isJson(slice)) whole = slice;
	}
	const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
	const body = fenced ? fenced[1] : text;
	const start = body.indexOf('{');
	const end = body.lastIndexOf('}');
	const block = start < 0 || end <= start ? '' : body.slice(start, end + 1);
	// Um `{}` na prosa depois da cerca também é JSON: vale o maior dos dois.
	if (whole && (whole.length >= block.length || !isJson(block))) return whole;
	if (!block) throw new Error('no JSON object in the answer');
	return block;
}

/** Caminho relativo à raiz, com barras normais. Recusa o que sai do repositório e o que a deny list cobre. */
function repoPaths(value: unknown, where: string, deny: readonly string[]): string[] {
	if (!Array.isArray(value) || !value.every((f) => typeof f === 'string' && f.trim())) throw new Error(`${where} must be a list of paths`);
	const files = (value as string[]).map((f) => path.posix.normalize(f.trim().replace(/\\/g, '/')));
	for (const f of files) {
		if (f === '.' || f === './') throw new Error(`${where} must name files or folders, not the whole repository`);
		if (f.startsWith('/') || f.startsWith('~/') || /^[A-Za-z]:/.test(f) || f.split('/').includes('..')) throw new Error(`${where} has a path outside the repository: ${f}`);
		if (f.split('/')[0].toLowerCase() === '.git') throw new Error(`${where} points inside .git: ${f}`);
		// Com a barra também: `secrets/**` não casa com a pasta escrita `secrets`.
		if (isDenied(f, deny) || isDenied(`${f}/`, deny)) throw new Error(`${where} includes a denied file: ${f}`);
	}
	return [...new Set(files)];
}

function parseStep(s: unknown, i: number, ids: Set<string>, deny: readonly string[]): PlanStep {
	const where = `steps[${i}]`;
	if (!s || typeof s !== 'object') throw new Error(`${where} must be an object`);
	const step = s as Record<string, unknown>;
	const id = typeof step.id === 'number' ? String(step.id) : step.id;
	if (typeof id !== 'string' || !/^[A-Za-z0-9_.-]{1,32}$/.test(id) || id.startsWith('-')) throw new Error(`${where}.id must be a short identifier`);
	if (id.startsWith('repair-')) throw new Error(`${where}.id must not start with "repair-"`);
	if (ids.has(id)) throw new Error(`${where}.id "${id}" is repeated`);
	ids.add(id);
	if (typeof step.title !== 'string' || !step.title.trim()) throw new Error(`${where}.title must be a non-empty string`);
	const files = repoPaths(step.files, `${where}.files`, deny);
	// Referência que também está em `files` já pode ser editada: fica só lá.
	const context = step.context === undefined || step.context === null ? [] : repoPaths(step.context, `${where}.context`, deny).filter((f) => !files.includes(f));
	if (typeof step.doneWhen !== 'string' || !step.doneWhen.trim()) throw new Error(`${where}.doneWhen must say what is true once the step is done`);
	if (typeof step.confidence !== 'number' || !Number.isFinite(step.confidence) || step.confidence < 0 || step.confidence > 1) {
		throw new Error(`${where}.confidence must be a number from 0 to 1`);
	}
	if (!RISKS.includes(step.risk as Risk)) throw new Error(`${where}.risk must be one of ${RISKS.join(', ')}`);
	return {
		id,
		// O título inteiro vale: o worker o recebe como instrução, e o commit leva no corpo o que não cabe no assunto.
		title: clipAtWord(step.title, TITLE_MAX),
		files,
		...(context.length ? { context } : {}),
		doneWhen: step.doneWhen.trim(),
		confidence: step.confidence,
		risk: step.risk as Risk,
	};
}

/** Lê a resposta do planner: um plano, ou as perguntas que ele precisa ver respondidas antes de planejar. */
export function parsePlannerReply(text: string, deny: readonly string[]): PlannerReply {
	let raw: unknown;
	try {
		raw = JSON.parse(extractJson(text));
	} catch (err) {
		throw new Error(`invalid JSON: ${(err as Error).message}`);
	}
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('the plan must be an object');
	const r = raw as Record<string, unknown>;
	// Perguntas no lugar do plano. Um modelo que repete as chaves do modelo de resposta manda `steps: []` junto.
	const noSteps = r.steps === undefined || (Array.isArray(r.steps) && r.steps.length === 0);
	if (noSteps && r.questions !== undefined) {
		if (!Array.isArray(r.questions) || !r.questions.length || !r.questions.every((q) => typeof q === 'string' && q.trim())) {
			throw new Error('questions must be a non-empty list of strings');
		}
		return { kind: 'questions', questions: (r.questions as string[]).slice(0, MAX_QUESTIONS).map((q) => clipAtWord(q, 300)) };
	}
	if (typeof r.goal !== 'string' || !r.goal.trim()) throw new Error('goal must be a non-empty string');
	if (!Array.isArray(r.steps) || r.steps.length === 0) throw new Error('steps must be a non-empty list');
	if (r.steps.length > MAX_PLAN_STEPS) throw new Error(`the plan has ${r.steps.length} steps; use at most ${MAX_PLAN_STEPS} by merging small ones`);
	const ids = new Set<string>();
	const steps = r.steps.map((s: unknown, i: number) => parseStep(s, i, ids, deny));
	return { kind: 'plan', plan: { goal: r.goal.trim(), steps } };
}

/** Resposta do revisor: aprovado, ou a lista do que consertar. Problema vazio ou repetido sai; aprovar com problemas é reprovar. */
export function parseReviewReply(text: string, maxProblems = 5): { approved: boolean; problems: string[] } {
	let raw: unknown;
	try {
		raw = JSON.parse(extractJson(text));
	} catch (err) {
		throw new Error(`invalid JSON: ${(err as Error).message}`);
	}
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('the review must be an object');
	const r = raw as Record<string, unknown>;
	if (typeof r.approved !== 'boolean') throw new Error('approved must be true or false');
	if (r.problems !== undefined && (!Array.isArray(r.problems) || !r.problems.every((p) => typeof p === 'string'))) {
		throw new Error('problems must be a list of strings');
	}
	const problems = [...new Set(((r.problems as string[] | undefined) ?? []).map((p) => clipAtWord(p.trim(), 500)).filter(Boolean))].slice(0, maxProblems);
	if (!r.approved && !problems.length) throw new Error('a review that does not approve must list the problems');
	return { approved: r.approved && !problems.length, problems };
}

/** Só o plano: perguntas no lugar dele são um erro aqui. */
export function parsePlan(text: string, deny: readonly string[]): Plan {
	const reply = parsePlannerReply(text, deny);
	if (reply.kind !== 'plan') throw new Error('steps must be a non-empty list');
	return reply.plan;
}
