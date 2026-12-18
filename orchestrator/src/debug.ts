// Falhas que não param a tarefa não ficam caladas. As esperadas num caminho de limpeza (o arquivo já saiu, o
// processo já tinha morrido) só aparecem com ORQUESTRA_DEBUG=1, com o lugar e o motivo. As que podem prender uma
// tarefa (um lock que não saiu do disco) vão sempre para o stderr, com o caminho para apagar à mão.
// O prefixo não é "orquestra: ": a aba do editor lê essa linha como o erro que encerrou a CLI.

export function debugEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	const value = env.ORQUESTRA_DEBUG?.trim().toLowerCase();
	return !!value && !['0', 'false', 'no', 'off'].includes(value);
}

/** Código do erro do sistema (`ENOENT`, `EPERM`, `ESRCH`…), quando há um. */
export function errorCode(err: unknown): string | undefined {
	const code = (err as NodeJS.ErrnoException | null | undefined)?.code;
	return typeof code === 'string' ? code : undefined;
}

export function describeError(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Uma falha que não muda nada para a tarefa: só aparece com ORQUESTRA_DEBUG. */
export function debug(where: string, err: unknown): void {
	if (debugEnabled()) process.stderr.write(`orquestra debug: ${where}: ${describeError(err)}\n`);
}

/** Uma falha que pode deixar uma tarefa presa: sempre no stderr, com o que fazer. */
export function warn(text: string): void {
	process.stderr.write(`orquestra warning: ${text}\n`);
}

/** Apaga um arquivo de limpeza. Já ausente é o esperado; outra falha volta para quem chamou decidir. */
export function unlinkQuietly(unlink: () => void, where: string): Error | undefined {
	try {
		unlink();
		return undefined;
	} catch (err) {
		debug(where, err);
		return errorCode(err) === 'ENOENT' ? undefined : (err as Error);
	}
}
