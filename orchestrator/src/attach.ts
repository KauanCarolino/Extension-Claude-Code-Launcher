// Arquivos de contexto que a pessoa anexa ao pedido (`--context`). Um arquivo do repositório vai pelo caminho:
// o planner lê e o repassa ao `context` dos passos. Um de fora não é legível pelos modelos (a pasta deles é o
// repositório, e `.orquestra/` está na deny list): texto vai no prompt e imagens vão como conteúdo visual.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isDenied } from './project';
import type { Attachment } from './types';

export const MAX_ATTACHMENTS = 10;
/** Teto do texto de um arquivo de fora do repositório: o prompt do planner não é cortado. */
export const MAX_OUTSIDE_CHARS = 60_000;
/** Teto da soma dos textos de fora numa tarefa. */
export const MAX_OUTSIDE_TOTAL = 120_000;
export const MAX_IMAGE_BYTES = 5_000_000;
export const MAX_IMAGES_TOTAL = 20_000_000;

/** Reconhece o conteúdo, sem confiar na extensão escolhida no seletor. */
function imageType(bytes: Buffer): NonNullable<Attachment['image']>['mediaType'] | undefined {
	if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
	if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
	if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
	return undefined;
}

function inside(root: string, file: string): string | undefined {
	const rel = path.relative(root, file);
	if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return undefined;
	return rel.split(path.sep).join('/');
}

/** Nome que o modelo e a pessoa veem: o caminho no repositório, ou o nome do arquivo de fora. */
export function attachmentName(a: Attachment): string {
	return a.text === undefined && !a.image ? a.path : a.path.replace(/\\/g, '/').split('/').pop()!;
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
	let imageBytes = existing.reduce((n, a) => n + (a.image ? Buffer.byteLength(a.image.data, 'base64') : 0), 0);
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
		const key = rel ?? real.split(path.sep).join('/');
		let attachment: Attachment;
		if (rel) {
			if (rel.split('/')[0].toLowerCase() === '.git') throw new Error(`context points inside .git: ${file}`);
			if (isDenied(rel, deny)) throw new Error(`context file is on the deny list: ${rel}`);
			if (seen.has(key)) continue;
			attachment = { path: rel };
		} else {
			const name = path.basename(real);
			if (isDenied(name, deny)) throw new Error(`context file is on the deny list: ${name}`);
			if (seen.has(key)) continue;
			// Bytes, não caracteres: um arquivo bem maior que o teto nem é lido.
			if (stat.size > MAX_IMAGE_BYTES) throw new Error(`${name} is too large to attach from outside the repository (at most ${MAX_IMAGE_BYTES} bytes)`);
			const bytes = fs.readFileSync(real);
			const mediaType = imageType(bytes);
			if (mediaType) {
				attachment = { path: key, image: { mediaType, data: bytes.toString('base64') } };
			} else {
				if (bytes.includes(0)) throw new Error(`${name} is not a text file or a supported image (PNG, JPEG, GIF, WebP)`);
				const raw = bytes.toString('utf8');
				const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
				if (text.length > MAX_OUTSIDE_CHARS) throw new Error(`${name} has ${text.length} characters; a file from outside the repository takes at most ${MAX_OUTSIDE_CHARS}: copy it into the repository and attach it from there`);
				attachment = { path: real.split(path.sep).join('/'), text };
			}
		}
		// realpath já deu a grafia do disco: o mesmo arquivo pedido de dois jeitos é um só.
		seen.add(attachment.path);
		outsideChars += attachment.text?.length ?? 0;
		imageBytes += attachment.image ? Buffer.byteLength(attachment.image.data, 'base64') : 0;
		if (imageBytes > MAX_IMAGES_TOTAL) throw new Error(`the attached images add up to more than ${MAX_IMAGES_TOTAL} bytes`);
		if (outsideChars > MAX_OUTSIDE_TOTAL) throw new Error(`the files from outside the repository add up to more than ${MAX_OUTSIDE_TOTAL} characters; copy the larger ones into the repository and attach them from there`);
		out.push(attachment);
	}
	if (existing.length + out.length > MAX_ATTACHMENTS) throw new Error(`at most ${MAX_ATTACHMENTS} context files per job`);
	return out;
}
