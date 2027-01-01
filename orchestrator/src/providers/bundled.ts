// Binários que vêm dentro das extensões do VS Code e dos editores derivados dele.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

function versionKey(name: string): number[] {
	const m = /(\d+)\.(\d+)\.(\d+)/.exec(name);
	return m ? m.slice(1).map(Number) : [0, 0, 0];
}

/** O binário da versão mais nova entre as extensões `<prefix><versão>` instaladas. `find` diz onde ele fica na pasta de uma. */
export function newestInExtensions(prefix: string, find: (dir: string) => string | undefined): string | undefined {
	const found: { bin: string; key: number[] }[] = [];
	for (const root of ['.vscode', '.cursor', '.vscode-insiders', '.windsurf']) {
		const extDir = path.join(os.homedir(), root, 'extensions');
		let names: string[] = [];
		try {
			names = fs.readdirSync(extDir);
		} catch {
			continue;
		}
		for (const name of names) {
			if (!name.startsWith(prefix)) continue;
			const bin = find(path.join(extDir, name));
			if (bin) found.push({ bin, key: versionKey(name) });
		}
	}
	found.sort((a, b) => b.key[0] - a.key[0] || b.key[1] - a.key[1] || b.key[2] - a.key[2]);
	return found[0]?.bin;
}
