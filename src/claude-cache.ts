import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { claudeConfigDir } from './catalog';
import { codexHome } from './orchestra';
import { m } from './i18n';

/**
 * Cache do Claude Code: só o que ele refaz sozinho ou não usa mais. Conversas, memória, plugins, login e
 * `file-history` (pontos de restauração) ficam de fora: apagá-los tira algo do usuário.
 */
export const UNUSED_DAYS = 7;
/** Pastas de `~/.claude` que a documentação diz não fazerem falta: https://code.claude.com/docs/en/claude-directory */
const CONFIG_LEFTOVERS = ['shell-snapshots', 'debug', 'image-cache', 'todos', 'statsig'];

interface CachePlace { codex?: boolean; label: string; roots: string[]; /** Nível das pastas removíveis: 2 em `<projeto>/<sessão>`. */ depth: number }
export interface CacheItem { path: string; bytes: number }
export interface CacheReport { places: Array<{ codex?: boolean; label: string; bytes: number }>; unused: CacheItem[]; disk?: { total: number; free: number } }

export function cachePlaces(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = os.homedir(), uid = process.getuid?.()): CachePlace[] {
	const windows = platform === 'win32';
	const temp = path.join(env.CLAUDE_CODE_TMPDIR || (windows ? os.tmpdir() : '/tmp'), windows ? 'claude' : `claude-${uid}`);
	const logs = windows ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'claude-cli-nodejs', 'Cache')
		: path.join(platform === 'darwin' ? path.join(home, 'Library', 'Caches') : env.XDG_CACHE_HOME || path.join(home, '.cache'), 'claude-cli-nodejs');
	return [
		{ label: m('Arquivos temporários das sessões'), roots: [temp], depth: 2 },
		{ label: m('Logs do Claude Code'), roots: [logs], depth: 1 },
		{ label: m('Sobras na pasta de configuração'), roots: CONFIG_LEFTOVERS.map((name) => path.join(claudeConfigDir(env, home), name)), depth: 1 },
		{ codex: true, label: m('Cache do Codex'), roots: [path.join(codexHome(env, home), 'cache'), path.join(codexHome(env, home), 'models_cache.json')], depth: 1 },
	];
}

/** Tamanho e última alteração, sem seguir links. O que não pôde ser lido conta como em uso. */
async function measure(target: string): Promise<{ bytes: number; newest: number }> {
	try {
		const stat = await fs.lstat(target);
		if (!stat.isDirectory()) { return { bytes: stat.size, newest: stat.mtimeMs }; }
		const parts = await Promise.all((await fs.readdir(target)).map((name) => measure(path.join(target, name))));
		// A data da pasta também conta: pacotes extraídos trazem arquivos com datas antigas.
		return parts.reduce((sum, part) => ({ bytes: sum.bytes + part.bytes, newest: Math.max(sum.newest, part.newest) }), { bytes: 0, newest: stat.mtimeMs });
	} catch { return { bytes: 0, newest: Infinity }; }
}

async function itemsIn(directory: string, depth: number): Promise<string[]> {
	try {
		if (!(await fs.lstat(directory)).isDirectory()) { return []; }
		const children = (await fs.readdir(directory)).map((name) => path.join(directory, name));
		return depth === 1 ? children : (await Promise.all(children.map((child) => itemsIn(child, depth - 1)))).flat();
	} catch { return []; }
}

const isUnused = (newest: number, now: number): boolean => now - newest > UNUSED_DAYS * 24 * 60 * 60 * 1000;

/** Sessões abertas agora (`sessions/<pid>.json`). */
async function openSessions(config: string): Promise<string[]> {
	return Promise.all((await itemsIn(path.join(config, 'sessions'), 1)).filter((file) => file.endsWith('.json')).map(async (file) => {
		try { return String((JSON.parse(await fs.readFile(file, 'utf8')) as { sessionId?: unknown }).sessionId); } catch { return ''; }
	}));
}

/** Sessões abertas agora ou com mensagens recentes: os temporários delas ficam, mesmo antigos. */
async function sessionsInUse(config: string, now: number): Promise<Set<string>> {
	const open = await openSessions(config);
	const recent = await Promise.all((await itemsIn(path.join(config, 'projects'), 2)).map(async (file) => {
		try { return isUnused((await fs.stat(file)).mtimeMs, now) ? '' : path.basename(file, '.jsonl'); } catch { return path.basename(file, '.jsonl'); }
	}));
	return new Set([...open, ...recent]);
}

/** Conferido de novo na hora de apagar: uma sessão pode ter voltado a usar a pasta. */
export async function stillUnused(target: string, now = Date.now(), config = claudeConfigDir()): Promise<boolean> {
	const name = path.basename(target);
	if ((await openSessions(config)).includes(name)) { return false; }
	// Só os arquivos desta sessão: reler todas as conversas a cada item apagado é lento.
	for (const project of await itemsIn(path.join(config, 'projects'), 1)) {
		for (const file of [name, `${name}.jsonl`]) {
			try { if (!isUnused((await fs.stat(path.join(project, file))).mtimeMs, now)) { return false; } } catch (error) {
				if (!['ENOENT', 'ENOTDIR'].includes((error as { code?: string }).code ?? '')) { return false; }
			}
		}
	}
	return isUnused((await measure(target)).newest, now);
}

/** Disco da pasta de configuração. shortcut: temporários em outro disco entram nesta conta; medir por disco se isso virar caso real. */
async function diskOf(target: string): Promise<CacheReport['disk']> {
	try {
		const { bsize, blocks, bavail } = await fs.statfs(target);
		return blocks > 0 ? { total: blocks * bsize, free: bavail * bsize } : undefined;
	} catch { return undefined; }
}

export async function scanClaudeCache(places = cachePlaces(), now = Date.now(), config = claudeConfigDir()): Promise<CacheReport> {
	const unused: CacheItem[] = [], inUse = await sessionsInUse(config, now);
	const sizes = await Promise.all(places.map(async ({ label, roots, depth, codex }) => {
		if (codex) {
			const sizes = await Promise.all(roots.map(measure));
			return { codex, label, bytes: sizes.reduce((sum, item) => sum + item.bytes, 0) };
		}
		const items = (await Promise.all(roots.map((root) => itemsIn(root, depth)))).flat();
		const measured = await Promise.all(items.map(async (item) => ({ path: item, ...await measure(item) })));
		unused.push(...measured.filter(({ path: item, bytes, newest }) => bytes > 0 && isUnused(newest, now) && !inUse.has(path.basename(item))).map(({ path: item, bytes }) => ({ path: item, bytes })));
		return { label, bytes: measured.reduce((sum, { bytes }) => sum + bytes, 0) };
	}));
	return { places: sizes, unused, disk: await diskOf(config) };
}
