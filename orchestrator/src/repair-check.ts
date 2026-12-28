// Um reparo existe para consertar, e o teste verde não prova isso: apagar o teste que falha, ou as linhas que ele
// confere, também deixa o teste verde. O orquestrador não desfaz um reparo assim (ele pode estar certo), mas marca
// para uma pessoa olhar antes do merge: o PR automático espera, e o commit, o status e o PR dizem por quê.
import { isDeepStrictEqual } from 'node:util';
import { changedPathsBetween, git, type FileChange } from './git';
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
	'**/test.*',
	'**/tests.*',
	'**/*.Tests/**',
];

const VALIDATION_FILES = [
	...TEST_FILES,
	'**/scripts/test', '**/scripts/test-*', '**/scripts/test_*', '**/scripts/test.*',
	'**/jest.config.*', '**/vitest.config.*', '**/playwright.config.*', '**/cypress.config.*',
	'**/.mocharc*', '**/pytest.ini', '**/tox.ini', '**/conftest.py', '**/.orquestra/project.json',
];

const PACKAGE_VALIDATION_KEYS = ['scripts', 'jest', 'ava', 'mocha', 'nyc', 'tap'];

async function packageManifest(cwd: string, ref: string, file: string): Promise<Record<string, unknown> | null> {
	const content = await git(cwd, ['show', `${ref}:${file}`], true);
	if (content.code !== 0) return {};
	try {
		const manifest = JSON.parse(content.stdout) as Record<string, unknown> | null;
		return manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? manifest : null;
	} catch {
		return null;
	}
}

/**
 * Scripts do package.json que o comando chama, pulando opções como `-s` antes do nome.
 * shortcut: só o package.json da raiz, e opção com valor separado (`npm --prefix app test`) ou `cd app && npm test` não
 * chega ao script; ler a pasta do comando quando um projeto com o pacote numa subpasta precisar.
 */
function scriptNames(command: string): string[] {
	return [...command.matchAll(/(?:^|[\s;&|])(?:npm|pnpm|yarn|bun)\s+(?:-\S+\s+)*(?:run(?:-script)?\s+(?:-\S+\s+)*)?([\w:][\w:-]*)/g)].map((match) => match[1]);
}

function commandPaths(command: string | string[]): string[] {
	const args = typeof command === 'string' ? (command.match(/"[^"]*"|'[^']*'|[^\s;&|]+/g) ?? []) : command;
	return args.map((arg) => arg.replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/^\.\//, ''));
}

/** Validação alterada no diff final, inclusive quando a edição veio de um passo normal. */
export async function validationChanges(cwd: string, base: string, tip: string, command: string | string[]): Promise<string[]> {
	const paths = await changedPathsBetween(cwd, base, tip);
	if (!paths.length) return [];
	const scripts = new Set(commandPaths(command));
	const names = scriptNames(typeof command === 'string' ? command : command.join(' '));
	if (names.length) {
		const manifests = await Promise.all([packageManifest(cwd, base, 'package.json'), packageManifest(cwd, tip, 'package.json')]);
		for (const manifest of manifests) {
			const entries = manifest?.scripts as Record<string, unknown> | undefined;
			const pending = new Set(names);
			for (const name of pending) {
				const script = entries?.[name];
				if (typeof script !== 'string') continue;
				for (const file of commandPaths(script)) scripts.add(file);
				for (const dependency of scriptNames(script)) pending.add(dependency);
			}
		}
	}
	const checks = await Promise.all(paths.map(async (file) => {
		if (matchesAny(file, VALIDATION_FILES) || scripts.has(file)) return true;
		if (!matchesAny(file, ['**/package.json'])) return false;
		const [before, after] = await Promise.all([packageManifest(cwd, base, file), packageManifest(cwd, tip, file)]);
		return !before || !after || PACKAGE_VALIDATION_KEYS.some((key) => !isDeepStrictEqual(before[key], after[key]));
	}));
	return paths.filter((_, index) => checks[index]);
}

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
