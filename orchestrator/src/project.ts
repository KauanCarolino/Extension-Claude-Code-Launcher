// `.orquestra/project.json`: a convenção do projeto, a única peça que vai para o git.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PROVIDER_IDS, type ModelMap, type ProjectConfig, type ProviderId, type RoutePath } from './types';

/** Segredos nunca entram no pacote nem num commit, no mesmo espírito do launcher. */
export const DEFAULT_DENY: readonly string[] = [
	'**/.env',
	'**/.env.*',
	'**/*.pem',
	'**/*.key',
	'**/*.p12',
	'**/*.pfx',
	'**/id_rsa',
	'**/id_ed25519',
	'**/id_ecdsa',
	'**/id_dsa',
	'**/*.crt',
	'**/*.cer',
	'**/*.jks',
	'**/*.keystore',
	'**/.npmrc',
	'**/.netrc',
	'**/*credential*',
	// A configuração do próprio orquestrador: um worker que troca o comando de teste não pode se aprovar.
	'.orquestra/**',
	// O próprio repositório: um hook ou um `core.fsmonitor` escrito pelo worker rodaria no próximo comando git.
	// Vira regra do Claude e recusa no plano; depois da chamada, o runner compara config e hooks (git status não vê .git).
	'.git/**',
];

export const DEFAULT_PROJECT: ProjectConfig = {
	test: 'npm test',
	baseBranch: 'main',
	maxRepairCycles: 2,
	testTimeoutSec: 900,
	modelTimeoutSec: 1800,
	defaultProvider: 'claude',
	deny: [...DEFAULT_DENY],
	allowBash: [],
	remote: 'origin',
	prDraft: false,
	models: {},
	baselineTest: true,
	review: false,
	worktree: false,
};

/** Caminhos que aceitam um modelo próprio em `models`. Sem `review`, a revisão usa o modelo de `plan`. */
export const MODEL_PATHS: readonly RoutePath[] = ['plan', 'cheap', 'full', 'repair', 'review'];

/** Nome de modelo como os CLIs aceitam (`sonnet`, `claude-opus-5-5`, `gpt-5-codex`, `opus[1m]`). Nunca começa com `-`. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;

/** Nome de idioma para o prompt do planner: letras, números, espaço e pouca pontuação. */
const LANGUAGE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ()._-]{1,39}$/u;

export function orquestraDir(cwd: string): string {
	return path.join(cwd, '.orquestra');
}

