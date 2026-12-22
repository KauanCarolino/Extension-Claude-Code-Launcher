import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CHAT_MODES, ClaudeAgent, CodexAgent, findCodex, type ChatAgent, type ChatChoice, type ChatCommand, type ChatEvent, type ChatModel, type Decision, type ProviderId } from './chat-agents';
import { validateMessage } from './history';
import { htmlLanguage, t, webviewDictionaryScript } from './i18n';
import { findClaude } from './plugins';

const EXTENSIONS: Record<ProviderId, string> = { claude: 'anthropic.claude-code', codex: 'openai.chatgpt' };
const SAVED_KEY = 'claudeCodeLauncher.chat.v1';
const MAX_FILES = 20;

type Saved = { provider?: ProviderId } & Partial<Record<ProviderId, ChatChoice>>;
export type ChatItem =
	| { kind: 'user'; text: string; files: string[] }
	| { kind: 'assistant'; id: string; text: string }
	| { kind: 'tool'; id: string; name: string; summary: string; detail: string; status: 'running' | 'done' | 'failed' | 'stopped'; output: string }
	| { kind: 'ask'; id: string; name: string; detail: string; reason: string; canRemember: boolean; answer?: Decision | 'closed' }
	| { kind: 'error'; text: string };

/**
 * View Chat: uma conversa por vez, com o Claude Code ou o Codex. Ela mora aqui e não na página, que o editor
 * destrói ao esconder a view. Os dois agentes gravam a conversa como sempre, então ela também aparece em Conversas.
 */
export class ChatController implements vscode.WebviewViewProvider, vscode.Disposable {
	/** Na barra secundária, ao lado do Claude Code e do Codex. */
	private static readonly viewId = 'claude-code-launcher.chat';
	/** Reserva na barra de atividades, para o editor que não aceita contêineres na secundária. */
	private static readonly sidebarViewId = 'claude-code-launcher.chatSidebar';
	private view: vscode.WebviewView | undefined;
	private agent: ChatAgent | undefined;
	private starting: Promise<ChatAgent | undefined> | undefined;
	private provider: ProviderId;
	private models: ChatModel[] = [];
	private commands: ChatCommand[] = [];
	private choice: ChatChoice = { mode: 'manual' };
	private items: ChatItem[] = [];
	private files: string[] = [];
	private openFile: string | undefined;
	private busy = false;
	/** O agente não está na máquina: a página mostra como instalar. */
	private missing = false;
	/** Conversa a retomar quando o processo cai no meio dela. */
	private resume: string | undefined;
	private readonly subscriptions: vscode.Disposable[] = [];

	constructor(private readonly context: vscode.ExtensionContext, preferred: () => ProviderId) {
		this.provider = this.saved().provider ?? preferred();
		this.trackEditor(vscode.window.activeTextEditor);
		for (const id of [ChatController.viewId, ChatController.sidebarViewId]) { this.subscriptions.push(vscode.window.registerWebviewViewProvider(id, this)); }
		void this.placeView();
		this.subscriptions.push(vscode.window.onDidChangeActiveTextEditor((editor) => this.trackEditor(editor)),
			// O agente roda na pasta do projeto: outra pasta é outra conversa.
			vscode.workspace.onDidChangeWorkspaceFolders(() => { if (this.agent && this.folder() !== this.agentFolder) { this.reset(); } else { this.postState(); } }),
			vscode.extensions.onDidChange(() => { if (this.missing) { this.reset(); } }));
	}
	private agentFolder: string | undefined;

	dispose(): void {
		this.view = undefined;
		this.stopAgent();
		this.subscriptions.splice(0).forEach((item) => item.dispose());
	}

	/** O editor só cria o comando do contêiner que aceitou. O Cursor e o VS Code antigo recusam o da barra secundária, e a view cairia no Explorer. */
	private async placeView(): Promise<void> {
		const accepted = (await vscode.commands.getCommands(true)).includes('workbench.view.extension.claude-code-launcher-chat');
		await vscode.commands.executeCommand('setContext', 'claudeCodeLauncher.chatInSidebar', !accepted);
	}

