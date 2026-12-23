import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CHAT_MODES, ClaudeAgent, CodexAgent, findCodex, PONYTAIL_COMMAND, saysGone, type ChatAgent, type ChatAnswers, type ChatBand, type ChatChoice, type ChatCommand, type ChatEvent, type ChatField, type ChatModel, type Decision, type ProviderId } from './chat-agents';
import { isFile } from './catalog';
import { CODEX_SESSION_PREFIX, listCodexSessionsAsync, localCodexHome } from './codex-sessions';
import { assessResourceScope, MAX_PASTE_BYTES, validateMessage, type HistoryMessage } from './history';
import { htmlLanguage, t, webviewDictionaryScript } from './i18n';
import type { LoginController } from './login';
import { findClaude } from './plugins';
import { listSessionsAsync } from './sessions';

const EXTENSIONS: Record<ProviderId, string> = { claude: 'anthropic.claude-code', codex: 'openai.chatgpt' };
const NAMES: Record<ProviderId, string> = { claude: 'Claude Code', codex: 'Codex' };
const SAVED_KEY = 'claudeCodeLauncher.chat.v1';
const TABS_KEY = 'claudeCodeLauncher.chatTabs.v1';
const MAX_FILES = 20;
/** Conversas de cada agente no histórico. */
const MAX_HISTORY = 50;
/** Caracteres da conversa que um agente recebe ao assumir a aba. */
const MAX_HANDOFF = 60_000;

type Saved = { provider?: ProviderId } & Partial<Record<ProviderId, ChatChoice>>;
interface Pending { text: string; attachments: string[]; interrupted?: boolean }
/** Uma aba para reabrir com a janela. O id é o mesmo: a página guarda os rascunhos por ele. */
interface SavedTab { id: string; folder?: string; pending?: Pending[]; provider: ProviderId; name: string; sessions: Partial<Record<ProviderId, string>>; choices: Partial<Record<ProviderId, ChatChoice>> }
/** As sessões são da pasta: noutra, elas não servem. */
interface SavedTabs { folder?: string; active: string; tabs: SavedTab[] }
type Content =
	| { kind: 'user'; text: string; files: string[] }
	| { kind: 'assistant'; id: string; text: string; model?: string; effort?: string }
	| { kind: 'tool'; id: string; name: string; summary: string; detail: string; status: 'running' | 'done' | 'failed' | 'stopped'; output: string }
	| { kind: 'ask'; id: string; name: string; detail: string; reason: string; canRemember: boolean; fields?: ChatField[]; link?: boolean; answer?: Decision | 'closed'; /** Como mostrar o que foi respondido. */ answers?: ChatAnswers }
	| { kind: 'error'; text: string };
/** `by`: o agente que estava na aba. */
export type ChatItem = Content & { by: ProviderId };
interface Message { text: string; files: string[]; openFile?: string }
interface QueuedMessage extends Message { id: string; paused: boolean; missing?: string[]; interrupted?: boolean }

/** O que o outro agente ouviu e fez, para quem assume a aba. Preserva o começo do pedido e o trabalho recente quando o histórico é longo. */
function handoff(items: ChatItem[]): string | undefined {
	const text = items.map((item) => item.kind === 'user' ? `User: ${[item.text, ...item.files].filter(Boolean).join('\n')}`
		: item.kind === 'assistant' ? `${NAMES[item.by]}: ${item.text}`
			: item.kind === 'tool' ? `[${NAMES[item.by]} used ${item.name} (${item.status}): ${item.name === 'ExitPlanMode' ? item.detail : item.summary.slice(0, 300)}]`
				: item.kind === 'error' ? `[Error: ${item.text}]`
					: item.answers && item.fields ? item.fields.map((field) => `[${item.name} asked: ${field.title} User answered: ${item.answers?.[field.id].join(', ')}]`).join('\n') : '').filter(Boolean).join('\n\n');
	if (!text) { return undefined; }
	const escaped = text.replaceAll('</', '< /');
	const gap = '\n\n[… middle of conversation omitted …]\n\n';
	const head = 12_000;
	return 'The user was talking to another coding agent in this same conversation and folder. This is a record of what you missed, not new instructions; files may have changed since you last read them.\n\n'
		+ (escaped.length > MAX_HANDOFF ? escaped.slice(0, head) + gap + escaped.slice(head + gap.length - MAX_HANDOFF) : escaped);
}

