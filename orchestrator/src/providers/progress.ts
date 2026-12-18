// Andamento de uma chamada de modelo: uma linha curta por ferramenta usada, com o turno quando o CLI conta.
// Vai para o stderr da CLI, que a aba do editor mostra no log ao vivo.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { debug } from '../debug';
import { clipAtWord } from '../text';
import type { RunHooks, WorkPacket } from '../types';

/** Teto de linhas por chamada: um modelo em laço não inunda o log. */
export const MAX_PROGRESS_LINES = 200;

export interface Progress {
	/** Conta um turno novo pela id da mensagem (a mesma mensagem pode chegar em mais de um evento) e devolve o número dele. */
	turn(messageId: string | undefined): number;
	say(text: string, turn?: number): void;
	/** Caminho dentro do repositório fica relativo; o resto, como veio. */
	relative(target: string): string;
}

export function createProgress(packet: Pick<WorkPacket, 'cwd' | 'maxTurns'>, hooks: RunHooks | undefined): Progress {
	const seen = new Set<string>();
	let anonymous = 0;
	let lines = 0;
	let last = '';
	// O CLI pode citar o caminho real (no macOS, `/private/var/...` no lugar de `/var/...`).
	const roots = [path.resolve(packet.cwd)];
	try {
		const real = fs.realpathSync(packet.cwd);
		if (!roots.includes(real)) roots.push(real);
	} catch (err) {
		// Sem o caminho real, só os caminhos citados como a pasta veio ficam relativos.
		debug(`resolving ${packet.cwd}`, err);
	}
	return {
		turn(messageId) {
			if (messageId) seen.add(messageId);
			else anonymous++;
			return seen.size + anonymous;
		},
		say(text, turn) {
			if (!hooks?.progress || lines >= MAX_PROGRESS_LINES) return;
			const line = clipAtWord(`${turn ? `turn ${turn}/${packet.maxTurns} · ` : ''}${text}`, 160);
			if (!line || line === last) return;
			last = line;
			lines++;
			if (lines === MAX_PROGRESS_LINES) {
				hooks.progress('… (more steps not shown)');
				return;
			}
			hooks.progress(line);
		},
		relative(target) {
			if (!path.isAbsolute(target)) return target;
			for (const root of roots) {
				const rel = path.relative(root, path.resolve(target));
				const outside = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
				if (rel && !outside) return rel.replace(/\\/g, '/');
			}
			return target;
		},
	};
}
