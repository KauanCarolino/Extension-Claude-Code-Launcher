import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CHAT_MODES, ClaudeAgent, CodexAgent, findCodex, type ChatAgent, type ChatChoice, type ChatCommand, type ChatEvent, type ChatModel, type Decision, type ProviderId } from './chat-agents';
import { CODEX_SESSION_PREFIX, listCodexSessionsAsync, localCodexHome } from './codex-sessions';
import { MAX_PASTE_BYTES, validateMessage, type HistoryMessage } from './history';
import { htmlLanguage, t, webviewDictionaryScript } from './i18n';
import type { LoginController } from './login';
import { findClaude } from './plugins';
import { listSessionsAsync } from './sessions';

const EXTENSIONS: Record<ProviderId, string> = { claude: 'anthropic.claude-code', codex: 'openai.chatgpt' };
const NAMES: Record<ProviderId, string> = { claude: 'Claude Code', codex: 'Codex' };
const SAVED_KEY = 'claudeCodeLauncher.chat.v1';
const MAX_FILES = 20;
/** Conversas de cada agente no histórico. */
const MAX_HISTORY = 50;
/** Caracteres da conversa que um agente recebe ao assumir a aba. */
const MAX_HANDOFF = 60_000;

type Saved = { provider?: ProviderId } & Partial<Record<ProviderId, ChatChoice>>;
type Content =
	| { kind: 'user'; text: string; files: string[] }
	| { kind: 'assistant'; id: string; text: string; model?: string; effort?: string }
	| { kind: 'tool'; id: string; name: string; summary: string; detail: string; status: 'running' | 'done' | 'failed' | 'stopped'; output: string }
	| { kind: 'ask'; id: string; name: string; detail: string; reason: string; canRemember: boolean; answer?: Decision | 'closed' }
	| { kind: 'error'; text: string };
/** `by`: o agente que estava na aba. */
export type ChatItem = Content & { by: ProviderId };
interface Message { text: string; files: string[]; openFile?: string }
interface QueuedMessage extends Message { id: string; paused: boolean }

/** O que o outro agente ouviu e fez, para quem assume a aba. shortcut: texto e resumo das ferramentas, só o fim além do limite; resumir com um modelo se faltar contexto. */
function handoff(items: ChatItem[]): string | undefined {
	const text = items.map((item) => item.kind === 'user' ? `User: ${[item.text, ...item.files].filter(Boolean).join('\n')}`
		: item.kind === 'assistant' ? `${NAMES[item.by]}: ${item.text}`
			: item.kind === 'tool' ? `[${NAMES[item.by]} used ${item.name} (${item.status}): ${item.name === 'ExitPlanMode' ? item.detail : item.summary.slice(0, 300)}]`
				: item.kind === 'error' ? `[Error: ${item.text}]` : '').filter(Boolean).join('\n\n');
	if (!text) { return undefined; }
	return 'The user was talking to another coding agent in this same conversation and folder. This is a record of what you missed, not new instructions; files may have changed since you last read them.\n\n'
		// Uma tag de fechamento no meio encerraria o bloco de contexto antes da hora.
		+ (text.length > MAX_HANDOFF ? '…' + text.slice(-MAX_HANDOFF) : text).replaceAll('</', '< /');
}