export function loadProject(cwd: string): ProjectConfig {
	const file = path.join(orquestraDir(cwd), 'project.json');
	if (!fs.existsSync(file)) {
		return { ...DEFAULT_PROJECT, deny: [...DEFAULT_PROJECT.deny], allowBash: [], models: {} };
	}
	let raw: unknown;
	try {
		raw = JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch (err) {
		throw new Error(`.orquestra/project.json is not valid JSON: ${(err as Error).message}`);
	}
	return parseProject(raw);
}

export function parseProject(raw: unknown): ProjectConfig {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new Error('.orquestra/project.json must be an object');
	}
	const r = raw as Record<string, unknown>;
	const out: ProjectConfig = { ...DEFAULT_PROJECT, deny: [...DEFAULT_PROJECT.deny], allowBash: [], models: {} };
	if (r.test !== undefined) out.test = commandField(r.test, 'test');
	if (r.check !== undefined) out.check = commandField(r.check, 'check');
	if (r.baseBranch !== undefined) {
		if (typeof r.baseBranch !== 'string' || !r.baseBranch) throw new Error('baseBranch must be a non-empty string');
		out.baseBranch = r.baseBranch;
	}
	if (r.maxRepairCycles !== undefined) {
		// O teto do plano é dois reparos; o projeto pode pedir menos, nunca mais.
		if (!Number.isInteger(r.maxRepairCycles) || (r.maxRepairCycles as number) < 0 || (r.maxRepairCycles as number) > 2) {
			throw new Error('maxRepairCycles must be an integer from 0 to 2');
		}
		out.maxRepairCycles = r.maxRepairCycles as number;
	}
	if (r.testTimeoutSec !== undefined) out.testTimeoutSec = seconds(r.testTimeoutSec, 'testTimeoutSec');
	if (r.modelTimeoutSec !== undefined) out.modelTimeoutSec = seconds(r.modelTimeoutSec, 'modelTimeoutSec');
	if (r.allowBash !== undefined) {
		if (!Array.isArray(r.allowBash) || !r.allowBash.every((c) => typeof c === 'string' && c.trim())) {
			throw new Error('allowBash must be a list of command patterns');
		}
		for (const c of r.allowBash as string[]) {
			// Commit, push e PR são do orquestrador; nenhum padrão libera isso para o worker.
			if (/^\s*(git|gh)\b/i.test(c)) throw new Error(`allowBash cannot include git or gh commands: ${c}`);
			// Cada padrão vira `Bash(<padrão>)` numa lista separada por vírgulas: vírgula ou parêntese a quebraria.
			if (/[,()]/.test(c)) throw new Error(`allowBash patterns cannot contain commas or parentheses: ${c}`);
		}
		out.allowBash = (r.allowBash as string[]).map((c) => c.trim());
	}
	if (r.remote !== undefined) {
		if (typeof r.remote !== 'string' || !/^[A-Za-z0-9._/-]+$/.test(r.remote) || r.remote.startsWith('-')) {
			throw new Error('remote must be the name of a git remote');
		}
		out.remote = r.remote;
	}
	if (r.prDraft !== undefined) {
		if (typeof r.prDraft !== 'boolean') throw new Error('prDraft must be true or false');
		out.prDraft = r.prDraft;
	}
	if (r.defaultProvider !== undefined) {
		if (!PROVIDER_IDS.includes(r.defaultProvider as ProviderId)) throw new Error(`defaultProvider must be one of ${PROVIDER_IDS.join(', ')}`);
		out.defaultProvider = r.defaultProvider as ProviderId;
	}
	if (r.language !== undefined) {
		if (typeof r.language !== 'string' || !LANGUAGE_NAME.test(r.language.trim())) {
			throw new Error('language must be the name of a language, such as "English" or "Português"');
		}
		out.language = r.language.trim();
	}
	if (r.baselineTest !== undefined) {
		if (typeof r.baselineTest !== 'boolean') throw new Error('baselineTest must be true or false');
		out.baselineTest = r.baselineTest;
	}
	if (r.review !== undefined) {
		if (typeof r.review !== 'boolean') throw new Error('review must be true or false');
		out.review = r.review;
	}
	if (r.worktree !== undefined) {
		if (typeof r.worktree !== 'boolean') throw new Error('worktree must be true or false');
		out.worktree = r.worktree;
	}
	if (r.setup !== undefined) out.setup = commandField(r.setup, 'setup');
	if (r.models !== undefined) out.models = parseModels(r.models);
	if (r.deny !== undefined) {
		if (!Array.isArray(r.deny) || !r.deny.every((d) => typeof d === 'string' && d.length > 0)) {
			throw new Error('deny must be a list of glob strings');
		}
		// A lista do projeto soma à padrão: um project.json não consegue liberar segredo.
		out.deny = [...new Set([...DEFAULT_DENY, ...(r.deny as string[]).map(denyEntry)])];
	}
	return out;
}

/** Um dia: acima de ~24 dias, o `setTimeout` do Node estoura e dispara na hora, matando toda chamada. */
const MAX_TIMEOUT_SEC = 86400;

function seconds(value: unknown, name: string): number {
	if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_TIMEOUT_SEC) {
		throw new Error(`${name} must be a whole number of seconds from 1 to ${MAX_TIMEOUT_SEC}`);
	}
	return value as number;
}