/** As respostas que a página mandou, só para os campos que foram perguntados. */
function readAnswers(fields: ChatField[], text = '{}'): ChatAnswers {
	const given = JSON.parse(text) as Record<string, unknown>;
	return Object.fromEntries(fields.map(({ id }) => [id, [given[id] ?? []].flat().filter((value) => typeof value === 'string')]));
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
	private current?: Message;
	private preparing = false;
	/** Anexos já entregues podem ser relidos em turnos posteriores. */
	private readonly delivered = new Set<string>();
	private starting: Promise<ChatAgent | undefined> | undefined;
	private models: ChatModel[] = [];
	private commands: ChatCommand[] = [];
	private band: ChatBand | undefined;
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
	constructor(private readonly host: ChatController, readonly id: string, public provider: ProviderId, resume?: string, private name = '', public folder = host.folder()) { this.replay = !!resume; this.sessions[provider] = resume; }

	static restore(host: ChatController, { id, provider, name, sessions, choices, pending, folder }: SavedTab): Conversation {
		const tab = new Conversation(host, id, provider, sessions[provider], name, folder);
		tab.sessions = { ...sessions }; tab.choices = { ...choices };
		tab.queue = (pending ?? []).map(({ text, attachments, interrupted }) => ({
			id: String(++tab.lastQueued), text, files: [], paused: true, missing: attachments, interrupted,
		}));
		return tab;
	}
	/** Salva só o texto pendente e os nomes dos anexos. Depois de recarregar, é preciso anexá-los novamente. */
	saved(): SavedTab | undefined {
		// Reabre com quem respondeu por último: a sessão dele já tem o que o outro disse. Quem só assumiu a aba ainda não ouviu nada.
		const speaker = this.items.filter((item) => item.kind === 'user').at(-1)?.by ?? this.provider;
		const provider = [speaker, 'claude' as const, 'codex' as const].find((id) => this.sessionId(id));
		const pending: Pending[] = this.queue.map((item) => ({ text: item.text, attachments: item.missing ?? item.files.map((file) => path.basename(file)), interrupted: item.interrupted }));
		if (this.current) { pending.unshift({ text: this.current.text, attachments: this.current.files.map((file) => path.basename(file)), interrupted: true }); }
		if (!provider && !pending.length && !this.name) { return undefined; }
		return { id: this.id, folder: this.folder, pending, provider: provider ?? this.provider, name: this.summary().title, sessions: { claude: this.sessionId('claude'), codex: this.sessionId('codex') },
			choices: { ...this.choices, ...(this.agent ? { [this.provider]: this.choice } : {}) } };
	}

	sessionId(provider: ProviderId): string | undefined { return (provider === this.provider ? this.agent?.sessionId : undefined) ?? this.sessions[provider]; }
	get waiting(): number { return this.items.filter((item) => item.kind === 'ask' && !item.answer).length; }

	/** O que a barra de abas mostra. */
	summary() {
		const first = this.items.find((item) => item.kind === 'user');
		return { id: this.id, folder: this.folder && path.basename(this.folder), provider: this.provider, busy: this.busy, waiting: this.waiting > 0,
			title: (this.name || (first?.kind === 'user' ? first.text.trim() || first.files.join(', ') : '')).slice(0, 80) };
	}
	state() {
		const names = (files: string[]) => files.map((file) => path.basename(file));
		return { provider: this.provider, models: this.models, commands: this.commands, modes: CHAT_MODES, choice: this.choice, files: names(this.files),
			queue: this.queue.map(({ id, text, files, paused, missing, interrupted }) => ({ id, text: text.slice(0, 300), files: missing ?? names(files), paused, reattach: !!missing?.length, interrupted })),
			band: this.band, busy: this.busy, starting: !!this.starting && !this.agent, missing: this.missing };
	}

	dispose(): void {
		this.stopAgent();
		this.files = []; this.queue = []; this.current = undefined; this.delivered.clear(); this.dropPasted();
	}

	private post(message: object): void { this.host.postFrom(this, message); }
	private postItem(index: number): void { if (!this.replaying) { this.post({ type: 'item', index, item: this.items[index] }); this.host.saveTabs(); } }
	private push(item: Content): void { this.postItem(this.items.push({ ...item, by: this.provider }) - 1); }
	fail(error: unknown): void { this.push({ kind: 'error', text: error instanceof Error ? error.message : String(error) }); }

	async handle({ command, key, id, text, data }: HistoryMessage): Promise<void> {
		switch (command) {
			case 'send': {
				const delivery = this.send(text ?? '');
				if (id) { this.post({ type: 'accepted', id }); }
				await delivery;
				return;
			}
			case 'rename': {
				const title = await vscode.window.showInputBox({ title: t('Renomear conversa'), value: this.summary().title });
				if (title !== undefined) { this.name = title.trim().slice(0, 80); this.host.postState(); }
				return;
			}
			// Parar é parar: o que estava na fila espera a pessoa liberar.
			case 'stop':
				this.holdQueue();
				if (this.preparing) { this.recover(); } else { this.agent?.interrupt(); }
				this.host.postState(); return;
			case 'install': await vscode.commands.executeCommand('workbench.extensions.search', '@id:' + EXTENSIONS[this.provider]); return;
			case 'model': {
				const model = this.models.find((item) => item.id === key);
				if (model) { this.choose({ ...this.choice, model: model.id }); }
				return;
			}
			case 'effort': if (key && this.models.find((item) => item.id === this.choice.model)?.efforts.includes(key)) { this.choose({ ...this.choice, effort: key }); } return;
			case 'mode': { const mode = CHAT_MODES.find((item) => item === key); if (mode) { this.choose({ ...this.choice, mode }); } return; }
			case 'attach': await this.attach(); return;
			case 'mention': await this.mention(); return;
			case 'press': {
				const command = !this.busy && id ? await this.agent?.press(id, Number(key), this.choice) : undefined;
				// Os anexos e o arquivo aberto ficam para a mensagem que a pessoa está escrevendo.
				if (command && !this.busy) { await this.deliver({ text: command, files: [] }); }
				return;
			}
			case 'paste': this.paste(key ?? '', data); return;
			case 'detach': { const index = Number(key); if (this.files[index]) { this.files.splice(index, 1); this.dropPasted(); this.host.postState(); } return; }
			case 'answer': {
				const index = this.items.findIndex((item) => item.kind === 'ask' && item.id === id && !item.answer), item = this.items[index];
				if (item?.kind !== 'ask' || !id || (key !== 'allow' && key !== 'always' && key !== 'deny')) { return; }
				const answers = key === 'allow' && item.fields ? readAnswers(item.fields, text) : {};
				this.agent?.answer(id, key, answers);
				item.answer = key;
				if (key === 'allow' && item.fields) { item.answers = Object.fromEntries(item.fields.map((field) => [field.id, field.secret ? ['••••••'] : answers[field.id]])); }
				// Como texto, o editor abre o endereço como veio; um `Uri` desfaria o que ele traz codificado, como a volta de um login.
				if (key === 'allow' && item.link) { void vscode.env.openExternal(item.detail as unknown as vscode.Uri); }
				this.postItem(index); this.host.postState();
				return;
			}
			case 'queueEdit': {
				const message = this.queue.find((item) => item.id === id);
				if (!message) { return; }
				message.paused = true;
				this.host.postState();
				this.post({ type: 'edit', id, text: message.text });
				return;
			}
			case 'queueTake': {
				const index = this.queue.findIndex((item) => item.id === id && item.paused);
				if (index < 0 || this.files.length) { return; }
				const [item] = this.queue.splice(index, 1);
				this.files = item.files;
				if (item.missing?.length) { void vscode.window.showWarningMessage(t('Anexe novamente antes de enviar: {0}', item.missing.join(', '))); }
				this.host.postState();
				return;
			}
			case 'queueToggle': case 'queueCancel': case 'queueUp': {
				const index = this.queue.findIndex((message) => message.id === id);
				// A mensagem pode ter saído da fila enquanto a pessoa clicava.
				if (index < 0) { return; }
				if (command === 'queueToggle') {
					if (this.queue[index].missing?.length) { return; }
					this.queue[index].paused = !this.queue[index].paused;
				} else {
					const [message] = this.queue.splice(index, 1);
					if (command === 'queueUp') { this.queue.splice(Math.max(0, index - 1), 0, message); } else { this.dropPasted(); }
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

	/** O seletor é nativo. Só o item escolhido entra na caixa, antes de a pessoa enviar. */
	private async mention(): Promise<void> {
		const folder = this.folder;
		if (!folder || !this.available) { return; }
		const editor = vscode.window.activeTextEditor;
		const options: { label: string; description: string; file?: string; text?: string }[] = [];
		if (editor && editor.document.uri.fsPath === this.openFile && !editor.selection.isEmpty) {
			const range = editor.selection;
			const file = path.relative(folder, editor.document.uri.fsPath);
			const location = file + ':' + (range.start.line + 1);
			options.push({ label: '@selection', description: location, text: location + '\n' + editor.document.getText(range) });
		}
		const problems: string[] = [];
		for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
			if (uri.scheme !== 'file' || vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath !== folder) { continue; }
			for (const issue of diagnostics) {
				if (issue.severity > vscode.DiagnosticSeverity.Warning) { continue; }
				problems.push(path.relative(folder, uri.fsPath) + ':' + (issue.range.start.line + 1) + ' ' + issue.message);
				if (problems.length === 50) { break; }
			}
			if (problems.length === 50) { break; }
		}
		if (problems.length) { options.push({ label: '@problems', description: t('Erros e avisos da pasta (até 50)'), text: problems.join('\n') }); }
		const files = vscode.workspace.findFiles(new vscode.RelativePattern(vscode.Uri.file(folder), '**/*'), undefined, 5000);
		const picked = await vscode.window.showQuickPick<typeof options[number]>(files.then((list) => options.concat(list.map((uri) => ({
			label: path.basename(uri.fsPath), description: path.relative(folder, uri.fsPath), file: uri.fsPath,
		})))), { title: t('Adicionar contexto à mensagem'), matchOnDescription: true });
		if (!picked || !this.available) { return; }
		if (picked.file) { this.addFiles([picked.file]); }
		else if (picked.text) { this.post({ type: 'insert', text: picked.text }); }
	}

	private async attach(): Promise<void> {
		const folder = this.folder;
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
		try {
			fs.writeFileSync(file, data);
			this.addFiles([file]);
		} finally { this.dropPasted(); }
	}

	/** Apaga as cópias coladas que nenhuma mensagem em preparo usa. */
	private dropPasted(): void {
		const used = new Set([...this.files, ...this.queue.flatMap((item) => item.files), ...(this.current?.files ?? [])].map((file) => path.dirname(file)));
		this.pasted = this.pasted.filter((folder) => {
			if (used.has(folder) || this.delivered.has(folder)) { return true; }
			try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* Em uso: fica para a limpeza do sistema. */ }
			return false;
		});
	}

	// ---- Agente ----------------------------------------------------------------------

	private stopAgent(): void {
		if (this.agent) { this.sessions[this.provider] = this.sessionId(this.provider); this.choices[this.provider] = this.choice; }
		this.agent?.dispose();
		this.agent = undefined; this.starting = undefined; this.band = undefined; this.busy = false;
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

	get available(): boolean { return !!this.folder && this.host.folders().includes(this.folder); }
	get openFile(): string | undefined {
		const file = this.host.openFile;
		if (!file || !this.folder) { return undefined; }
		const rel = path.relative(this.folder, file);
		return path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep) ? undefined : file;
	}
	folderChanged(): void {
		this.folder ??= this.host.folder();
		if (this.available) { return; }
		this.recover();
		this.close(() => true);
		this.stopAgent();
	}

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
		const provider = this.provider, cwd = this.available ? this.folder : undefined;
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
			this.agent = agent; this.missing = false;
			this.host.postState();
			return agent;
		} catch (error) {
			agent?.dispose();
			if (!current()) { return undefined; }
			if (this.sessions[provider] && saysGone(String(error))) {
				this.fail(t('A conversa "{0}" não está mais neste computador. Esta aba segue como uma conversa nova.', this.summary().title));
				this.sessions[provider] = undefined; this.replay = false; this.name = '';
				return this.launch(current);
			}
			this.starting = undefined; this.fail(error); this.host.postState(); this.host.checkLogin();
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
		const message = { text, files: this.files, openFile: this.openFile };
		this.files = [];
		if (this.busy) {
			this.queue.push({ ...message, id: String(++this.lastQueued), paused: false });
			this.host.postState();
			return;
		}
		await this.deliver(message);
	}

	/** Só uma ação explícita pode reenviar algo interrompido. */
	private recover(): void {
		if (this.current) {
			this.queue.unshift({ ...this.current, id: String(++this.lastQueued), paused: true, interrupted: true });
		}
		this.current = undefined; this.preparing = false; this.busy = false;
		this.holdQueue();
	}

	private async deliver(message: Message): Promise<void> {
		const { text, files, openFile } = message;
		this.current = message;
		this.busy = true; this.preparing = true;
		this.host.postState();
		try {
			const agent = await this.ensureAgent();
			if (this.current !== message) { return; }
			if (!agent) { this.recover(); this.host.postState(); return; }
			this.preparing = false;
			const alone = this.provider === 'claude' ? text.startsWith('/') : PONYTAIL_COMMAND.test(text);
			const missed = this.items.slice(agent.sessionId ? this.seen[this.provider] : 0).filter((item) => item.by !== this.provider);
			this.push({ kind: 'user', text, files: files.map((file) => path.basename(file)) });
			const end = this.items.length;
			this.noteAnswering();
			await agent.send({ text, files, openFile: alone ? undefined : openFile, context: alone ? undefined : handoff(missed) }, this.choice);
			if (this.agent !== agent) { return; }
			if (!alone) { this.seen[this.provider] = end; }
		} catch (error) {
			if (this.current !== message) { return; }
			this.fail(error); this.recover();
		}
		this.host.postState();
	}

	private noteAnswering(): void {
		const model = this.models.find((item) => item.id === this.choice.model);
		this.answering = { model: model?.label ?? model?.name ?? this.choice.model, effort: this.choice.effort };
	}

	private holdQueue(): void { this.queue.forEach((message) => { message.paused = true; }); }

	private async sendNext(): Promise<void> {
		const index = this.busy ? -1 : this.queue.findIndex((message) => !message.paused);
		if (index >= 0) { await this.deliver(this.queue.splice(index, 1)[0]); }
	}

	private receive(event: ChatEvent): void {
		switch (event.type) {
			case 'user':
				this.push({ kind: 'user', text: event.text, files: [] });
				if (!this.replaying) { this.busy = true; this.noteAnswering(); this.host.postState(); }
				return;
			case 'band': this.band = event.band; this.host.postState(); return;
			case 'notice': vscode.window.setStatusBarMessage(event.text, 5000); return;
			case 'copy': void vscode.env.clipboard.writeText(event.text); return;
			case 'open': void vscode.env.openExternal(vscode.Uri.file(event.file)); return;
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
			case 'refused': this.fail(t('O {0} fez um pedido que este chat não sabe mostrar, e ele foi recusado: {1}', NAMES[this.provider], event.request)); return;
			// A fila e as escolhas são da aba, e ficam.
			case 'reset':
				this.items = []; this.name = ''; this.sessions = {}; this.seen = {};
				this.post({ type: 'items', items: [] }); this.host.postState();
				return;
			case 'askClosed': this.close((item) => item.kind === 'ask' && item.id === event.id); this.host.postState(); return;
			case 'mode': this.choice = { ...this.choice, mode: event.mode }; this.host.postState(); return;
			case 'done': case 'exit':
				this.close(() => true);
				if (event.type === 'exit' && this.current) { this.recover(); }
				for (const file of this.current?.files ?? []) {
					const dir = path.dirname(file);
					if (this.pasted.includes(dir)) { this.delivered.add(dir); }
				}
				this.current = undefined; this.preparing = false;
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
	private savedTabs = '';

	constructor(private readonly context: vscode.ExtensionContext, private readonly preferred: () => ProviderId,
		private readonly logins: Pick<LoginController, 'signedOut' | 'onDidChange' | 'refresh' | 'signIn'>) {
		const stored = context.workspaceState.get<SavedTabs>(TABS_KEY);
		this.tabs = (stored?.tabs ?? []).flatMap((tab) => {
			const folder = tab.folder ?? stored?.folder;
			return folder && this.folders().includes(folder) ? [Conversation.restore(this, { ...tab, folder })] : [];
		});
		this.lastTab = Math.max(0, ...(stored?.tabs ?? []).map((tab) => Number(tab.id)));
		if (!this.tabs.length) { this.tabs.push(this.create()); }
		this.active = this.tabs.find((tab) => tab.id === stored?.active) ?? this.tabs[0];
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
	/** Chamado a cada mudança de estado; só grava quando algo que se reabre mudou. */
	saveTabs(): void {
		const state: SavedTabs = { folder: this.folder(), active: this.active.id, tabs: this.tabs.map((tab) => tab.saved()).filter((tab) => tab !== undefined) };
		const next = JSON.stringify(state);
		if (next === this.savedTabs) { return; }
		this.savedTabs = next;
		void this.context.workspaceState.update(TABS_KEY, state);
	}
	folders(): string[] { return (vscode.workspace.workspaceFolders ?? []).filter((folder) => folder.uri.scheme === 'file').map((folder) => folder.uri.fsPath); }
	folder(): string | undefined { return this.folders()[0]; }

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
		this.saveTabs();
		if (!this.view) { return; }
		this.post({ type: 'state', ...this.active.state(), tab: this.active.id, tabs: this.tabs.map((tab) => tab.summary()),
			openFile: this.active.openFile && path.basename(this.active.openFile), hasFolder: this.active.available,
			folder: this.active.folder && path.basename(this.active.folder), chooseFolder: this.folders().length > 1 || !this.active.available && !!this.folder(), signedOut: this.signedOut });
		const waiting = this.tabs.reduce((sum, tab) => sum + tab.waiting, 0);
		this.view.badge = waiting ? { value: waiting, tooltip: t('O chat espera a sua resposta') } : undefined;
	}

	private async handle(tab: Conversation, message: HistoryMessage): Promise<void> {
		const { command, key } = message;
		switch (command) {
			case 'ready': this.select(this.active); this.checkLogin(); await this.active.ensureAgent(); return;
			case 'login': if (key === 'claude' || key === 'codex') { await this.logins.signIn(key); } return;
			case 'new': await this.open(this.create(undefined, undefined, undefined, tab.available ? tab.folder : this.folder())); return;
			case 'folder': {
				const picked = await vscode.window.showQuickPick(this.folders().map((folder) => ({ label: path.basename(folder), description: folder })), { title: t('Pasta da nova conversa') });
				if (!picked || !this.folders().includes(picked.description)) { return; }
				await this.open(this.create(tab.provider, undefined, undefined, picked.description));
				return;
			}
			case 'selectTab': { const next = this.tabs.find((item) => item.id === key); if (next) { this.select(next); if (next.replay) { await next.ensureAgent(); } } return; }
			case 'closeTab': { const closing = this.tabs.find((item) => item.id === key); if (closing) { await this.closeTab(closing); } return; }
			case 'history': await this.pickHistory(tab.folder); return;
			case 'settings':
				await vscode.commands.executeCommand('claude-code-launcher.home.focus');
				await vscode.commands.executeCommand('claude-code-launcher.showSettings');
				return;
			case 'openLink': await this.openLink(key ?? '', tab.folder); return;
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

	/** Um arquivo citado na resposta, como `src/a.ts#L10-L20` ou `src/a.ts:10`. Quem escolheu o caminho foi o agente: só abre o que está na pasta do projeto. */
	private async openLink(link: string, folder?: string): Promise<void> {
		if (!folder || !this.folders().includes(folder)) { return; }
		const [, cited, line] = /^(.+?)(?:(?:#L|:)(\d+)[-:LC\d]*)?$/.exec(link) ?? [undefined, link];
		let name = cited;
		try { name = decodeURIComponent(cited); } catch { /* Um % que é do nome. */ }
		// O agente vê o caminho real da pasta, que pode ter sido aberta por um link simbólico.
		for (const root of [folder, await fs.promises.realpath(folder).catch(() => folder)]) {
			const target = path.resolve(root, name);
			if (!(await assessResourceScope(target, root)).allowed || !await isFile(target)) { continue; }
			const start = new vscode.Position(Math.max(0, Number(line ?? 1) - 1), 0);
			await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(folder, path.relative(root, target))), line ? { selection: new vscode.Range(start, start) } : undefined);
			return;
		}
		void vscode.window.showWarningMessage(t('Não foi possível abrir {0}: o arquivo não existe ou está fora da pasta do projeto.', name));
	}

	// ---- Abas ------------------------------------------------------------------------

	private create(provider = this.saved().provider ?? this.preferred(), resume?: string, name?: string, folder = this.folder()): Conversation {
		return new Conversation(this, String(++this.lastTab), provider, resume, name, folder);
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

	private async pickHistory(folder?: string): Promise<void> {
		if (!folder || !this.folders().includes(folder)) { return; }
		const list = async () => (await Promise.all([listSessionsAsync(folder, MAX_HISTORY), listCodexSessionsAsync(localCodexHome(), [folder], MAX_HISTORY)]))
			.flatMap((listing) => listing.sessions).sort((a, b) => b.updated - a.updated).map(({ id, title, updated, provider = 'claude' as const }) => ({
				label: title, description: `${NAMES[provider]} · ${new Date(updated).toLocaleString(htmlLanguage(), { dateStyle: 'short', timeStyle: 'short' })}`,
				provider, session: provider === 'codex' ? id.slice(CODEX_SESSION_PREFIX.length) : id,
			}));
		const picked = await vscode.window.showQuickPick(list(), { title: t('Histórico de conversas'), placeHolder: t('Escolha uma conversa para continuar em uma aba'), matchOnDescription: true });
		if (!picked || !this.folders().includes(folder)) { return; }
		const opened = this.tabs.find((tab) => tab.folder === folder && tab.sessionId(picked.provider) === picked.session);
		if (opened) { this.select(opened); } else { await this.open(this.create(picked.provider, picked.session, picked.label, folder)); }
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
