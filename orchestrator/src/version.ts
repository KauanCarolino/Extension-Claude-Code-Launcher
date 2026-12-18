// Versão da CLI (`orquestra --version`). Segue o semver por conta própria, separada da extensão que a leva: 0.x
// enquanto o formato do job e as opções ainda podem mudar. As mudanças ficam no CHANGELOG da extensão.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { debug, errorCode } from './debug';

/**
 * Embutida pelo esbuild na CLI que vai dentro do `.vsix` (`scripts/build.cjs`), que não leva o `package.json` do
 * orquestrador. Na compilação do tsc (desenvolvimento e testes) não existe, e a versão é lida do disco.
 */
declare const ORQUESTRA_VERSION: string | undefined;

export function cliVersion(): string {
	if (typeof ORQUESTRA_VERSION !== 'undefined') return ORQUESTRA_VERSION;
	// `orchestrator/package.json`, igual a partir de `src/` e de `out/src/`.
	let dir = __dirname;
	for (let i = 0; i < 4; i++) {
		const file = path.join(dir, 'package.json');
		try {
			const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as { name?: unknown; version?: unknown };
			if (pkg.name === 'orquestra' && typeof pkg.version === 'string') return pkg.version;
		} catch (err) {
			if (errorCode(err) !== 'ENOENT') debug(`reading ${file}`, err);
		}
		dir = path.dirname(dir);
	}
	return 'unknown';
}
