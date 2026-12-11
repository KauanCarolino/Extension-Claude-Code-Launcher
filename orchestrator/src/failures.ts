// Nomes dos testes que falharam, lidos da saída do comando de teste: vão para o assunto e o corpo do commit de
// reparo, para o histórico dizer o que cada reparo consertou. Só formatos conhecidos; sem nenhum, a lista fica
// vazia e o reparo cita o comando.

/** Nomes guardados por rodada de teste. */
export const MAX_FAILURES = 20;
const MAX_NAME = 200;

// Cores e movimentos de cursor que alguns runners escrevem mesmo fora de um terminal.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;

/** Uma linha que diz o nome de um teste que falhou, por runner. */
const NAMED: readonly RegExp[] = [
	// node:test no formato spec: `✖ soma dois números (1.2ms)`. O `×` do vitest repetiria as linhas FAIL abaixo.
	/^\s*✖\s+(.+?)(?:\s+\(\d+(?:\.\d+)?m?s\))?\s*$/,
	// jest: `● Calculadora › soma dois números`. O `● Console` é a saída de um console.log, não um teste.
	/^\s*●\s+(?!Console\s*$)(.+?)\s*$/,
	// vitest e jest: ` FAIL  src/soma.test.ts > Calculadora > soma` (só com o teste; a linha do arquivo sozinha não serve).
	/^\s*FAIL\s+(\S.* > .+?)\s*$/,
	// pytest: `FAILED tests/test_soma.py::test_soma - AssertionError`.
	/^FAILED\s+(\S+)(?:\s+-\s.*)?$/,
	// go test: `--- FAIL: TestSoma (0.00s)`, também nos subtestes.
	/^\s*--- FAIL: (\S+)/,
	// cargo test: `test tests::soma ... FAILED`.
	/^test (\S+) \.\.\. FAILED$/,
];

/** `not ok 3 - soma` do TAP (o node:test fora de um terminal). `# TODO` e `# SKIP` não são falha. */
const TAP = /^\s*not ok \d+ - (.+?)\s*$/;
const TAP_DIRECTIVE = /\s#\s*(?:TODO|SKIP)\b/i;

/**
 * Bloco YAML de um `not ok` do TAP. Um bloco pai que falhou só porque um filho falhou (`subtestsFailed`) repete o
 * nome do grupo, não de um teste: fica de fora.
 */
function failedOnlyByChildren(lines: readonly string[], from: number): boolean {
	if (lines[from]?.trim() !== '---') return false;
	for (let i = from + 1; i < lines.length && i < from + 200; i++) {
		const line = lines[i].trim();
		if (line === '...') return false;
		if (/^failureType:\s*'?subtestsFailed'?$/.test(line)) return true;
	}
	return false;
}

/** Os testes que falharam, na ordem em que a saída os cita, sem repetição. */
export function failingTests(output: string): string[] {
	const lines = output.replace(ANSI, '').split(/\r?\n/);
	// O spec do node:test termina com "✖ failing tests:" e só os testes que falharam por conta própria: vale esse resumo.
	const summary = lines.findIndex((l) => /^\s*✖ failing tests:\s*$/.test(l));
	const scan = summary >= 0 ? lines.slice(summary + 1) : lines;
	const names: string[] = [];
	const add = (name: string) => {
		const clean = name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
		if (clean && !names.includes(clean)) names.push(clean);
	};
	for (let i = 0; i < scan.length && names.length < MAX_FAILURES; i++) {
		const line = scan[i];
		const tap = TAP.exec(line);
		if (tap) {
			if (!TAP_DIRECTIVE.test(line) && !failedOnlyByChildren(scan, i + 1)) add(tap[1]);
			continue;
		}
		for (const pattern of NAMED) {
			const match = pattern.exec(line);
			if (match) {
				add(match[1]);
				break;
			}
		}
	}
	return names;
}