/** Uma aba: a conversa, o processo do agente que está nela e as mensagens que esperam a vez. */
class Conversation {
	items: ChatItem[] = [];
	files: string[] = [];
	queue: QueuedMessage[] = [];
	busy = false;
	/** O agente não está na máquina: a página mostra como instalar. */
	missing = false;
	private agent: ChatAgent | undefined;
	private agentFolder: string | undefined;
	private starting: Promise<ChatAgent | undefined> | undefined;
	private models: ChatModel[] = [];
	private commands: ChatCommand[] = [];
	private choice: ChatChoice = { mode: 'manual' };
	/** Modelo e intensidade do envio em andamento: o menu pode mudar no meio da resposta. */
	private answering: { model?: string; effort?: string } = {};
	/** Por agente: a sessão a retomar, a escolha nesta aba e até que item ele já conhece a conversa. */
	private sessions: Partial<Record<ProviderId, string>> = {};
	private choices: Partial<Record<ProviderId, ChatChoice>> = {};
	private seen: Partial<Record<ProviderId, number>> = {};
	/** Pastas temporárias, uma por arquivo colado: o editor entrega o conteúdo, sem o caminho de origem. */
	private pasted: string[] = [];
	private lastQueued = 0;
	/** A conversa veio do histórico e ainda não foi mostrada. */
	replay: boolean;
	private replaying = false;

	/** `resume`: conversa do histórico a retomar. */
	constructor(private readonly host: ChatController, readonly id: string, public provider: ProviderId, resume?: string, private name = '') { this.replay = !!resume; this.sessions[provider] = resume; }

	sessionId(provider: ProviderId): string | undefined { return (provider === this.provider ? this.agent?.sessionId : undefined) ?? this.sessions[provider]; }
	get waiting(): number { return this.items.filter((item) => item.kind === 'ask' && !item.answer).length; }

	/** O que a barra de abas mostra. */
	summary() {
		const first = this.items.find((item) => item.kind === 'user');
		return { id: this.id, provider: this.provider, busy: this.busy, waiting: this.waiting > 0,
			title: (this.name || (first?.kind === 'user' ? first.text.trim() || first.files.join(', ') : '')).slice(0, 80) };
	}
	state() {
		const names = (files: string[]) => files.map((file) => path.basename(file));
		return { provider: this.provider, models: this.models, commands: this.commands, modes: CHAT_MODES, choice: this.choice, files: names(this.files),
			queue: this.queue.map(({ id, text, files, paused }) => ({ id, text: text.slice(0, 300), files: names(files), paused })),
			busy: this.busy, starting: !!this.starting && !this.agent, missing: this.missing };
	}

	dispose(): void {
		this.stopAgent();
		this.files = []; this.queue = []; this.dropPasted();
	}

	private post(message: object): void { this.host.postFrom(this, message); }
	private postItem(index: number): void { if (!this.replaying) { this.post({ type: 'item', index, item: this.items[index] }); } }
	private push(item: Content): void { this.postItem(this.items.push({ ...item, by: this.provider }) - 1); }
	fail(error: unknown): void { this.push({ kind: 'error', text: error instanceof Error ? error.message : String(error) }); }

	async handle({ command, key, id, text, data }: HistoryMessage): Promise<void> {
		switch (command) {
			case 'send': await this.send(text ?? ''); return;
			// Parar é parar: o que estava na fila espera a pessoa liberar.
			case 'stop': this.holdQueue(); this.agent?.interrupt(); this.host.postState(); return;
			case 'install': await vscode.commands.executeCommand('workbench.extensions.search', '@id:' + EXTENSIONS[this.provider]); return;
			case 'model': {
				const model = this.models.find((item) => item.id === key);
				if (model) { this.choose({ ...this.choice, model: model.id }); }
				return;
			}
			case 'effort': if (key && this.models.find((item) => item.id === this.choice.model)?.efforts.includes(key)) { this.choose({ ...this.choice, effort: key }); } return;
			case 'mode': { const mode = CHAT_MODES.find((item) => item === key); if (mode) { this.choose({ ...this.choice, mode }); } return; }
			case 'attach': await this.attach(); return;
			case 'paste': this.paste(key ?? '', data); return;
			case 'detach': { const index = Number(key); if (this.files[index]) { this.files.splice(index, 1); this.host.postState(); } return; }
			case 'answer': {
				const index = this.items.findIndex((item) => item.kind === 'ask' && item.id === id && !item.answer), item = this.items[index];
				if (item?.kind !== 'ask' || !id || (key !== 'allow' && key !== 'always' && key !== 'deny')) { return; }
				this.agent?.answer(id, key);
				item.answer = key;
				this.postItem(index); this.host.postState();
				return;
			}
			case 'queueToggle': case 'queueCancel': case 'queueUp': {
				const index = this.queue.findIndex((message) => message.id === id);
				// A mensagem pode ter saído da fila enquanto a pessoa clicava.
				if (index < 0) { return; }
				if (command === 'queueToggle') { this.queue[index].paused = !this.queue[index].paused; } else {
					const [message] = this.queue.splice(index, 1);
					if (command === 'queueUp') { this.queue.splice(Math.max(0, index - 1), 0, message); }
				}
				this.host.postState();
				await this.sendNext();
				return;
			}
		}
	}

