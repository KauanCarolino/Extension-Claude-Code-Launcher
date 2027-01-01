// Texto curto para assunto de commit, título de PR, título de passo e linhas de status: o corte cai numa palavra inteira.

/**
 * Junta os espaços e corta em até `max` caracteres na última palavra inteira, terminando em "…".
 * Uma palavra só maior que o teto é cortada no meio, para o resultado nunca passar de `max`.
 */
export function clipAtWord(text: string, max: number): string {
	const full = text.replace(/\s+/g, ' ').trim();
	if (full.length <= max) return full;
	const head = full.slice(0, max - 1);
	const space = head.lastIndexOf(' ');
	return `${(space > max / 2 ? head.slice(0, space) : head).replace(/[\s,;:.-]+$/, '')}…`;
}

/** Primeira linha com texto, sem marcador de lista, cortada na palavra. Vazio quando não há texto. */
export function firstTextLine(text: string, max: number): string {
	const line = text.split(/\r?\n/).find((l) => l.trim()) ?? '';
	return clipAtWord(line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ''), max);
}

/** Primeira linha com texto da saída de um comando, para caber numa mensagem de erro. */
export function firstLine(text: string): string {
	return (text.split(/\r?\n/).find((l) => l.trim()) ?? '').trim().slice(0, 200);
}
