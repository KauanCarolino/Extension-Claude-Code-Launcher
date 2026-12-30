// Lê as conversas que o Codex guarda em <CODEX_HOME>/sessions/AAAA/MM/DD/rollout-*.jsonl.
// Ao contrário do Claude, as pastas são por data: o projeto de cada conversa está no `cwd` da primeira linha.

import * as fs from 'fs';
import * as path from 'path';
import { Buffer as ByteBuffer } from 'buffer';
import * as os from 'os';
import { REQUEST_HEADING } from './chat-agents';
import { t } from './i18n';
import { codexHome } from './orchestra';
import { realFolder, type SessionListing } from './sessions';

/** A primeira linha (`session_meta`) traz as instruções do sistema e passa de 20 KiB. */
const META_BYTES = 128 * 1024;
/** A primeira mensagem do usuário vem depois das instruções e do AGENTS.md: até ~500 KiB nas sessões reais. */
const HEAD_BYTES = 1024 * 1024;
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
/** Arquivos cujo começo é lido, entre os mudados mais recentemente. */
const MAX_FILES = 256;
/** Arquivos cuja data é consultada: uma conversa antiga retomada hoje fica na pasta do dia em que começou. */
const MAX_STAT_FILES = 10000;
const MAX_TITLE = 80;
const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `headRead`: o título já foi procurado no primeiro MiB (só se faz para conversas de pastas abertas). */
interface CodexMeta { id: string; cwd: string; title: string | null; headRead: boolean; provider: 'codex' | 'local' }
const metaCache = new Map<string, { mtime: number; size: number; meta: CodexMeta | null }>();
const MAX_CACHE = 1000;

/** Prefixo dos ids de conversas armazenadas pelo Codex. */
export const CODEX_SESSION_PREFIX = 'codex:';
export const LOCAL_SESSION_PREFIX = 'local:';
/** Nome de cliente do agente Local, que o Codex grava como `originator`. O provedor não serve: o `config.toml` também pode escolher o Ollama. */
export const LOCAL_ORIGINATOR = 'agent-lobby-local';

/** Pasta do Codex desta máquina: `CODEX_HOME`, ou `~/.codex`. */
export function localCodexHome(): string { return codexHome(process.env, os.homedir()); }

export function codexSessionsDir(codexHome: string): string { return path.join(codexHome, 'sessions'); }

/** Conversas do Codex abertas numa das `folders`, da mais recente para a mais antiga. */
export async function listCodexSessionsAsync(codexHome: string, folders: readonly string[], limit: number, cancelled: () => boolean = () => false, includeLocal = true): Promise<SessionListing> {
	const result: SessionListing = { sessions: [], partial: false, scanned: 0, total: 0 };
	const wanted = new Set(folders.map(folderKey));
	const files = await newestFiles(codexSessionsDir(codexHome), MAX_STAT_FILES + 1, result, cancelled);
	if (files.length > MAX_STAT_FILES) { result.partial = true; }
	result.total = files.length;
	files.length = Math.min(files.length, MAX_FILES);
	let names: Map<string, string> | undefined;
	for (const item of files) {
		if (cancelled() || result.sessions.length >= Math.max(0, limit)) { break; }
		result.scanned += 1;
		const cached = metaCache.get(item.file);
		let meta: CodexMeta | null;
		if (cached && cached.mtime === item.mtime && cached.size === item.size) { meta = cached.meta; }
		else {
			let head = await readHead(item.file, Math.min(item.size, META_BYTES));
			let whole = item.size <= META_BYTES;
			// Instruções do sistema maiores que o normal: a primeira linha não coube, lê até 1 MiB.
			if (head !== null && !whole && !head.includes('\n')) {
				head = await readHead(item.file, Math.min(item.size, HEAD_BYTES));
				whole = item.size <= HEAD_BYTES;
			}
			if (cancelled()) { break; }
			if (head === null) { result.partial = true; continue; }
			meta = parseMeta(head, whole);
			metaCache.delete(item.file);
			metaCache.set(item.file, { mtime: item.mtime, size: item.size, meta });
			while (metaCache.size > MAX_CACHE) { metaCache.delete(metaCache.keys().next().value as string); }
		}
		if (!meta || !includeLocal && meta.provider === 'local' || !wanted.has(folderKey(meta.cwd))) { continue; }
		// Só busca o título além do começo na conversa de um projeto aberto: essa leitura é cara.
		if (!meta.title && !meta.headRead) {
			const head = await readHead(item.file, Math.min(item.size, HEAD_BYTES));
			if (cancelled()) { break; }
			if (head !== null) { meta.title = firstUserText(head); meta.headRead = true; }
		}
		names ??= await threadNames(codexHome);
		const title = clip(names.get(meta.id) || meta.title || t('Conversa sem título'));
		result.sessions.push({ id: (meta.provider === 'local' ? LOCAL_SESSION_PREFIX : CODEX_SESSION_PREFIX) + meta.id,
			title, aliases: [], updated: item.mtime, provider: meta.provider });
	}
	return result;
}