	private saved(): Saved { return this.context.globalState.get<Saved>(SAVED_KEY, {}); }
	private save(): void { void this.context.globalState.update(SAVED_KEY, { ...this.saved(), provider: this.provider, [this.provider]: this.choice }); }
	private folder(): string | undefined { return vscode.workspace.workspaceFolders?.find((folder) => folder.uri.scheme === 'file')?.uri.fsPath; }

	/** Uma aba que não é de texto deixa o editor ativo `undefined`: o último arquivo vale enquanto houver um à vista. */
	private trackEditor(editor: vscode.TextEditor | undefined): void {
		if (!editor && vscode.window.visibleTextEditors.length) { return; }
		this.openFile = editor?.document.uri.scheme === 'file' ? editor.document.uri.fsPath : undefined;
		this.postState();
	}

	// ---- Página ----------------------------------------------------------------------

	resolveWebviewView(view: vscode.WebviewView): void {
		this.view = view;
		const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
		view.webview.options = { enableScripts: true, localResourceRoots: [media] };
		view.webview.html = this.html(view.webview, media);
		view.onDidDispose(() => { if (this.view === view) { this.view = undefined; } });
		view.webview.onDidReceiveMessage(async (value: unknown) => {
			const message = validateMessage(value, 'chat');
			if (!message || this.view !== view) { return; }
			try { await this.handle(message.command, message.key, message.id, message.text); } catch (error) { this.fail(error); }
		});
	}

	private post(message: unknown): void { void this.view?.webview.postMessage(message); }

	private postState(): void {
		this.post({ type: 'state', provider: this.provider, models: this.models, commands: this.commands, modes: CHAT_MODES, choice: this.choice,
			files: this.files.map((file) => path.basename(file)), openFile: this.openFile && path.basename(this.openFile),
			busy: this.busy, starting: !!this.starting && !this.agent, missing: this.missing, hasFolder: !!this.folder() });
		if (this.view) {
			const waiting = this.items.filter((item) => item.kind === 'ask' && !item.answer).length;
			this.view.badge = waiting ? { value: waiting, tooltip: t('O chat espera a sua permissão') } : undefined;
		}
	}

	private postItem(index: number): void { this.post({ type: 'item', index, item: this.items[index] }); }
	private push(item: ChatItem): void { this.postItem(this.items.push(item) - 1); }
	private fail(error: unknown): void { this.push({ kind: 'error', text: error instanceof Error ? error.message : String(error) }); }

	async handle(command: string, key?: string, id?: string, text?: string): Promise<void> {
		switch (command) {
			case 'ready': this.post({ type: 'items', items: this.items }); this.postState(); await this.ensureAgent(); return;
			case 'send': await this.send(text ?? ''); return;
			case 'stop': this.agent?.interrupt(); return;
			case 'new': this.reset(); await this.ensureAgent(); return;
			case 'install': await vscode.commands.executeCommand('workbench.extensions.search', '@id:' + EXTENSIONS[this.provider]); return;
			case 'provider':
				if ((key !== 'claude' && key !== 'codex') || key === this.provider || this.busy) { return; }
				this.provider = key;
				this.reset(); this.save();
				await this.ensureAgent();
				return;
			case 'model': {
				const model = this.models.find((item) => item.id === key);
				if (model) { this.choose({ ...this.choice, model: model.id }); }
				return;
			}
			case 'effort': if (key && this.model()?.efforts.includes(key)) { this.choose({ ...this.choice, effort: key }); } return;
			case 'mode': { const mode = CHAT_MODES.find((item) => item === key); if (mode) { this.choose({ ...this.choice, mode }); } return; }
			case 'attach': await this.attach(); return;
			case 'detach': { const index = Number(key); if (this.files[index]) { this.files.splice(index, 1); this.postState(); } return; }
			case 'closeFile': this.openFile = undefined; this.postState(); return;
			case 'answer': {
				const index = this.items.findIndex((item) => item.kind === 'ask' && item.id === id && !item.answer), item = this.items[index];
				if (item?.kind !== 'ask' || !id || (key !== 'allow' && key !== 'always' && key !== 'deny')) { return; }
				this.agent?.answer(id, key);
				item.answer = key;
				this.postItem(index); this.postState();
				return;
			}
		}
	}

