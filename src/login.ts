import * as vscode from 'vscode';
import { findCodex, signedOut, type CloudProviderId } from './chat-agents';
import { t } from './i18n';
import { findClaude } from './plugins';

const PROVIDERS = {
	claude: { extension: 'anthropic.claude-code', name: 'Claude Code', args: ['auth', 'login'], find: findClaude },
	codex: { extension: 'openai.chatgpt', name: 'Codex', args: ['login'], find: findCodex },
};
const IDS: readonly CloudProviderId[] = ['claude', 'codex'];
const binary = (id: CloudProviderId): Promise<string | undefined> => PROVIDERS[id].find(vscode.extensions.getExtension(PROVIDERS[id].extension)?.extensionPath);

/** Quem está instalado e sem login, para as views oferecerem o botão. O login é o da própria CLI, num terminal. */
export class LoginController implements vscode.Disposable {
	signedOut: CloudProviderId[] = [];
	/** Quem não está neste computador: a troca automática do chat não pode passar a tarefa a ele. */
	notInstalled: CloudProviderId[] = [];
	private generation = 0;
	private readonly terminals = new Map<CloudProviderId, vscode.Terminal>();
	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChange = this.changed.event;
	private readonly subscriptions: vscode.Disposable[] = [
		this.changed,
		vscode.window.onDidCloseTerminal((closed) => {
			for (const [id, terminal] of this.terminals) { if (terminal === closed) { this.terminals.delete(id); void this.refresh(); } }
		}),
		// O login também pode ser feito no navegador ou na extensão oficial.
		vscode.window.onDidChangeWindowState((window) => { if (window.focused && this.signedOut.length) { void this.refresh(); } }),
		vscode.extensions.onDidChange(() => void this.refresh()),
	];

	async refresh(): Promise<void> {
		const generation = ++this.generation;
		const bins = await Promise.all(IDS.map(binary));
		if (generation !== this.generation) { return; }
		// Já vale antes da resposta sobre o login, que chama as CLIs e demora mais.
		this.notInstalled = IDS.filter((_id, index) => !bins[index]);
		const out = await Promise.all(IDS.map(async (id, index) => { const bin = bins[index]; return !!bin && await signedOut(id, bin); }));
		if (generation !== this.generation) { return; }
		const next = IDS.filter((_id, index) => out[index]);
		if (next.join() === this.signedOut.join()) { return; }
		this.signedOut = next;
		this.changed.fire();
	}

	async signIn(id: CloudProviderId): Promise<void> {
		const { name, args, extension } = PROVIDERS[id];
		const bin = await binary(id);
		if (!bin) { await vscode.commands.executeCommand('workbench.extensions.search', '@id:' + extension); return; }
		let terminal = this.terminals.get(id);
		if (!terminal) {
			terminal = vscode.window.createTerminal({ name: t('Login do {0}', name), shellPath: bin, shellArgs: args });
			this.terminals.set(id, terminal);
		}
		terminal.show();
	}

	dispose(): void { this.subscriptions.splice(0).forEach((item) => item.dispose()); }
}
