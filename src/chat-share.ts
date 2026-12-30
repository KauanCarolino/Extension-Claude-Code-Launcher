// O arquivo com que uma pessoa passa a conversa do chat a outra. Quem o abre não confia nele: só entram os campos conferidos aqui.
import * as fs from 'node:fs';
import type { ChatItem } from './chat';
import type { ProviderId } from './chat-agents';

export const SHARE_EXTENSION = '.launcher-chat.json';
export const MAX_SHARE_BYTES = 20 * 1024 * 1024;
const FORMAT = 'launcher-chat', VERSION = 1;

export interface SharedChat { title: string; /** A pasta do projeto na máquina de quem exportou. */ folder: string; items: ChatItem[] }

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const str = (value: unknown): string => typeof value === 'string' ? value : '';
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** `undefined` quando passa do que a importação aceita. */
export function writeShare({ title, folder, items }: SharedChat, outputs: boolean): string | undefined {
	const kept = items.map(({ imported: _imported, ...item }) => item.kind === 'tool' && !outputs ? { ...item, output: '' } : item);
	const text = JSON.stringify({ format: FORMAT, version: VERSION, exported: new Date().toISOString(), title, folder, items: kept }, null, 1);
	return Buffer.byteLength(text) > MAX_SHARE_BYTES ? undefined : text;
}

/** `undefined` quando não é um arquivo de contexto, veio de um formato mais novo ou está danificado. */
export function parseShare(text: string): SharedChat | undefined {
	let data: unknown;
	try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return undefined; }
	if (!isObject(data) || data.format !== FORMAT || data.version !== VERSION || !Array.isArray(data.items) || !data.items.length) { return undefined; }
	const items = data.items.map(readItem);
	return items.every((item) => item !== undefined) ? { title: str(data.title).trim().slice(0, 80), folder: str(data.folder).slice(0, 1000), items } : undefined;
}

export async function readShare(file: string): Promise<SharedChat | undefined> {
	return (await fs.promises.stat(file)).size > MAX_SHARE_BYTES ? undefined : parseShare(await fs.promises.readFile(file, 'utf8'));
}

function readItem(value: unknown, index: number): ChatItem | undefined {
	if (!isObject(value)) { return undefined; }
	const by: ProviderId | undefined = value.by === 'claude' || value.by === 'codex' || value.by === 'local' ? value.by : undefined;
	if (!by) { return undefined; }
	// Um id próprio: o de quem exportou poderia coincidir com o de uma resposta nova.
	const base: Pick<ChatItem, 'by' | 'imported'> = { by, imported: true }, id = `import:${index}`, text = str(value.text);
	switch (value.kind) {
		case 'user': return { ...base, kind: 'user', text, files: strings(value.files) };
		case 'assistant': return { ...base, kind: 'assistant', id, text, model: str(value.model) || undefined, effort: str(value.effort) || undefined };
		case 'error': return { ...base, kind: 'error', text };
		case 'tool': return { ...base, kind: 'tool', id, name: str(value.name), summary: str(value.summary), detail: str(value.detail), output: str(value.output),
			status: value.status === 'done' || value.status === 'failed' ? value.status : 'stopped' };
		case 'ask': {
			const answer = value.answer === 'allow' || value.answer === 'always' || value.answer === 'deny' ? value.answer : 'closed';
			const fields = Array.isArray(value.fields) ? value.fields.filter(isObject).map((field) => ({ id: str(field.id), title: str(field.title),
				options: (Array.isArray(field.options) ? field.options : []).filter(isObject).map((option) => ({ value: str(option.value), label: str(option.label) })) })) : undefined;
			const given = value.answers;
			// A página espera uma lista para cada campo.
			const answers = fields && isObject(given) ? Object.fromEntries(fields.map((field) => [field.id, strings(given[field.id])])) : undefined;
			return { ...base, kind: 'ask', id, name: str(value.name), detail: str(value.detail), reason: str(value.reason), canRemember: false, link: value.link === true, answer, fields, answers };
		}
		default: return undefined;
	}
}