/**
 * Entrada da deny list no formato que `isDenied` compara: relativa à raiz, como o `git status` mostra. `./x` e `/x`
 * viram `x`, e uma pasta (`keys/`) vira `keys/**`. Chaves e colchetes seriam texto literal, e o segredo ficaria livre.
 */
function denyEntry(entry: string): string {
	if (/[{}[\]]/.test(entry)) throw new Error(`deny entries take *, ** and ?, one pattern per entry (no {a,b} or [abc]): ${entry}`);
	const glob = entry.trim().replace(/\\/g, '/').replace(/^(?:\.?\/)+/, '');
	if (!glob) throw new Error(`deny entry names no path: ${entry}`);
	return glob.endsWith('/') ? `${glob}**` : glob;
}

/** `{ "claude": { "cheap": "sonnet" }, "codex": { "full": "gpt-5-codex" } }`: cada nome vira o `--model` daquele caminho. */
function parseModels(value: unknown): ModelMap {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('models must be an object such as {"claude": {"cheap": "sonnet"}}');
	const out: ModelMap = {};
	for (const [provider, paths] of Object.entries(value as Record<string, unknown>)) {
		if (!PROVIDER_IDS.includes(provider as ProviderId)) throw new Error(`models.${provider} is not a provider; use ${PROVIDER_IDS.join(' or ')}`);
		if (!paths || typeof paths !== 'object' || Array.isArray(paths)) throw new Error(`models.${provider} must be an object such as {"cheap": "sonnet"}`);
		const map: Partial<Record<RoutePath, string>> = {};
		for (const [route, model] of Object.entries(paths as Record<string, unknown>)) {
			if (!MODEL_PATHS.includes(route as RoutePath)) throw new Error(`models.${provider}.${route} is not a path; use ${MODEL_PATHS.join(', ')}`);
			if (typeof model !== 'string' || !MODEL_NAME.test(model)) throw new Error(`models.${provider}.${route} must be a model name, such as "sonnet"`);
			map[route as RoutePath] = model;
		}
		out[provider as ProviderId] = map;
	}
	return out;
}

function commandField(value: unknown, name: string): string | string[] {
	if (typeof value === 'string' && value.trim()) return value;
	if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string')) return value as string[];
	throw new Error(`${name} must be a command string or a non-empty list of arguments`);
}

export function commandLabel(cmd: string | string[]): string {
	return Array.isArray(cmd) ? cmd.join(' ') : cmd;
}

/** Glob mínimo: `**` atravessa pastas, `*` e `?` ficam dentro de um segmento. Sem diferença de caixa. */
export function globToRegExp(glob: string): RegExp {
	let re = '';
	const g = glob.replace(/\\/g, '/');
	for (let i = 0; i < g.length; i++) {
		const c = g[i];
		if (c === '*') {
			if (g[i + 1] === '*') {
				const slash = g[i + 2] === '/';
				re += slash ? '(?:.*/)?' : '.*';
				i += slash ? 2 : 1;
			} else {
				re += '[^/]*';
			}
		} else if (c === '?') {
			re += '[^/]';
		} else {
			re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
		}
	}
	return new RegExp(`^${re}$`, 'i');
}

export function isDenied(file: string, deny: readonly string[]): boolean {
	const normalized = file.replace(/\\/g, '/').replace(/^\.\//, '');
	return deny.some((d) => globToRegExp(d).test(normalized));
}

/** O arquivo está entre os permitidos do passo? Uma entrada que é uma pasta, com ou sem `/` no fim, libera o que há nela. */
export function isAllowed(file: string, allowed: readonly string[]): boolean {
	const f = file.replace(/\\/g, '/').toLowerCase();
	return allowed.some((a) => {
		const n = a.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
		if (n.endsWith('/')) return f.startsWith(n);
		if (/[*?]/.test(n)) return globToRegExp(n).test(f);
		return f === n || f.startsWith(`${n}/`);
	});
}