/** Caminhos do Windows chegam com a unidade em maiúscula ou minúscula: compara sem diferenciar. */
function folderKey(folder: string): string {
	const resolved = realFolder(path.resolve(folder));
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Percorre ano, mês e dia em ordem decrescente e para ao juntar `max` arquivos; devolve-os pela data de mudança. */
async function newestFiles(root: string, max: number, result: SessionListing, cancelled: () => boolean): Promise<Array<{ file: string; mtime: number; size: number }>> {
	const out: Array<{ file: string; mtime: number; size: number }> = [];
	const entries = async (dir: string) => {
		try { return (await fs.promises.readdir(dir, { withFileTypes: true })).sort((a, b) => b.name.localeCompare(a.name)); }
		catch (error) { if ((error as { code?: string }).code !== 'ENOENT') { result.partial = true; } return []; }
	};
	const walk = async (dir: string, depth: number): Promise<void> => {
		const items = await entries(dir);
		if (depth < 3) {
			for (const item of items) {
				if (out.length >= max || cancelled()) { return; }
				if (item.isDirectory() && /^\d+$/.test(item.name)) { await walk(path.join(dir, item.name), depth + 1); }
			}
			return;
		}
		const day: typeof out = [];
		for (const item of items) {
			if (!item.isFile() || !item.name.endsWith('.jsonl')) { continue; }
			const file = path.join(dir, item.name);
			try { const stat = await fs.promises.lstat(file); day.push({ file, mtime: stat.mtimeMs, size: stat.size }); }
			catch { /* Arquivo sumiu entre o readdir e o stat. */ }
		}
		out.push(...day.sort((a, b) => b.mtime - a.mtime));
	};
	await walk(root, 0);
	// Uma conversa antiga retomada hoje continua na pasta do dia em que começou: a ordem final é pela data de mudança.
	return out.sort((a, b) => b.mtime - a.mtime);
}

async function readHead(file: string, bytes: number): Promise<string | null> {
	let handle: fs.promises.FileHandle | undefined;
	try {
		handle = await fs.promises.open(file, 'r');
		const buffer = ByteBuffer.alloc(bytes);
		const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
		return buffer.toString('utf8', 0, bytesRead);
	} catch { return null; }
	finally { await handle?.close().catch(() => undefined); }
}

/** `session_meta` de uma conversa de pessoa. Subagentes (`source` objeto) e o `codex exec` (orquestrador) ficam de fora. */
export function parseMeta(head: string, whole = false): CodexMeta | null {
	const newline = head.indexOf('\n');
	let entry: any;
	try { entry = JSON.parse(newline < 0 ? head : head.slice(0, newline)); } catch { return null; }
	const payload = entry?.type === 'session_meta' ? entry.payload : undefined;
	if (!payload || typeof payload.id !== 'string' || !THREAD_ID.test(payload.id) || typeof payload.cwd !== 'string' || !path.isAbsolute(payload.cwd)
		|| typeof payload.source !== 'string' || payload.source === 'exec') { return null; }
	return { id: payload.id, cwd: payload.cwd, title: firstUserText(head), headRead: whole, provider: payload.originator === LOCAL_ORIGINATOR ? 'local' : 'codex' };
}

/** Primeira mensagem do usuário, sem o contexto que o Codex injeta (`<environment_context>`, `# AGENTS.md instructions`) nem o do editor. */
function firstUserText(text: string): string | null {
	for (const line of text.split('\n')) {
		if (!line.includes('"role":"user"')) { continue; }
		let entry: any;
		try { entry = JSON.parse(line); } catch { continue; }
		const payload = entry?.payload;
		if (entry?.type !== 'response_item' || payload?.type !== 'message' || payload.role !== 'user' || !Array.isArray(payload.content)) { continue; }
		for (const block of payload.content) {
			const value = block?.type === 'input_text' && typeof block.text === 'string' ? block.text.split(REQUEST_HEADING).at(-1).trim() : '';
			if (value && !value.startsWith('<') && !value.startsWith('# AGENTS.md')) { return value; }
		}
	}
	return null;
}

/** `session_index.jsonl`: o nome que o Codex deu (ou a pessoa trocou) a cada conversa. A última linha de um id vale. */
async function threadNames(codexHome: string): Promise<Map<string, string>> {
	const names = new Map<string, string>();
	const file = path.join(codexHome, 'session_index.jsonl');
	try {
		const stat = await fs.promises.stat(file);
		const text = await readHead(file, Math.min(stat.size, MAX_INDEX_BYTES));
		for (const line of (text ?? '').split('\n')) {
			try {
				const entry = JSON.parse(line);
				if (typeof entry?.id === 'string' && typeof entry.thread_name === 'string' && entry.thread_name.trim()) { names.set(entry.id, entry.thread_name.trim()); }
			} catch { /* Linha vazia ou cortada no limite. */ }
		}
	} catch { /* Sem índice: fica a primeira mensagem. */ }
	return names;
}

function clip(text: string): string {
	const oneLine = text.replace(/\s+/g, ' ').trim();
	return oneLine.length > MAX_TITLE ? `${oneLine.slice(0, MAX_TITLE - 1)}…` : oneLine;
}
