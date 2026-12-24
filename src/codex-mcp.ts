import { readText } from './catalog';
import { t } from './i18n';
import { describeEntry, type McpServer } from './mcp';

/** O `config.toml` do Codex cabe com folga nisto; maior que isso não é lido. */
const MAX_CONFIG = 2 * 1024 * 1024;

const NAME = String.raw`"(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+`;
const SERVER_HEADER = new RegExp(String.raw`^\s*\[\s*mcp_servers\s*\.\s*(${NAME})\s*\]\s*(?:#.*)?$`);
/** Strings e comentários: um `#` dentro de aspas é texto, e uma string dentro de comentário não conta. */
const STRING = /"((?:[^"\\]|\\.)*)"|'([^'\n]*)'|#.*/g;

function unquote(basic: string | undefined, literal: string | undefined): string {
	if (literal !== undefined) { return literal; }
	try { return JSON.parse(`"${basic ?? ''}"`) as string; } catch { return basic ?? ''; }
}

const firstString = (value: string): string | undefined => {
	const match = new RegExp(STRING.source).exec(value);
	return match ? unquote(match[1], match[2]) : undefined;
};

/** Colchetes fora de strings: diz quando um array de várias linhas termina. */
const bracketDepth = (text: string): number => {
	const bare = text.replace(STRING, '');
	return (bare.match(/\[/g)?.length ?? 0) - (bare.match(/\]/g)?.length ?? 0);
};

export interface CodexServerEntry { name: string; line: number; command?: string; args: string[]; url?: string; enabled: boolean }

/**
 * Lê as tabelas `[mcp_servers.<nome>]` do `config.toml` do Codex, só o que a lista mostra.
 * shortcut: não lê as formas em linha (`mcp_servers.x = { ... }`); trocar por um parser TOML se aparecerem.
 */
export function parseCodexServers(text: string): CodexServerEntry[] {
	const servers: CodexServerEntry[] = [];
	let current: CodexServerEntry | undefined;
	const lines = text.split(/\r?\n/);
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		const header = SERVER_HEADER.exec(line);
		if (header) {
			const raw = header[1];
			const name = raw.startsWith('"') ? unquote(raw.slice(1, -1), undefined) : raw.startsWith("'") ? raw.slice(1, -1) : raw;
			current = { name, line: index, args: [], enabled: true };
			servers.push(current);
			continue;
		}
		// Qualquer outra tabela, inclusive `[mcp_servers.x.env]`, encerra a do servidor.
		if (/^\s*\[/.test(line)) { current = undefined; continue; }
		if (!current) { continue; }
		const pair = /^\s*([A-Za-z_]+)\s*=\s*(.*)$/.exec(line);
		if (!pair) { continue; }
		const [, key, value] = pair;
		if (key === 'command') { current.command = firstString(value); }
		else if (key === 'url') { current.url = firstString(value); }
		else if (key === 'enabled') { current.enabled = !/^false\b/.test(value.trim()); }
		else if (key === 'args') {
			let whole = value, depth = bracketDepth(value);
			while (depth > 0 && index + 1 < lines.length) { index++; whole += `\n${lines[index]}`; depth += bracketDepth(lines[index]); }
			current.args = [...whole.matchAll(STRING)].filter((match) => !match[0].startsWith('#')).map((match) => unquote(match[1], match[2]));
		}
	}
	return servers;
}

/** Servidores do Codex num `config.toml`, no formato da aba MCP. Somente leitura. */
export async function loadCodexMcp(file: string, scope: 'codex' | 'codexGlobal'): Promise<McpServer[]> {
	const read = await readText(file, MAX_CONFIG).catch(() => undefined);
	if (read?.kind !== 'content') { return []; }
	return parseCodexServers(read.text).map((entry) => {
		const described = describeEntry(entry.url ? { type: 'http', url: entry.url } : { command: entry.command, args: entry.args });
		const state = described.problem ? 'broken' : entry.enabled ? 'active' : 'disabled';
		return {
			id: `${scope}:${entry.name}`, name: entry.name, scope, transport: described.transport, target: described.target, state,
			note: described.problem ?? (entry.enabled ? '' : t('Desligado no config.toml do Codex (enabled = false).')),
			canToggle: false, file, keyPath: [], line: entry.line,
		};
	});
}