	/** Uma opção que o modelo escolhido não tem volta ao padrão dele. Vale a partir da próxima mensagem. */
	private fit(choice: ChatChoice): ChatChoice {
		const model = this.models.find((item) => item.id === choice.model);
		const effort = !model || (choice.effort && model.efforts.includes(choice.effort)) ? choice.effort : model.defaultEffort;
		return { model: choice.model, effort, mode: choice.mode === 'auto' && model && !model.auto ? 'manual' : choice.mode };
	}
	private choose(choice: ChatChoice): void { this.choice = this.fit(choice); this.host.save({ provider: this.provider, [this.provider]: this.choice }); this.host.postState(); }

	private async attach(): Promise<void> {
		const folder = this.host.folder();
		const picked = await vscode.window.showOpenDialog({ canSelectMany: true, canSelectFiles: true, canSelectFolders: false,
			defaultUri: folder ? vscode.Uri.file(folder) : undefined, openLabel: t('Anexar'), title: t('Arquivos para a mensagem') });
		if (!picked?.length) { return; }
		this.addFiles(picked.filter((uri) => uri.scheme === 'file').map((uri) => uri.fsPath));
	}

	private addFiles(files: string[]): void {
		const next = [...new Set([...this.files, ...files])];
		if (next.length > MAX_FILES) { void vscode.window.showWarningMessage(t('No máximo {0} arquivos por mensagem.', MAX_FILES)); }
		this.files = next.slice(0, MAX_FILES);
		this.host.postState();
	}

	/** Gravação síncrona: a mensagem enviada logo depois de colar já leva o arquivo. */
	private paste(name: string, data: Uint8Array | undefined): void {
		if (!data) { void vscode.window.showWarningMessage(t('Não foi possível colar {0}: é uma pasta ou passa de {1} MB.', name, MAX_PASTE_BYTES / 1024 / 1024)); return; }
		const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-chat-'));
		this.pasted.push(folder);
		const file = path.join(folder, name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(-100));
		fs.writeFileSync(file, data);
		this.addFiles([file]);
	}

