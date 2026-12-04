// Arquivos de contexto que a pessoa anexa ao pedido (`--context`). Um arquivo do repositório vai pelo caminho:
// o planner lê e o repassa ao `context` dos passos. Um de fora não é legível pelos modelos (a pasta deles é o
// repositório, e `.orquestra/` está na deny list): o texto dele vai inteiro para o planner, com teto.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isDenied } from './project';
import type { Attachment } from './types';

export const MAX_ATTACHMENTS = 10;
/** Teto do texto de um arquivo de fora do repositório: o prompt do planner não é cortado. */
export const MAX_OUTSIDE_CHARS = 60_000;
/** Teto da soma dos textos de fora numa tarefa. */
export const MAX_OUTSIDE_TOTAL = 120_000;

function inside(root: string, file: string): string | undefined {
	const rel = path.relative(root, file);
	if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return undefined;
	return rel.split(path.sep).join('/');
}

/** Nome que o modelo e a pessoa veem: o caminho no repositório, ou o nome do arquivo de fora. */
export function attachmentName(a: Attachment): string {
	return a.text === undefined ? a.path : path.basename(a.path);
}

/**
 * Confere e lê os arquivos pedidos. `from` é a pasta de onde os caminhos relativos partem (a do terminal).
 * Devolve só os novos: um arquivo que já está em `existing` não entra de novo. Qualquer recusa para tudo,
 * antes de um job nascer ou de o plano mudar.
 */
export function resolveAttachments(root: string, from: string, files: readonly string[], deny: readonly string[], existing: readonly Attachment[] = []): Attachment[] {
	const realRoot = fs.realpathSync.native(root);
	const out: Attachment[] = [];
	const seen = new Set(existing.map((a) => a.path));
	let outsideChars = existing.reduce((n, a) => n + (a.text?.length ?? 0), 0);
	for (const file of files) {
		const abs = path.resolve(from, file);
		let real: string;
		try {
			real = fs.realpathSync.native(abs);
		} catch {
			throw new Error(`context file not found: ${file}`);
		}
		const stat = fs.statSync(real);
		if (!stat.isFile()) throw new Error(`context must be a file: ${file}`);
		const rel = inside(realRoot, real);
		let attachment: Attachment;
		if (rel) {
			if (rel.split('/')[0].toLowerCase() === '.git') throw new Error(`context points inside .git: ${file}`);
			if (isDenied(rel, deny)) throw new Error(`context file is on the deny list: ${rel}`);
			attachment = { path: rel };
		} else {
			const name = path.basename(real);
			if (isDenied(name, deny)) throw new Error(`context file is on the deny list: ${name}`);
			// Bytes, não caracteres: um arquivo bem maior que o teto nem é lido.
			if (stat.size > MAX_OUTSIDE_CHARS * 4) throw new Error(`${name} is too large to send from outside the repository (at most ${MAX_OUTSIDE_CHARS} characters); copy it into the repository and attach it from there`);
			const bytes = fs.readFileSync(real);
			if (bytes.includes(0)) throw new Error(`${name} is not a text file; a file from outside the repository goes as text, so copy it into the repository and attach it from there`);
			const raw = bytes.toString('utf8');
			const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
			if (text.length > MAX_OUTSIDE_CHARS) throw new Error(`${name} has ${text.length} characters; a file from outside the repository takes at most ${MAX_OUTSIDE_CHARS}: copy it into the repository and attach it from there`);
			attachment = { path: real.split(path.sep).join('/'), text };
		}
		// realpath já deu a grafia do disco: o mesmo arquivo pedido de dois jeitos é um só.
		if (seen.has(attachment.path)) continue;
		seen.add(attachment.path);
		outsideChars += attachment.text?.length ?? 0;
		if (outsideChars > MAX_OUTSIDE_TOTAL) throw new Error(`the files from outside the repository add up to more than ${MAX_OUTSIDE_TOTAL} characters; copy the larger ones into the repository and attach them from there`);
		out.push(attachment);
	}
	if (existing.length + out.length > MAX_ATTACHMENTS) throw new Error(`at most ${MAX_ATTACHMENTS} context files per job`);
	return out;
}
