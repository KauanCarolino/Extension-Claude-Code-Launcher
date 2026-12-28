import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import * as path from 'node:path';
import { isFile, readText } from './catalog';
import { t } from './i18n';
import { findExecutable } from './node-runtime';

/**
 * Plugins do Claude Code. Quem lista, ativa, instala e remove é o próprio `claude plugin`: o registro
 * em disco (`~/.claude/plugins`) é interno dele e o launcher não o lê nem grava.
 */
export type PluginScope = 'local' | 'project' | 'user' | 'managed' | 'claudeai' | 'builtin';

export interface PluginInfo {
	id: string;
	/** `nome@marketplace`, como o `claude plugin` o recebe. */
	pluginId: string;
	name: string;
	marketplace: string;
	scope: PluginScope;
	state: 'active' | 'disabled';
	description: string;
	version: string;
	note: string;
	/** Ausente nos plugins embutidos no Claude Code. */
	installPath?: string;
}

export interface AvailablePlugin { pluginId: string; name: string; marketplace: string; description: string }

const TIMEOUT_MS = 120_000;
const MAX_OUTPUT = 64 * 1024 * 1024;
type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string => typeof value === 'string' ? value : '';
/** O id vira argumento do `claude plugin`: um que começa com `-` seria lido como opção. */
const validPluginId = (id: string): boolean => /^[^-\s@][^\s@]*@[^\s@]+$/.test(id);

/** O binário que vem com a extensão oficial (o mesmo do chat) ou, sem ele, o `claude` do PATH. */
export async function findClaude(extensionPath: string | undefined, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): Promise<string | undefined> {
	const windows = platform === 'win32';
	const bundled = extensionPath && path.join(extensionPath, 'resources', 'native-binary', windows ? 'claude.exe' : 'claude');
	if (bundled && await isFile(bundled)) { return bundled; }
	// Sem shell, o Windows só executa `.exe`: um `claude.cmd` falharia ao abrir.
	return findExecutable('claude', { env: windows ? { ...env, PATHEXT: '.EXE' } : env, platform });
}

/** A mensagem que o `--json` do `claude plugin` dá para uma falha. */
export function failureMessage(stdout: string): string | undefined {
	try {
		const result: unknown = JSON.parse(stdout);
		return isObject(result) ? text(result.message) || undefined : undefined;
	} catch { return undefined; }
}

export function runPluginCommand(claude: string, args: readonly string[], cwd: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = execFile(claude, ['plugin', ...args], { cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true }, (error, stdout, stderr) => {
			if (!error) { resolve(stdout); return; }
			reject(new Error(error.killed ? t('O Claude Code não respondeu a tempo.') : failureMessage(stdout) ?? (stderr.trim() || error.message)));
		});
		child.stdin?.end();
	});
}

function parse(stdout: string): unknown {
	try { return JSON.parse(stdout); } catch { throw new Error(t('O Claude Code não devolveu a lista de plugins. Atualize a extensão oficial.')); }
}

function samePath(a: string, b: string): boolean {
	const same = (x: string, y: string) => process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
	// O Claude Code grava o caminho real; o workspace pode ter sido aberto por um link.
	const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
	const [x, y] = [path.resolve(a), path.resolve(b)];
	return same(x, y) || same(real(x), real(y));
}

function scopeOf(entry: Json, marketplace: string): PluginScope {
	if (marketplace === 'builtin') { return 'builtin'; }
	if (entry.scope === 'synced') { return 'claudeai'; }
	// Um escopo desconhecido fica só para leitura, como os da organização.
	return entry.scope === 'local' || entry.scope === 'project' || entry.scope === 'user' ? entry.scope : 'managed';
}

/** Saída de `claude plugin list --json` rodado em `project`. Instalações de outros projetos também vêm nela e são ignoradas. */
export function parsePlugins(stdout: string, project?: string): PluginInfo[] {
	const list = parse(stdout);
	return (Array.isArray(list) ? list : []).filter(isObject).flatMap((entry): PluginInfo[] => {
		const pluginId = text(entry.id), projectPath = text(entry.projectPath);
		if (!validPluginId(pluginId) || projectPath && !(project && samePath(projectPath, project))) { return []; }
		const [name, marketplace] = pluginId.split('@'), scope = scopeOf(entry, marketplace);
		const error = Array.isArray(entry.errors) ? text(entry.errors[0]) : '';
		return [{
			id: `${scope}:${pluginId}`, pluginId, name: text(entry.displayName) || name, marketplace, scope,
			state: entry.enabled === true ? 'active' : 'disabled',
			description: text(entry.summary), version: entry.version === 'unknown' ? '' : text(entry.version),
			note: error && t('Erro ao carregar: {0}', error), installPath: text(entry.installPath) || undefined,
		}];
	});
}

/** Saída de `claude plugin list --json --available`: o que os marketplaces oferecem e ainda não está instalado. */
export function parseAvailable(stdout: string): AvailablePlugin[] {
	const listing = parse(stdout);
	return (isObject(listing) && Array.isArray(listing.available) ? listing.available : []).filter(isObject)
		.map((entry) => ({ pluginId: text(entry.pluginId), name: text(entry.name), marketplace: text(entry.marketplaceName), description: text(entry.description) }))
		.filter((plugin) => validPluginId(plugin.pluginId));
}

const manifestFile = (installPath: string) => path.join(installPath, '.claude-plugin', 'plugin.json');

/** Descrição do manifesto: a listagem do `claude` só a traz para os plugins embutidos. */
export async function withDescription(plugin: PluginInfo): Promise<PluginInfo> {
	if (plugin.description || !plugin.installPath) { return plugin; }
	try {
		const read = await readText(manifestFile(plugin.installPath), 1024 * 1024);
		const manifest: unknown = read.kind === 'content' ? JSON.parse(read.text) : undefined;
		return isObject(manifest) ? { ...plugin, description: text(manifest.description) } : plugin;
	} catch { return plugin; }
}

/** O que abrir ao clicar no nome: o README do plugin ou o manifesto. */
export async function pluginDocument(installPath: string): Promise<string | undefined> {
	for (const file of [path.join(installPath, 'README.md'), manifestFile(installPath)]) { if (await isFile(file)) { return file; } }
	return undefined;
}