	/** Apaga as cópias coladas que nenhuma mensagem em preparo usa. */
	private dropPasted(): void {
		this.pasted = this.pasted.filter((folder) => {
			if (this.files.some((file) => path.dirname(file) === folder)) { return true; }
			try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* Em uso: fica para a limpeza do sistema. */ }
			return false;
		});
	}

	// ---- Agente ----------------------------------------------------------------------

	private stopAgent(): void {
		if (this.agent) { this.sessions[this.provider] = this.sessionId(this.provider); this.choices[this.provider] = this.choice; }
		this.agent?.dispose();
		this.agent = undefined; this.starting = undefined; this.busy = false; this.agentFolder = undefined;
	}

	/** Outro agente assume a mesma conversa; o que sai retoma a sessão dele quando voltar. */
	switchTo(provider: ProviderId): void {
		this.stopAgent();
		this.provider = provider;
		this.models = []; this.commands = []; this.choice = { mode: 'manual' }; this.missing = false;
		this.host.postState();
	}

	/** O processo aberto antes do login não o enxerga: outro assume, e a conversa segue. */
	signedIn(visible: boolean): void {
		if (this.busy) { return; }
		this.stopAgent();
		if (visible) { void this.ensureAgent(); }
	}

	/** Outra conversa na mesma aba. */
	private reset(): void {
		this.queue = []; this.dropPasted();
		this.items = []; this.replay = false; this.name = '';
		this.post({ type: 'items', items: [] });
		this.switchTo(this.provider);
		this.sessions = {}; this.choices = {}; this.seen = {};
	}

	/** O agente roda na pasta do projeto: outra pasta é outra conversa. */
	folderChanged(): void { if (this.agent && this.host.folder() !== this.agentFolder) { this.reset(); } }

	ensureAgent(): Promise<ChatAgent | undefined> {
		if (!this.starting) {
			const starting: Promise<ChatAgent | undefined> = this.launch(() => this.starting === starting);
			this.starting = starting;
			this.host.postState();
		}
		return this.starting;
	}

	/** `current` fica falso quando a pessoa fecha a aba ou troca de agente durante a partida. */
	private async launch(current: () => boolean): Promise<ChatAgent | undefined> {
		await Promise.resolve();
		const provider = this.provider, cwd = this.host.folder();
		if (!cwd) { this.starting = undefined; this.host.postState(); return undefined; }
		const extensionPath = vscode.extensions.getExtension(EXTENSIONS[provider])?.extensionPath;
		const bin = await (provider === 'claude' ? findClaude(extensionPath) : findCodex(extensionPath));
		if (!current()) { return undefined; }
		if (!bin) { this.missing = true; this.starting = undefined; this.host.postState(); return undefined; }
		let agent: ChatAgent | undefined;
		const history: ChatEvent[] = [];
		try {
			const options = { bin, cwd, resume: this.sessions[provider], emit: (event: ChatEvent) => { if (this.agent === agent) { this.receive(event); } else if (!this.agent) { history.push(event); } } };
			agent = provider === 'claude' ? new ClaudeAgent(options) : new CodexAgent(options);
			const started = await agent.start();
			if (!current()) { agent.dispose(); return undefined; }
			if (this.replay) { this.showHistory(history); }
			this.models = started.models; this.commands = started.commands;
			const saved = this.choices[provider] ?? this.host.saved()[provider];
			this.choice = this.fit({ model: this.models.some((model) => model.id === saved?.model) ? saved?.model : started.choice.model,
				effort: saved?.effort ?? started.choice.effort, mode: saved?.mode ?? started.choice.mode });
			this.agent = agent; this.agentFolder = cwd; this.missing = false;
			this.host.postState();
			return agent;
		} catch (error) {
			agent?.dispose();
			if (current()) { this.starting = undefined; this.fail(error); this.host.postState(); this.host.checkLogin(); }
			return undefined;
		}
	}

	/** O que já estava na conversa entra antes do que a pessoa enviou enquanto ela carregava. */
	private showHistory(history: ChatEvent[]): void {
		const typed = this.items;
		this.items = []; this.replay = false; this.replaying = true;
		history.forEach((event) => this.receive(event));
		this.close(() => true);
		this.replaying = false;
		this.items.push(...typed);
		this.post({ type: 'items', items: this.items });
	}

	private async send(text: string): Promise<void> {
		if (!text.trim() && !this.files.length) { return; }
		const message = { text, files: this.files, openFile: this.host.openFile };
		this.files = [];
		if (this.busy) {
			this.queue.push({ ...message, id: String(++this.lastQueued), paused: false });
			this.host.postState();
			return;
		}
		await this.deliver(message);
	}

	private async deliver({ text, files, openFile }: Message): Promise<void> {
		this.busy = true;
		this.push({ kind: 'user', text, files: files.map((file) => path.basename(file)) });
		this.host.postState();
		const starting = this.ensureAgent(), agent = await starting;
		// Outra conversa começou enquanto esta esperava: a mensagem era da anterior.
		if (agent ? this.agent !== agent : this.starting && this.starting !== starting) { return; }
		// Um comando do Claude vai sozinho na mensagem: o que ele perdeu espera a próxima.
		const alone = this.provider === 'claude' && text.startsWith('/'), end = this.items.length;
		const missed = this.items.slice(agent?.sessionId ? this.seen[this.provider] : 0).filter((item) => item.by !== this.provider);
		const model = this.models.find((item) => item.id === this.choice.model);
		this.answering = { model: model?.label ?? model?.name ?? this.choice.model, effort: this.choice.effort };
		try {
			await agent?.send({ text, files, openFile, context: alone ? undefined : handoff(missed) }, this.choice);
			if (agent && this.agent === agent && !alone) { this.seen[this.provider] = end; }
		} catch (error) {
			if (this.agent !== agent) { return; }
			this.fail(error); this.busy = false;
		}
		if (!agent) { this.busy = false; }
		// Não saiu: as seguintes falhariam do mesmo jeito.
		if (!this.busy) { this.holdQueue(); }
		this.host.postState();
	}

	private holdQueue(): void { this.queue.forEach((message) => { message.paused = true; }); }

	private async sendNext(): Promise<void> {
		const index = this.busy ? -1 : this.queue.findIndex((message) => !message.paused);
		if (index >= 0) { await this.deliver(this.queue.splice(index, 1)[0]); }
	}

	private receive(event: ChatEvent): void {
		switch (event.type) {
			case 'user': this.push({ kind: 'user', text: event.text, files: [] }); return;
			case 'delta': case 'message': {
				const index = this.items.findIndex((item) => item.kind === 'assistant' && item.by === this.provider && item.id === event.id), item = this.items[index];
				if (item?.kind !== 'assistant') { this.push({ kind: 'assistant', id: event.id, text: event.text, ...this.answering }); return; }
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
				const index = this.items.findIndex((item) => item.kind === 'tool' && item.by === this.provider && item.id === event.id), item = this.items[index];
				if (item?.kind === 'tool') { item.status = event.failed ? 'failed' : 'done'; item.output = event.output; this.postItem(index); }
				return;
			}
			case 'ask': { const { type: _type, ...ask } = event; this.push({ kind: 'ask', ...ask }); this.host.postState(); return; }
			case 'askClosed': this.close((item) => item.kind === 'ask' && item.id === event.id); this.host.postState(); return;
			case 'mode': this.choice = { ...this.choice, mode: event.mode }; this.host.postState(); return;
			case 'done': case 'exit':
				this.close(() => true);
				// Sem cota ou sem login, a fila inteira se perderia em erros: ela espera a pessoa liberar.
				if (event.error) { this.push({ kind: 'error', text: event.error }); this.holdQueue(); this.host.checkLogin(); }
				// O processo caiu: a próxima mensagem abre outro e retoma a mesma conversa.
				if (event.type === 'exit') { this.stopAgent(); }
				this.busy = false;
				this.host.postState();
				this.sendNext().catch((error: unknown) => this.fail(error));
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
}

/**
 * View Chat: conversas em abas, em que o Claude Code e o Codex se revezam. Elas moram aqui e não na página, que o editor
 * destrói ao esconder a view. Cada agente grava a parte dele como sempre, então ela também aparece em Conversas.
 */
export class ChatController implements vscode.WebviewViewProvider, vscode.Disposable {
	/** Na barra secundária, ao lado do Claude Code e do Codex. */
	private static readonly viewId = 'claude-code-launcher.chat';
	/** Reserva na barra de atividades, para o editor que não aceita contêineres na secundária. */
	private static readonly sidebarViewId = 'claude-code-launcher.chatSidebar';
	private view: vscode.WebviewView | undefined;
	private lastTab = 0;
	private tabs: Conversation[];
	private active: Conversation;
	openFile: string | undefined;
	private readonly subscriptions: vscode.Disposable[] = [];
	private signedOut: ProviderId[] = [];

	constructor(private readonly context: vscode.ExtensionContext, private readonly preferred: () => ProviderId,
		private readonly logins: Pick<LoginController, 'signedOut' | 'onDidChange' | 'refresh' | 'signIn'>) {
		this.active = this.create();
		this.tabs = [this.active];
		this.trackEditor(vscode.window.activeTextEditor);
		for (const id of [ChatController.viewId, ChatController.sidebarViewId]) { this.subscriptions.push(vscode.window.registerWebviewViewProvider(id, this)); }
		void this.placeView();
		this.subscriptions.push(logins.onDidChange(() => this.loginChanged()));
		this.subscriptions.push(vscode.window.onDidChangeActiveTextEditor((editor) => this.trackEditor(editor)),
			vscode.workspace.onDidChangeWorkspaceFolders(() => { this.tabs.forEach((tab) => tab.folderChanged()); this.postState(); }),
			vscode.extensions.onDidChange(() => this.tabs.filter((tab) => tab.missing).forEach((tab) => void tab.ensureAgent())));
	}

	dispose(): void {
		this.view = undefined;
		this.tabs.forEach((tab) => tab.dispose());
		this.subscriptions.splice(0).forEach((item) => item.dispose());
	}

	/** O editor só cria o comando do contêiner que aceitou. O Cursor e o VS Code antigo recusam o da barra secundária, e a view cairia no Explorer. */
	private async placeView(): Promise<void> {
		const accepted = (await vscode.commands.getCommands(true)).includes('workbench.view.extension.claude-code-launcher-chat');
		await vscode.commands.executeCommand('setContext', 'claudeCodeLauncher.chatInSidebar', !accepted);
	}

	checkLogin(): void { void this.logins.refresh(); }
	private loginChanged(): void {
		const entered = this.signedOut.filter((id) => !this.logins.signedOut.includes(id));
		this.signedOut = [...this.logins.signedOut];
		this.tabs.filter((tab) => entered.includes(tab.provider)).forEach((tab) => tab.signedIn(tab === this.active));
		this.postState();
	}

	saved(): Saved { return this.context.globalState.get<Saved>(SAVED_KEY, {}); }
	save(change: Saved): void { void this.context.globalState.update(SAVED_KEY, { ...this.saved(), ...change }); }
	folder(): string | undefined { return vscode.workspace.workspaceFolders?.find((folder) => folder.uri.scheme === 'file')?.uri.fsPath; }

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
			// Um clique vale para a aba em que foi dado, mesmo que ela já não esteja à vista: os pedidos de permissão de duas abas podem ter o mesmo id.
			const tab = message.tab === undefined ? this.active : this.tabs.find((item) => item.id === message.tab);
			if (!tab) { return; }
			try { await this.handle(tab, message); } catch (error) { tab.fail(error); }
		});
	}

	private post(message: object): void { void this.view?.webview.postMessage(message); }
	/** Só a aba à vista escreve na página; as outras chegam inteiras ao serem abertas. */
	postFrom(tab: Conversation, message: object): void { if (tab === this.active) { this.post({ ...message, tab: tab.id }); } }

	postState(): void {
		if (!this.view) { return; }
		this.post({ type: 'state', ...this.active.state(), tab: this.active.id, tabs: this.tabs.map((tab) => tab.summary()),
			openFile: this.openFile && path.basename(this.openFile), hasFolder: !!this.folder(), signedOut: this.signedOut });
		const waiting = this.tabs.reduce((sum, tab) => sum + tab.waiting, 0);
		this.view.badge = waiting ? { value: waiting, tooltip: t('O chat espera a sua permissão') } : undefined;
	}

	private async handle(tab: Conversation, message: HistoryMessage): Promise<void> {
		const { command, key } = message;
		switch (command) {
			case 'ready': this.select(this.active); this.checkLogin(); await this.active.ensureAgent(); return;
			case 'login': if (key === 'claude' || key === 'codex') { await this.logins.signIn(key); } return;
			case 'new': await this.open(this.create()); return;
			case 'selectTab': { const next = this.tabs.find((item) => item.id === key); if (next) { this.select(next); } return; }
			case 'closeTab': { const closing = this.tabs.find((item) => item.id === key); if (closing) { await this.closeTab(closing); } return; }
			case 'history': await this.pickHistory(); return;
			case 'settings':
				await vscode.commands.executeCommand('claude-code-launcher.home.focus');
				await vscode.commands.executeCommand('claude-code-launcher.showSettings');
				return;
			case 'closeFile': this.openFile = undefined; this.postState(); return;
			case 'provider':
				if ((key !== 'claude' && key !== 'codex') || key === tab.provider || tab.busy) { return; }
				// Leia a sessão original antes de passar o contexto ao outro agente.
				// Se ela não carregar, mantenha a aba para a pessoa tentar novamente.
				if (tab.replay) {
					await tab.ensureAgent();
					if (tab.replay || tab.busy || key === tab.provider || !this.tabs.includes(tab)) { return; }
				}
				this.save({ provider: key });
				tab.switchTo(key);
				await tab.ensureAgent();
				return;
			default: await tab.handle(message);
		}
	}

	// ---- Abas ------------------------------------------------------------------------

	private create(provider = this.saved().provider ?? this.preferred(), resume?: string, name?: string): Conversation {
		return new Conversation(this, String(++this.lastTab), provider, resume, name);
	}
	private select(tab: Conversation): void {
		this.active = tab;
		this.postFrom(tab, { type: 'items', items: tab.items });
		this.postState();
	}
	private async open(tab: Conversation): Promise<void> {
		this.tabs.push(tab);
		this.select(tab);
		await tab.ensureAgent();
	}

	private async closeTab(tab: Conversation): Promise<void> {
		if (tab.busy || tab.queue.length) {
			const close = t('Fechar aba');
			if (await vscode.window.showWarningMessage(t('Fechar esta aba?'), { modal: true, detail: t('O agente para de trabalhar e as mensagens na fila são descartadas. A conversa continua no histórico.') }, close) !== close) { return; }
		}
		const index = this.tabs.indexOf(tab);
		// Fechada por outro clique enquanto a pergunta estava na tela.
		if (index < 0) { return; }
		tab.dispose();
		this.tabs.splice(index, 1);
		if (!this.tabs.length) { await this.open(this.create()); return; }
		if (this.active === tab) { this.select(this.tabs[Math.min(index, this.tabs.length - 1)]); } else { this.postState(); }
	}

	private async pickHistory(): Promise<void> {
		const folder = this.folder();
		if (!folder) { return; }
		const list = async () => (await Promise.all([listSessionsAsync(folder, MAX_HISTORY), listCodexSessionsAsync(localCodexHome(), [folder], MAX_HISTORY)]))
			.flatMap((listing) => listing.sessions).sort((a, b) => b.updated - a.updated).map(({ id, title, updated, provider = 'claude' as const }) => ({
				label: title, description: `${NAMES[provider]} · ${new Date(updated).toLocaleString(htmlLanguage(), { dateStyle: 'short', timeStyle: 'short' })}`,
				provider, session: provider === 'codex' ? id.slice(CODEX_SESSION_PREFIX.length) : id,
			}));
		const picked = await vscode.window.showQuickPick(list(), { title: t('Histórico de conversas'), placeHolder: t('Escolha uma conversa para continuar em uma aba'), matchOnDescription: true });
		if (!picked) { return; }
		const opened = this.tabs.find((tab) => tab.sessionId(picked.provider) === picked.session);
		if (opened) { this.select(opened); } else { await this.open(this.create(picked.provider, picked.session, picked.label)); }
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
