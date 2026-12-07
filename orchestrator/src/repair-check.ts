// Um reparo existe para consertar, e o teste verde não prova isso: apagar o teste que falha, ou as linhas que ele
// confere, também deixa o teste verde. O orquestrador não desfaz um reparo assim (ele pode estar certo), mas marca
// para uma pessoa olhar antes do merge: o PR automático espera, e o commit, o status e o PR dizem por quê.
import type { FileChange } from './git';
import { isDenied as matchesAny } from './project';
import type { RepairConcern } from './types';

/**
 * Arquivos de teste nas convenções mais comuns. Só pastas e sufixos com separador: a comparação ignora caixa, e
 * um `*Test.*` solto pegaria `latest.ts`.
 */
export const TEST_FILES: readonly string[] = [
	'**/test/**',
	'**/tests/**',
	'**/__tests__/**',
	'**/spec/**',
	'**/specs/**',
	'**/e2e/**',
	'**/fixtures/**',
	'**/__snapshots__/**',
	'**/*.snap',
	'**/*.test.*',
	'**/*.spec.*',
	'**/*_test.*',
	'**/*_spec.*',
	'**/test_*.py',
	'**/*.Tests/**',
];

/** Arquivos de tradução: pastas de idiomas e os formatos de catálogo de mensagens. */
export const TRANSLATION_FILES: readonly string[] = [
	'**/l10n/**',
	'**/i18n/**',
	'**/locales/**',
	'**/locale/**',
	'**/translations/**',
	'**/package.nls.json',
	'**/package.nls.*.json',
	'**/*.po',
	'**/*.pot',
	'**/*.xlf',
	'**/*.xliff',
	'**/*.arb',
	'**/*.resx',
	'**/*.strings',
	'**/res/values*/strings.xml',
];

export interface RepairCheck {
	concerns: RepairConcern[];
	/** Os arquivos de teste ou de tradução que o reparo muda. */
	files: string[];
}

/** O reparo só tira: nenhuma linha entra, alguma sai. Um binário mudado não é só apagar. */
function onlyDeletes(changes: readonly FileChange[]): boolean {
	let deleted = 0;
	for (const c of changes) {
		if (c.status === 'deleted') {
			deleted += c.deleted ?? 1;
			continue;
		}
		if (c.added === undefined || c.deleted === undefined || c.added > 0) return false;
		deleted += c.deleted;
	}
	return deleted > 0;
}

export function checkRepair(changes: readonly FileChange[]): RepairCheck {
	const concerns: RepairConcern[] = [];
	if (onlyDeletes(changes)) concerns.push('deletions_only');
	const tests = changes.filter((c) => matchesAny(c.path, TEST_FILES)).map((c) => c.path);
	const translations = changes.filter((c) => matchesAny(c.path, TRANSLATION_FILES) && !tests.includes(c.path)).map((c) => c.path);
	if (tests.length) concerns.push('test_files');
	if (translations.length) concerns.push('translation_files');
	return { concerns, files: [...tests, ...translations] };
}

/** O motivo em uma frase, em inglês como o resto da CLI: vai para o commit, o status, o PR e os eventos. */
export function concernText(concern: RepairConcern, files: readonly string[]): string {
	const list = (pattern: readonly string[]) => files.filter((f) => matchesAny(f, pattern));
	const named = (items: string[]) => `${items.slice(0, 5).join(', ')}${items.length > 5 ? `, and ${items.length - 5} more` : ''}`;
	switch (concern) {
		case 'deletions_only': return 'it only deletes lines: a test can pass because what it checked is gone';
		case 'test_files': return `it changes test files (${named(list(TEST_FILES))}): the test it had to pass is part of the change`;
		case 'translation_files': return `it changes translation files (${named(list(TRANSLATION_FILES).filter((f) => !matchesAny(f, TEST_FILES)))})`;
	}
}

export function concernLines(check: RepairCheck): string[] {
	return check.concerns.map((c) => concernText(c, check.files));
}
