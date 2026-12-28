// Cota só quando a saída casa com uma mensagem guardada como fixture de uma execução real.
// A lista começa pequena de propósito: cota mal classificada gastaria o outro modelo num bug.
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RunResult } from '../types';

/** `orchestrator/fixtures`, igual a partir de `src/providers` e de `out/src/providers`. */
export const FIXTURES_DIR = (() => {
	let dir = __dirname;
	for (let i = 0; i < 5; i++) {
		const candidate = path.join(dir, 'fixtures');
		if (fs.existsSync(path.join(candidate, 'quota'))) return candidate;
		dir = path.dirname(dir);
	}
	return path.resolve(__dirname, '..', '..', 'fixtures');
})();

export function quotaFixture(name: string): string {
	return fs.readFileSync(path.join(FIXTURES_DIR, 'quota', name), 'utf8');
}

/**
 * Fixtures embutidas pelo esbuild na CLI que vai dentro do `.vsix` (`scripts/build.cjs`), que não leva a
 * pasta `fixtures/`. Na compilação do tsc (desenvolvimento e testes) não existe, e a leitura é do disco.
 */
declare const ORQUESTRA_EMBEDDED_QUOTA: Record<string, string[]> | undefined;

/** Todas as fixtures `fixtures/quota/<provider>/*.txt`. Pasta vazia ou ausente: nada é cota. */
export function loadQuotaFixtures(provider: string): string[] {
	if (typeof ORQUESTRA_EMBEDDED_QUOTA !== 'undefined') return ORQUESTRA_EMBEDDED_QUOTA[provider] ?? [];
	const dir = path.join(FIXTURES_DIR, 'quota', provider);
	if (!fs.existsSync(dir)) return [];
	return fs
		.readdirSync(dir)
		.filter((n) => n.endsWith('.txt'))
		.map((n) => fs.readFileSync(path.join(dir, n), 'utf8').trim())
		.filter(Boolean);
}

function normalize(text: string): string {
	// O Codex escreve "You’ve" com apóstrofo curvo; o Claude, com o reto.
	return text.replace(/[‘’ʼ]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Casa a fixture inteira (sem diferença de espaço e caixa), nunca uma palavra solta como "limit". */
export function matchesQuotaFixtures(text: string, fixtures: readonly string[], where: 'includes' | 'startsWith' = 'includes'): boolean {
	const haystack = normalize(text);
	return fixtures.some((f) => {
		const needle = normalize(f);
		return needle.length > 0 && haystack[where](needle);
	});
}

/**
 * Cota pela saída de um CLI que põe a mensagem de limite no texto da resposta. Numa resposta normal (saída 0, sem
 * erro), só quando ela começa pela mensagem: um plano recusado ou um "nada a mudar" que cita o texto não é cota.
 */
export function isQuotaResult(result: RunResult, fixtures: readonly string[]): boolean {
	if (result.exitCode === 0 && !result.error) return matchesQuotaFixtures(result.output, fixtures, 'startsWith');
	return matchesQuotaFixtures([result.raw, result.output, result.stderr, result.error].filter(Boolean).join('\n'), fixtures);
}