	private model(): ChatModel | undefined { return this.models.find((item) => item.id === this.choice.model); }

	/** Uma opção que o modelo escolhido não tem volta ao padrão dele. Vale a partir da próxima mensagem. */
	private fit(choice: ChatChoice): ChatChoice {
		const model = this.models.find((item) => item.id === choice.model);
		const effort = !model || (choice.effort && model.efforts.includes(choice.effort)) ? choice.effort : model.defaultEffort;
		return { model: choice.model, effort, mode: choice.mode === 'auto' && model && !model.auto ? 'manual' : choice.mode };
	}
	private choose(choice: ChatChoice): void { this.choice = this.fit(choice); this.save(); this.postState(); }

	private async attach(): Promise<void> {
		const folder = this.folder();
		const picked = await vscode.window.showOpenDialog({ canSelectMany: true, canSelectFiles: true, canSelectFolders: false,
			defaultUri: folder ? vscode.Uri.file(folder) : undefined, openLabel: t('Anexar'), title: t('Arquivos para a mensagem') });
		if (!picked?.length) { return; }
		const next = [...new Set([...this.files, ...picked.filter((uri) => uri.scheme === 'file').map((uri) => uri.fsPath)])];
		if (next.length > MAX_FILES) { void vscode.window.showWarningMessage(t('No máximo {0} arquivos por mensagem.', MAX_FILES)); }
		this.files = next.slice(0, MAX_FILES);
		this.postState();
	}

	// ---- Agente ----------------------------------------------------------------------

	private stopAgent(): void {
		this.agent?.dispose();
		this.agent = undefined; this.starting = undefined; this.busy = false; this.agentFolder = undefined;
	}

	private reset(): void {
		this.stopAgent();
		this.items = []; this.models = []; this.commands = []; this.choice = { mode: 'manual' }; this.resume = undefined; this.missing = false;
		this.post({ type: 'items', items: [] });
		this.postState();
	}

	private ensureAgent(): Promise<ChatAgent | undefined> {
		if (!this.starting) {
			const starting: Promise<ChatAgent | undefined> = this.launch(() => this.starting === starting);
			this.starting = starting;
			this.postState();
		}
		return this.starting;
	}

	/** `current` fica falso quando a pessoa começa outra conversa ou troca de agente durante a partida. */
	private async launch(current: () => boolean): Promise<ChatAgent | undefined> {
		await Promise.resolve();
		const provider = this.provider, cwd = this.folder();
		if (!cwd) { this.starting = undefined; this.postState(); return undefined; }
		const extensionPath = vscode.extensions.getExtension(EXTENSIONS[provider])?.extensionPath;
		const bin = await (provider === 'claude' ? findClaude(extensionPath) : findCodex(extensionPath));
		if (!current()) { return undefined; }
		if (!bin) { this.missing = true; this.starting = undefined; this.postState(); return undefined; }
		let agent: ChatAgent | undefined;
		try {
			const options = { bin, cwd, resume: this.resume, emit: (event: ChatEvent) => { if (this.agent === agent) { this.receive(event); } } };
			agent = provider === 'claude' ? new ClaudeAgent(options) : new CodexAgent(options);
			const started = await agent.start();
			if (!current()) { agent.dispose(); return undefined; }
			this.models = started.models; this.commands = started.commands;
			const saved = this.saved()[provider];
			this.choice = this.fit({ model: this.models.some((model) => model.id === saved?.model) ? saved?.model : started.choice.model,
				effort: saved?.effort ?? started.choice.effort, mode: saved?.mode ?? started.choice.mode });
			this.agent = agent; this.agentFolder = cwd; this.missing = false;
			this.postState();
			return agent;
		} catch (error) {
			agent?.dispose();
			if (current()) { this.starting = undefined; this.fail(error); this.postState(); }
			return undefined;
		}
	}

	private async send(text: string): Promise<void> {
		const files = this.files;
		if (this.busy || (!text.trim() && !files.length)) { return; }
		this.busy = true; this.files = [];
		this.push({ kind: 'user', text, files: files.map((file) => path.basename(file)) });
		this.postState();
		const starting = this.ensureAgent(), agent = await starting;
		// Outra conversa começou enquanto esta esperava: a mensagem era da anterior.
		if (agent ? this.agent !== agent : this.starting && this.starting !== starting) { return; }
		try { await agent?.send({ text, files, openFile: this.openFile }, this.choice); } catch (error) {
			if (this.agent !== agent) { return; }
			this.fail(error); this.busy = false;
		}
		if (!agent) { this.busy = false; }
		this.postState();
	}

	private receive(event: ChatEvent): void {
		switch (event.type) {
			case 'delta': case 'message': {
				const index = this.items.findIndex((item) => item.kind === 'assistant' && item.id === event.id), item = this.items[index];
				if (item?.kind !== 'assistant') { this.push({ kind: 'assistant', id: event.id, text: event.text }); return; }
				item.text += event.type === 'delta' ? event.text : '\n\n' + event.text;
				if (event.type === 'delta') { this.post({ type: 'delta', index, text: event.text }); } else { this.postItem(index); }
				return;
			}
			case 'tool': {
				const { type: _type, ...tool } = event;
				this.push({ kind: 'tool', ...tool, status: 'running', output: '' });
				return;
			}
			case 'toolDone': {
				const index = this.items.findIndex((item) => item.kind === 'tool' && item.id === event.id), item = this.items[index];
				if (item?.kind === 'tool') { item.status = event.failed ? 'failed' : 'done'; item.output = event.output; this.postItem(index); }
				return;
			}
			case 'ask': { const { type: _type, ...ask } = event; this.push({ kind: 'ask', ...ask }); this.postState(); return; }
			case 'askClosed': this.close((item) => item.kind === 'ask' && item.id === event.id); this.postState(); return;
			case 'mode': this.choice = { ...this.choice, mode: event.mode }; this.postState(); return;
			case 'done': case 'exit':
				this.close(() => true);
				if (event.error) { this.push({ kind: 'error', text: event.error }); }
				// O processo caiu: a próxima mensagem abre outro e retoma a mesma conversa.
				if (event.type === 'exit') { this.resume = this.agent?.sessionId; this.stopAgent(); }
				this.busy = false;
				this.postState();
				return;
		}
	}

	/** O turno acabou (ou o pedido caducou): nada fica girando nem esperando uma resposta que ninguém vai ler. */
	private close(matches: (item: ChatItem) => boolean): void {
		this.items.forEach((item, index) => {
			if (!matches(item)) { return; }
			if (item.kind === 'ask' && !item.answer) { item.answer = 'closed'; this.postItem(index); }
			if (item.kind === 'tool' && item.status === 'running') { item.status = 'stopped'; this.postItem(index); }
		});
	}

	private html(webview: vscode.Webview, media: vscode.Uri): string {
		const nonce = randomBytes(24).toString('base64url');
		const uri = (...name: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(media, ...name));
		return `<!DOCTYPE html>
<html lang="${htmlLanguage()}">
<head>
	<meta charset="UTF-8" />
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<link rel="stylesheet" href="${uri('codicons', 'codicon.css')}" />
	<link rel="stylesheet" href="${uri('base.css')}" />
	<link rel="stylesheet" href="${uri('chat.css')}" />
	<title>Chat</title>
</head>
<body>
	<div id="root"></div>
	${webviewDictionaryScript()}
	<script nonce="${nonce}" src="${uri('l10n.js')}"></script>
	<script nonce="${nonce}" src="${uri('chat.js')}"></script>
</body>
</html>`;
	}
}
