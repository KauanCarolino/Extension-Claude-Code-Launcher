/**
 * Os dois agentes da view Chat, cada um num processo próprio e com o login da pessoa: o Claude Code
 * (`claude -p` em stream-json, o protocolo do Agent SDK) e o Codex (`codex app-server`, o da extensão da OpenAI).
 * Uma mensagem JSON por linha nos dois sentidos. Aqui cada protocolo vira os mesmos eventos. Sem dependência do VS Code.
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isFile } from './catalog';
import { t } from './i18n';
import { findExecutable } from './node-runtime';
import { readTranscript } from './sessions';

export type ProviderId = 'claude' | 'codex';
export const CHAT_MODES = ['manual', 'acceptEdits', 'plan', 'auto'] as const;
export type ChatMode = typeof CHAT_MODES[number];
export type Decision = 'allow' | 'always' | 'deny';

/** `extra`: modelo antigo, que a página recolhe em "Mais modelos". */
export interface ChatModel { id: string; /** Nome real para a etiqueta da resposta, quando `name` é só "Default". */ label?: string; name: string; description: string; efforts: string[]; defaultEffort?: string; auto: boolean; extra: boolean }
/** `text` é o que entra na mensagem: `/nome` no Claude, `$nome` no Codex. */
export interface ChatCommand { text: string; description: string }
export interface ChatChoice { model?: string; effort?: string; mode: ChatMode }
export interface ChatStart { models: ChatModel[]; commands: ChatCommand[]; choice: ChatChoice }
/** A barra acima da caixa: a árvore de `Box`, `Text` e `Button` do protocolo do Claude Code. No Codex, que não tem uma, o `CodexAgent` a monta. */
export interface ChatBand { plugins: string[]; tree: unknown }
/** Uma pergunta do agente ou um campo do formulário de um servidor MCP. Sem opções, a resposta é digitada. */
export interface ChatField {
	id: string; title: string; description?: string;
	options: { value: string; label: string; description?: string; preview?: string }[];
	/** Aceita também uma resposta digitada, fora das opções. */
	other?: boolean;
	multiple?: boolean; number?: boolean; secret?: boolean; required?: boolean;
	/** O que já vem preenchido. */
	value?: string[];
}
/** O que a pessoa escolheu ou digitou em cada campo; em branco, a lista é vazia. */
export type ChatAnswers = Record<string, string[]>;
/** `user`: antes de `start` terminar, ao retomar, é o que a pessoa já tinha escrito; depois, o comando que o botão de um plugin enviou, que começa um turno. */
export type ChatEvent =
	| { type: 'user'; text: string }
	| { type: 'delta'; id: string; text: string }
	| { type: 'message'; id: string; text: string }
	| { type: 'tool'; id: string; name: string; summary: string; detail: string }
	| { type: 'toolDone'; id: string; failed: boolean; output: string }
	/** Uma permissão. Com `fields`, um formulário a responder; com `link`, `detail` é um endereço a abrir no navegador. */
	| { type: 'ask'; id: string; name: string; detail: string; reason: string; canRemember: boolean; fields?: ChatField[]; link?: boolean }
	| { type: 'askClosed'; id: string }
	/** Um pedido que a view não sabe mostrar, já recusado. */
	| { type: 'refused'; request: string }
	/** O `/clear` do Claude Code: daqui em diante é outra conversa. */
	| { type: 'reset' }
	| { type: 'mode'; mode: ChatMode }
	| { type: 'band'; band?: ChatBand }
	| { type: 'notice'; text: string }
	| { type: 'copy'; text: string }
	| { type: 'open'; file: string }
	| { type: 'done'; error?: string }
	| { type: 'exit'; error: string };

export interface ChatAgent {
	/** Conversa em andamento, para retomar se o processo cair. */
	readonly sessionId: string | undefined;
	start(): Promise<ChatStart>;
	/** `context`: o que o outro agente fez na conversa enquanto este estava fora. */
	send(message: { text: string; files: readonly string[]; openFile?: string; context?: string }, choice: ChatChoice): Promise<void>;
	answer(id: string, decision: Decision, answers?: ChatAnswers): void;
	/** Clique num botão da barra. Devolve a mensagem a enviar quando não é o próprio agente que começa o turno. */
	press(plugin: string, handle: number, choice: ChatChoice): Promise<string | undefined>;
	interrupt(): void;
	dispose(): void;
}
export interface AgentOptions { bin: string; cwd: string; resume?: string; emit: (event: ChatEvent) => void }

type Json = Record<string, unknown>;
const object = (value: unknown): Json => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
const list = (value: unknown): Json[] => Array.isArray(value) ? value.map(object) : [];
const str = (value: unknown): string => typeof value === 'string' ? value : '';
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const MAX_OUTPUT = 20_000;
const clip = (text: string): string => text.length > MAX_OUTPUT ? text.slice(0, MAX_OUTPUT) + '\n…' : text;

/** O `codex` que vem na extensão da OpenAI (`bin/<sistema>-<processador>/`) ou, sem ele, o do PATH. */
export async function findCodex(extensionPath: string | undefined, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform, arch: string = process.arch): Promise<string | undefined> {
	const windows = platform === 'win32', name = windows ? 'codex.exe' : 'codex';
	if (extensionPath) {
		const system = platform === 'darwin' ? 'macos' : windows ? 'windows' : 'linux', cpu = arch === 'arm64' ? 'aarch64' : 'x86_64';
		for (const folder of [`${system}-${cpu}`, '']) {
			const file = path.join(extensionPath, 'bin', folder, name);
			if (await isFile(file)) { return file; }
		}
	}
	return findExecutable('codex', { env: windows ? { ...env, PATHEXT: '.EXE' } : env, platform });
}

/** Marcas de "dentro de outra sessão" que o editor pode ter herdado do terminal. O login e as chaves da pessoa ficam. */
function cleanEnv(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	for (const key of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_THREAD_ID']) { delete env[key]; }
	return env;
}

/** Só a resposta explícita da CLI conta: falha, demora ou saída desconhecida não pedem login a quem já o fez. */
export function saysSignedOut(provider: ProviderId, output: string): boolean {
	if (provider === 'codex') { return /^not logged in/im.test(output); }
	try { return object(JSON.parse(output)).loggedIn === false; } catch { return false; }
}

/** A conversa a retomar foi apagada; o Claude Code apaga as antigas sozinho. Também aqui só a resposta explícita da CLI conta. */
export function saysGone(error: string): boolean { return /no conversation found with session id|no rollout found for thread id/i.test(error); }

/** Pergunta à própria CLI, sem chamar modelo. */
export function signedOut(provider: ProviderId, bin: string): Promise<boolean> {
	const args = provider === 'claude' ? ['auth', 'status', '--json'] : ['login', 'status'];
	return new Promise((resolve) => {
		execFile(bin, args, { env: cleanEnv(), timeout: 15_000, windowsHide: true }, (_error, stdout, stderr) => resolve(saysSignedOut(provider, `${stdout}\n${stderr}`.trim()))).stdin?.end();
	});
}

abstract class JsonLinesAgent {
	protected readonly emit: AgentOptions['emit'];
	protected readonly cwd: string;
	private readonly child: ChildProcessWithoutNullStreams;
	private readonly waiting = new Map<string, { resolve: (value: Json) => void; reject: (error: Error) => void }>();
	private lastId = 0;
	private stderr = '';
	private ended = false;

	constructor(options: AgentOptions, args: readonly string[]) {
		this.emit = (event) => { if (!this.ended) { options.emit(event); } };
		this.cwd = options.cwd;
		this.child = spawn(options.bin, args, { cwd: options.cwd, env: cleanEnv(), windowsHide: true });
		let buffer = '';
		this.child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
			const lines = (buffer + chunk).split('\n');
			buffer = lines.pop() ?? '';
			for (const line of lines) {
				let message: Json;
				try { message = object(JSON.parse(line)); } catch { continue; }
				this.receive(message);
			}
		});
		this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-2000); });
		// A escrita num processo que já saiu falha aqui; quem avisa é o `close`.
		this.child.stdin.on('error', () => undefined);
		this.child.on('error', (error) => this.end(error.message));
		this.child.on('close', (code) => this.end(this.stderr.trim() || t('O processo terminou (código {0}).', String(code))));
	}

	protected abstract receive(message: Json): void;
	protected abstract request(id: string, method: string, params: Json): Json;

	protected write(message: Json): void { if (!this.ended) { this.child.stdin.write(JSON.stringify(message) + '\n'); } }

	protected call(method: string, params: Json = {}): Promise<Json> {
		if (this.ended) { return Promise.reject(new Error(t('O processo do chat não está mais em execução.'))); }
		const id = String(++this.lastId);
		return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.write(this.request(id, method, params)); });
	}

	protected settle(id: string, result: Json, error?: string): void {
		const waiter = this.waiting.get(id);
		this.waiting.delete(id);
		if (error === undefined) { waiter?.resolve(result); } else { waiter?.reject(new Error(error)); }
	}

	private end(error: string): void {
		if (this.ended) { return; }
		this.emit({ type: 'exit', error });
		this.ended = true;
		for (const waiter of this.waiting.values()) { waiter.reject(new Error(error)); }
		this.waiting.clear();
	}

	dispose(): void {
		this.ended = true;
		for (const waiter of this.waiting.values()) { waiter.reject(new Error(t('A conversa foi fechada.'))); }
		this.waiting.clear();
		this.child.kill();
	}

	protected relative(file: string): string {
		const relative = path.relative(this.cwd, file);
		return !path.isAbsolute(file) || !relative || relative.startsWith('..') || path.isAbsolute(relative) ? file : relative;
	}
}

// ---- Perguntas e formulários ---------------------------------------------------------

type Ask = Omit<Extract<ChatEvent, { type: 'ask' }>, 'type' | 'id'>;

/** As opções das perguntas dos dois agentes: a resposta é o próprio rótulo. */
const choices = (options: unknown): ChatField['options'] => list(options).map((option) => ({ value: str(option.label), label: str(option.label), description: str(option.description), preview: str(option.preview) }));

/** O formulário raso de um servidor MCP. shortcut: sem os limites de tamanho, faixa e formato, que o servidor confere ao receber; levá-los à página se um deles recusar respostas. */
function formFields(schema: Json, order: readonly string[]): ChatField[] {
	const properties = object(schema.properties), required = strings(schema.required);
	return [...new Set([...order, ...Object.keys(properties)])].map((id) => {
		const field = object(properties[id]), multiple = field.type === 'array', source = multiple ? object(field.items) : field;
		const titled = list(source.oneOf ?? source.anyOf), names = strings(source.enumNames);
		const options = field.type === 'boolean' ? [{ value: 'true', label: t('Sim') }, { value: 'false', label: t('Não') }]
			: titled.length ? titled.map((option) => ({ value: str(option.const), label: str(option.title) || str(option.const) }))
				: strings(source.enum).map((value, index) => ({ value, label: names[index] || value }));
		return { id, title: str(field.title) || id, description: str(field.description), options, multiple, number: field.type === 'number' || field.type === 'integer',
			required: required.includes(id), value: [field.default ?? []].flat().map(String) };
	});
}

/** O que um servidor MCP pede à pessoa. `undefined` para o que a view não sabe mostrar. */
function mcpAsk(name: string, { mode = 'form', message, url }: Json, schema: Json, order: readonly string[] = []): Ask | undefined {
	const ask = { name, reason: str(message), canRemember: false };
	if (mode === 'form') { return { ...ask, detail: '', fields: formFields(schema, order) }; }
	// Mostra o endereço que será aberto, por inteiro e com o domínio real: quem o escolheu foi o servidor.
	const link = mode === 'url' && URL.canParse(str(url)) ? new URL(str(url)) : undefined;
	return link && /^https?:$/.test(link.protocol) ? { ...ask, detail: link.href, link: true } : undefined;
}

/** A resposta a um servidor MCP, nos tipos que o formulário pede. O que ficou em branco não vai. */
function mcpReply(mode: unknown, schema: Json, decision: Decision, answers: ChatAnswers): Json {
	if (decision === 'deny') { return { action: 'decline' }; }
	if (mode === 'url') { return { action: 'accept' }; }
	return { action: 'accept', content: Object.fromEntries(Object.entries(answers).filter(([, value]) => value.length).map(([id, value]) => {
		const { type } = object(object(schema.properties)[id]);
		return [id, type === 'array' ? value : type === 'boolean' ? value[0] === 'true' : type === 'number' || type === 'integer' ? Number(value[0]) : value[0]];
	})) };
}

// ---- Claude Code ---------------------------------------------------------------------

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const MAX_IMAGE = 5 * 1024 * 1024;
const imageType = (file: string): string | undefined => IMAGE_TYPES[path.extname(file).toLowerCase()];

const prefixed = (sign: string, text: string): string => text.split('\n').map((line) => sign + ' ' + line).join('\n');

/** O que a ferramenta vai fazer, por inteiro: é com este texto que a pessoa decide se permite. */
export function toolDetail(name: string, input: Json): string {
	const { command, file_path: file, old_string: before, new_string: after, content, plan, description: _description, ...rest } = input;
	const shown = name === 'Bash' && str(command) ? str(command)
		: name === 'ExitPlanMode' && str(plan) ? str(plan)
			: name === 'Edit' && str(file) ? `${str(file)}\n${prefixed('-', str(before))}\n${prefixed('+', str(after))}`
				: name === 'Write' && str(file) ? `${str(file)}\n${prefixed('+', str(content))}` : undefined;
	if (shown === undefined) { return JSON.stringify(input, null, 2); }
	// Opções como `replace_all` ou rodar fora do sandbox mudam o que está sendo aprovado.
	return Object.keys(rest).length ? `${shown}\n${JSON.stringify(rest)}` : shown;
}

/** O que a pessoa escreveu numa linha gravada, sem o contexto que o editor e o Claude Code juntam à mensagem. */
function typedText(content: unknown): string {
	const texts = typeof content === 'string' ? [content] : list(content).filter((block) => block.type === 'text').map((block) => str(block.text));
	return texts.map((text) => {
		if (!/^\s*<(?:ide_|command-|local-command-|system-reminder|task-notification|bash-)/.test(text)) { return text; }
		return [/<command-name>(.*?)<\/command-name>/.exec(text)?.[1], /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]].filter(Boolean).join(' ');
	}).filter(Boolean).join('\n\n');
}

const SURFACE = { surface: 'vscode', client_id: 'launcher' };
// shortcut: largura fixa, em colunas de texto; medir a view se um plugin desenhar conforme ela.
const VIEWPORT = { columns: 60, rows: 10, isFullscreen: false };
const BAND = { ...SURFACE, component: 'AbovePrompt', instance_id: 'above-prompt', viewport: VIEWPORT,
	props: { hasSurvey: false, isCollapsed: false, isFocused: false, isWorking: false, maxRows: VIEWPORT.rows, bodyColumns: VIEWPORT.columns, scroll: { offset: 0, bodyRows: VIEWPORT.rows }, view: {} } };

export class ClaudeAgent extends JsonLinesAgent implements ChatAgent {
	sessionId: string | undefined;
	private applied: { model?: string; effort?: string; mode?: string } = {};
	private readonly asks = new Map<string, Json>();
	/** Mensagem em streaming; as que já vieram em pedaços não são repetidas pelo evento `assistant`. */
	private streaming = '';
	private readonly streamed = new Set<string>();
	private spoke = '';
	private stopping = false;

	constructor(options: AgentOptions) {
		super(options, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages',
			'--permission-prompt-tool', 'stdio', ...(options.resume ? ['--resume', options.resume] : [])]);
		this.sessionId = options.resume;
	}

	protected request(id: string, method: string, params: Json): Json { return { type: 'control_request', request_id: id, request: { subtype: method, ...params } }; }

	async start(): Promise<ChatStart> {
		const info = await this.call('initialize');
		// Só para mostrar o modelo e a intensidade que já valem; sem isso, a página mostra o padrão.
		const settings = object((await this.call('get_settings').catch((): Json => ({}))).applied);
		const models = list(info.models).filter((model) => str(model.value)).map((model): ChatModel & { resolved: string } => ({
			id: str(model.value), name: str(model.displayName) || str(model.value), description: str(model.description),
			efforts: strings(model.supportedEffortLevels), auto: model.supportsAutoMode === true, extra: model.overflow === true, resolved: str(model.resolvedModel),
		}));
		const current = models.find((model) => model.id !== 'default' && model.resolved === settings.model) ?? models[0];
		const mode = str(info.current_permission_mode);
		if (this.sessionId) { await this.replay(this.sessionId); }
		this.applied = { model: current?.id, effort: str(settings.effort) || undefined, mode: mode === 'default' ? 'manual' : mode };
		// Um Claude Code antigo recusa o pedido e fica sem a barra.
		this.call('ui_attach', { ...SURFACE, viewport: VIEWPORT, answers: ['ui_copy'] }).then(() => this.drawBand()).catch(() => undefined);
		return {
			models: models.map(({ resolved, ...model }) => model.id === 'default' && resolved ? { ...model, label: resolved } : model),
			commands: list(info.commands).filter((command) => str(command.name)).map((command) => ({ text: '/' + str(command.name), description: str(command.description) })),
			// Um modo que a página não oferece (como ignorar as permissões) vira o manual.
			choice: { model: this.applied.model, effort: this.applied.effort, mode: CHAT_MODES.find((known) => known === this.applied.mode) ?? 'manual' },
		};
	}

	/** As linhas gravadas têm a forma das do protocolo. shortcut: só o fim do transcript, e com os ramos que um voltar no tempo abandonou; seguir `parentUuid` se confundir. */
	private async replay(id: string): Promise<void> {
		for (const line of (await readTranscript(this.cwd, id)).map(object)) {
			if (line.isSidechain === true || line.isMeta === true || line.isCompactSummary === true || (line.type !== 'user' && line.type !== 'assistant')) { continue; }
			const text = line.type === 'user' ? typedText(object(line.message).content) : '';
			// O `/clear` que abriu a conversa e a marca de uma resposta interrompida são gravados como se a pessoa os tivesse escrito.
			if (text && !/^(?:\/clear$|\[Request interrupted by user)/.test(text)) { this.emit({ type: 'user', text }); }
			this.receive(line);
		}
	}

	private async drawBand(): Promise<void> {
		const { tree, drawn_by: drawnBy } = await this.call('ui_render', BAND), plugins = strings(drawnBy);
		this.emit({ type: 'band', band: plugins.length ? { plugins, tree } : undefined });
	}

	/** O botão pode começar um turno: ele roda com o modelo e o modo que a página mostra, não com os da partida do processo. */
	async press(plugin: string, handle: number, choice: ChatChoice): Promise<undefined> {
		await this.apply(choice);
		await this.call('ui_press', { ...SURFACE, plugin, handle });
	}

	private async apply(choice: ChatChoice): Promise<void> {
		if (choice.model && choice.model !== this.applied.model) { await this.call('set_model', { model: choice.model }); this.applied.model = choice.model; }
		if (choice.effort && choice.effort !== this.applied.effort) { await this.call('apply_flag_settings', { settings: { effortLevel: choice.effort } }); this.applied.effort = choice.effort; }
		if (choice.mode !== this.applied.mode) { await this.setMode(choice.mode); }
	}

	async send({ text, files, openFile, context }: Parameters<ChatAgent['send']>[0], choice: ChatChoice): Promise<void> {
		await this.apply(choice);
		const content: Json[] = [], mentions: string[] = [];
		for (const file of files) {
			const type = imageType(file);
			const data = type ? await fs.promises.readFile(file) : undefined;
			if (data && data.length <= MAX_IMAGE) { content.push({ type: 'image', source: { type: 'base64', media_type: type, data: data.toString('base64') } }); }
			else { mentions.push(/\s/.test(file) ? `@"${file}"` : `@${file}`); }
		}
		// O prefixo `ide_` deixa o bloco fora do que se mostra ao retomar a conversa.
		if (context) { content.push({ type: 'text', text: `<ide_conversation>${context}</ide_conversation>` }); }
		// Um comando precisa ser o texto inteiro da mensagem, senão o Claude Code não o reconhece.
		if (openFile && !text.startsWith('/')) {
			content.push({ type: 'text', text: `<ide_opened_file>The user opened the file ${openFile} in the IDE. This may or may not be related to the current task.</ide_opened_file>` });
		}
		content.push({ type: 'text', text: [text, mentions.join(' ')].filter(Boolean).join('\n\n') });
		this.spoke = ''; this.stopping = false;
		this.write({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content } });
	}

	private async setMode(mode: ChatMode): Promise<void> {
		await this.call('set_permission_mode', { mode: mode === 'manual' ? 'default' : mode });
		this.applied.mode = mode;
	}

	answer(id: string, decision: Decision, answers: ChatAnswers = {}): void {
		const ask = this.asks.get(id);
		if (!ask) { return; }
		this.asks.delete(id);
		const reply = (response: Json) => this.write({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
		if (ask.subtype === 'elicitation') { reply(mcpReply(ask.mode, object(ask.requested_schema), decision, answers)); return; }
		// "Nesta conversa": a regra que o Claude sugere vale só para a sessão, sem ir para o settings do projeto.
		const rules = decision === 'always' ? rememberable(ask) : [];
		// Aprovar o plano volta ao modo manual; a pessoa libera mais no seletor, se quiser.
		const updates = ask.tool_name === 'ExitPlanMode' ? [{ type: 'setMode', mode: 'default', destination: 'session' }] : rules;
		// O Claude espera cada resposta pelo texto da pergunta, com as várias escolhas numa frase só.
		const input = ask.tool_name === 'AskUserQuestion'
			? { ...object(ask.input), answers: Object.fromEntries(list(object(ask.input).questions).map((question, index) => [str(question.question), (answers[index] ?? []).join(', ')])) } : ask.input;
		reply(decision === 'deny' ? { behavior: 'deny', message: 'The user declined this action. Ask what they would like instead.' }
			: { behavior: 'allow', updatedInput: input, ...(updates.length ? { updatedPermissions: updates } : {}) });
	}

	interrupt(): void { this.stopping = true; this.call('interrupt').catch(() => undefined); }

	protected receive(message: Json): void {
		// O que um subagente diz e faz fica no resultado dele; os pedidos de permissão chegam como `control_request`.
		const nested = typeof message.parent_tool_use_id === 'string';
		switch (message.type) {
			case 'control_response': {
				const response = object(message.response);
				this.settle(str(response.request_id), object(response.response), response.subtype === 'error' ? str(response.error) : undefined);
				return;
			}
			case 'control_request': this.ask(str(message.request_id), object(message.request)); return;
			case 'control_cancel_request': this.asks.delete(str(message.request_id)); this.emit({ type: 'askClosed', id: str(message.request_id) }); return;
			case 'system': {
				if (message.subtype === 'ui_invalidate' && (!Array.isArray(message.instances) || list(message.instances).some((item) => item.component === BAND.component))) { this.drawBand().catch(() => undefined); }
				if ((message.subtype === 'ui_toast' || message.subtype === 'ui_status') && str(message.text)) { this.emit({ type: 'notice', text: str(message.text) }); }
				if (message.subtype === 'init') { this.sessionId = str(message.session_id) || this.sessionId; }
				const raw = str(message.permissionMode), mode = CHAT_MODES.find((known) => known === (raw === 'default' ? 'manual' : raw));
				if (mode && mode !== this.applied.mode) { this.applied.mode = mode; this.emit({ type: 'mode', mode }); }
				return;
			}
			case 'conversation_reset': this.sessionId = undefined; this.emit({ type: 'reset' }); return;
			case 'stream_event': {
				const event = object(message.event), delta = object(event.delta);
				if (nested) { return; }
				if (event.type === 'message_start') { this.streaming = str(object(event.message).id); }
				if (event.type === 'content_block_delta' && delta.type === 'text_delta') {
					this.streamed.add(this.streaming); this.spoke += str(delta.text);
					this.emit({ type: 'delta', id: `${this.streaming}:${String(event.index)}`, text: str(delta.text) });
				}
				return;
			}
			case 'assistant': {
				const body = object(message.message), id = str(body.id);
				if (nested) { return; }
				for (const block of list(body.content)) {
					if (block.type === 'text' && str(block.text) && !this.streamed.has(id)) { this.spoke += str(block.text); this.emit({ type: 'message', id, text: str(block.text) }); }
					if (block.type === 'tool_use') { this.tool(block); }
				}
				return;
			}
			case 'user': {
				if (nested) { return; }
				// O eco das mensagens da pessoa não interessa: elas já estão na tela.
				if (message.isReplay === true && object(message.origin).kind === 'plugin') { this.emit({ type: 'user', text: typedText(object(message.message).content) }); }
				for (const block of list(object(message.message).content)) {
					if (block.type !== 'tool_result') { continue; }
					const output = typeof block.content === 'string' ? block.content : list(block.content).map((part) => str(part.text)).filter(Boolean).join('\n');
					this.emit({ type: 'toolDone', id: str(block.tool_use_id), failed: block.is_error === true, output: clip(output) });
				}
				return;
			}
			case 'result': this.finish(message); return;
		}
	}

	private ask(id: string, request: Json): void {
		if (request.subtype === 'ui_copy') {
			this.emit({ type: 'copy', text: str(request.text) });
			this.write({ type: 'control_response', response: { subtype: 'success', request_id: id, response: { copied: true } } });
			return;
		}
		const name = str(request.tool_name), input = object(request.input);
		const ask = request.subtype === 'elicitation' ? mcpAsk(str(request.mcp_server_name), request, object(request.requested_schema), strings(request.property_order))
			: request.subtype !== 'can_use_tool' ? undefined
				: name === 'AskUserQuestion' ? { name: 'Claude Code', detail: '', reason: '', canRemember: false, fields: list(input.questions).map((question, index) => ({
					id: String(index), title: str(question.question), options: choices(question.options), multiple: question.multiSelect === true, other: true, required: true })) }
					: { name, detail: toolDetail(name, input), reason: str(request.description), canRemember: rememberable(request).length > 0 };
		if (!ask) {
			this.write({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'Not supported by this host' } });
			this.emit({ type: 'refused', request: str(request.subtype) });
			return;
		}
		this.asks.set(id, request);
		this.emit({ type: 'ask', id, ...ask });
	}

	private tool(block: Json): void {
		const input = object(block.input), name = str(block.name), file = str(input.file_path);
		const summary = file ? this.relative(file) : [input.command, input.pattern, input.path, input.query, input.url, input.description, input.skill].map(str).find(Boolean) ?? '';
		this.emit({ type: 'tool', id: str(block.id), name, summary: summary.split('\n')[0], detail: clip(toolDetail(name, input)) });
	}

	private finish(message: Json): void {
		const text = str(message.result);
		if (message.is_error === true) {
			const error = text || strings(message.errors).join('\n') || str(message.subtype);
			this.emit({ type: 'done', error: this.stopping || this.spoke === error ? undefined : error });
		} else {
			// Comandos locais, como /context, respondem só na linha final.
			if (!this.spoke && text) { this.emit({ type: 'message', id: 'result:' + str(message.uuid), text }); }
			this.emit({ type: 'done' });
		}
		this.spoke = ''; this.stopping = false; this.streamed.clear();
	}
}

/** Sugestões de regra do Claude, presas à sessão. A de trocar de modo fica fora: liberaria mais do que o que foi pedido. */
function rememberable(ask: Json): Json[] {
	return list(ask.permission_suggestions).filter((item) => item.type === 'addRules' || item.type === 'addDirectories').map((item) => ({ ...item, destination: 'session' }));
}

// ---- Codex ---------------------------------------------------------------------------

/** Separa o contexto do editor do que a pessoa escreveu, como a extensão oficial faz. */
export const REQUEST_HEADING = '## My request for Codex:\n';

/** Os mesmos quatro modos nos termos do Codex. O sandbox vale em todos; nenhum libera o disco inteiro. */
export function codexPolicy(mode: ChatMode): Json {
	const workspace = { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
	return {
		approvalPolicy: mode === 'manual' ? 'untrusted' : 'on-request', approvalsReviewer: mode === 'auto' ? 'auto_review' : 'user',
		sandboxPolicy: mode === 'plan' ? { type: 'readOnly', networkAccess: false } : workspace,
	};
}

const LEVELS = ['off', 'lite', 'full', 'ultra'];
/** Na ordem, o `handle` de cada botão da barra. */
const BUTTONS = [...LEVELS, 'review', 'audit', 'board', 'details'];
/** O comando do ponytail que troca o nível. Como o hook dele só o reconhece no começo do texto, vai sozinho na mensagem. */
export const PONYTAIL_COMMAND = /^\$ponytail(?::ponytail)?(?=\s|$)(?:\s+(off|lite|full|ultra)\b)?/i;
/** O quadro de tarefas que o ponytail grava a partir do Claude Code. */
const boardFile = (): string => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'ponytail', 'band', 'board.html');
const elapsed = (ms: number): string => { const seconds = Math.round(ms / 1000); return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`; };
const compact = (value: number): string => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value);

export class CodexAgent extends JsonLinesAgent implements ChatAgent {
	sessionId: string | undefined;
	private thread = '';
	private turn = '';
	private failure = '';
	private readonly asks = new Map<string, { id: unknown; method: string; params: Json }>();
	/** O pedido para editar não traz o diff: ele veio antes, no item. */
	private readonly edits = new Map<string, string>();
	private readonly streamed = new Set<string>();
	/** Começo do nome das skills do ponytail; vazio sem elas, e então não há barra. */
	private ponytail = '';
	/** Fica desconhecido até o hook do ponytail dizer, a pessoa escolher ou o primeiro turno acabar sem nenhum dos dois. */
	private level: string | undefined;
	private readonly usage = { tokens: 0, turns: 0, ms: 0 };
	private details = false;

	constructor(private readonly options: AgentOptions) { super(options, ['app-server']); }

	protected request(id: string, method: string, params: Json): Json { return { id, method, params }; }

	async start(): Promise<ChatStart> {
		await this.call('initialize', { clientInfo: { name: 'launcher-for-claude-code', title: 'Launcher for Claude Code & Codex', version: '1' }, capabilities: null });
		this.write({ method: 'initialized' });
		// O uso de tokens de uma conversa retomada pode chegar colado na resposta, antes de `opened`.
		this.thread = this.options.resume ?? '';
		const [listed, skills, opened] = await Promise.all([
			this.call('model/list'), this.call('skills/list', { cwds: [this.cwd] }).catch((): Json => ({})),
			this.options.resume ? this.call('thread/resume', { threadId: this.options.resume, cwd: this.cwd }) : this.call('thread/start', { cwd: this.cwd }),
		]);
		this.thread = str(object(opened.thread).id);
		this.sessionId = this.options.resume;
		if (this.sessionId) { await this.replay(); }
		const models = list(listed.data).filter((model) => str(model.model) && model.hidden !== true).map((model): ChatModel => ({
			id: str(model.model), name: str(model.displayName) || str(model.model), description: str(model.description),
			efforts: list(model.supportedReasoningEfforts).map((effort) => str(effort.reasoningEffort)).filter(Boolean), defaultEffort: str(model.defaultReasoningEffort) || undefined, auto: true, extra: false,
		}));
		const current = models.find((model) => model.id === opened.model);
		const commands = list(skills.data).flatMap((entry) => list(entry.skills)).filter((skill) => skill.enabled !== false && str(skill.name))
			.map((skill) => ({ text: '$' + str(skill.name), description: str(skill.shortDescription) || str(skill.description) }));
		this.ponytail = ['$ponytail:', '$'].find((prefix) => commands.some((command) => command.text === prefix + 'ponytail')) ?? '';
		// Depois que quem chamou `start` já assumiu o agente.
		setImmediate(() => this.drawBand());
		return {
			commands, models, choice: { model: str(opened.model) || undefined, effort: str(opened.reasoningEffort) || current?.defaultEffort, mode: 'manual' },
		};
	}

	/** A barra que o ponytail desenha no Claude Code, com os mesmos textos dele, em inglês. O Codex não informa o custo: no lugar vão os tokens. */
	private drawBand(): void {
		if (!this.ponytail) { return; }
		const { tokens, turns, ms } = this.usage, level = this.level ?? 'level';
		const button = (key: string, label: string, extra: Json = {}) => ({ type: 'Button', props: { key, label, ...extra }, press: { plugin: 'ponytail', handle: BUTTONS.indexOf(key) } });
		const text = (value: string, props: Json = {}) => ({ type: 'Text', props, children: [value] });
		const box = (props: Json, children: Json[] = []) => ({ type: 'Box', props, children });
		const board = fs.existsSync(boardFile()) ? [button('board', 'Board')] : [];
		const actions = [box({ flexGrow: 1 }), button('review', 'Review'), button('audit', 'Audit'), ...board, button('details', this.details ? 'Compact' : 'Details')];
		const column = (label: string, value: string, sub: string) => box({ flexDirection: 'column', flexGrow: 1 }, [text(label, { dimColor: true }), text(value, { bold: true }), text(sub, { dimColor: true })]);
		const tree = this.details
			? box({ flexDirection: 'column' }, [
				box({ gap: 1 }, [...LEVELS.map((key) => button(key, key, key === this.level ? { variant: 'primary' } : {})), ...actions]),
				box({ gap: 2 }, [column('tokens', compact(tokens), `${turns} ${turns === 1 ? 'turn' : 'turns'}`), column('agent time', elapsed(ms), turns ? `⌀ ${elapsed(ms / turns)} / turn` : '')]),
			])
			: box({ gap: 2, alignItems: 'center' }, [{ ...button('details', level, { key: 'level' }), children: [text('●', { color: LEVELS.indexOf(level) > 0 ? 'suggestion' : 'inactive' }), ` ${level}`] },
				text(`${compact(tokens)} tokens`), text(elapsed(ms), { dimColor: true }), ...actions]);
		this.emit({ type: 'band', band: { plugins: ['ponytail'], tree } });
	}

	async press(_plugin: string, handle: number): Promise<string | undefined> {
		const key = BUTTONS[handle];
		if (key === 'details') { this.details = !this.details; this.drawBand(); return undefined; }
		if (key === 'board') { this.emit({ type: 'open', file: boardFile() }); return undefined; }
		return key && this.ponytail + (LEVELS.includes(key) ? `ponytail ${key}` : `ponytail-${key}`);
	}

	private async replay(): Promise<void> {
		const { thread } = await this.call('thread/read', { threadId: this.thread, includeTurns: true }).catch((): Json => ({}));
		for (const turn of list(object(thread).turns)) { this.countTurn(turn); }
		for (const item of list(object(thread).turns).flatMap((turn) => list(turn.items))) {
			const text = item.type === 'userMessage' ? list(item.content).map((part) => str(part.text)).filter(Boolean).join('\n\n').split(REQUEST_HEADING).at(-1) : '';
			if (text) { this.noteLevel(text); this.emit({ type: 'user', text }); }
			// A busca na web já é anunciada ao terminar.
			for (const method of item.type === 'webSearch' ? ['item/completed'] : ['item/started', 'item/completed']) { this.receive({ method, params: { threadId: this.thread, item } }); }
		}
	}

	async send({ text, files, openFile, context }: Parameters<ChatAgent['send']>[0], choice: ChatChoice): Promise<void> {
		this.noteLevel(text);
		const images = files.filter(imageType), others = files.filter((file) => !imageType(file));
		const setup = [openFile && `## Active file: ${this.relative(openFile)}`, context && `## Earlier in this conversation:\n${context}`].filter(Boolean).join('\n\n');
		const preamble = setup ? `# Context from my IDE setup:\n\n${setup}\n\n${REQUEST_HEADING}` : '';
		this.failure = '';
		const started = await this.call('turn/start', {
			threadId: this.thread, model: choice.model, effort: choice.effort, ...codexPolicy(choice.mode),
			input: [...images.map((file) => ({ type: 'localImage', path: file })), { type: 'text', text: preamble + [text, others.join('\n')].filter(Boolean).join('\n\n'), text_elements: [] }],
		});
		this.turn = str(object(started.turn).id);
		this.sessionId = this.thread;
	}

	answer(id: string, decision: Decision, answers: ChatAnswers = {}): void {
		const ask = this.asks.get(id);
		if (!ask) { return; }
		this.asks.delete(id);
		const { method, params } = ask;
		this.write({ id: ask.id, result: method === 'item/tool/requestUserInput' ? { answers: Object.fromEntries(Object.entries(answers).map(([question, value]) => [question, { answers: value }])) }
			: method === 'item/permissions/requestApproval' ? { permissions: decision === 'deny' ? {} : extraAccess(params), scope: decision === 'always' ? 'session' : 'turn' }
				: method === 'mcpServer/elicitation/request' ? { content: null, _meta: decision === 'always' ? { persist: 'session' } : null, ...mcpReply(params.mode, object(params.requestedSchema), decision, answers) }
					: { decision: decision === 'allow' ? 'accept' : decision === 'always' ? 'acceptForSession' : 'decline' } });
	}

	interrupt(): void { this.call('turn/interrupt', { threadId: this.thread, turnId: this.turn }).catch(() => undefined); }

	protected receive(message: Json): void {
		const method = str(message.method), params = object(message.params);
		if (!method) {
			this.settle(String(message.id), object(message.result), message.error ? str(object(message.error).message) || 'error' : undefined);
			return;
		}
		if (message.id !== undefined) { this.ask(message.id, method, params); return; }
		// Subagentes têm uma conversa própria, que chega pelo mesmo canal.
		if (params.threadId !== this.thread) { return; }
		const item = object(params.item), id = str(item.id);
		switch (method) {
			case 'thread/tokenUsage/updated': this.usage.tokens = Number(object(object(params.tokenUsage).total).totalTokens) || 0; this.drawBand(); return;
			case 'hook/completed':
				// O que o hook do ponytail diz ao modelo é o nível que vale, inclusive o de partida.
				for (const entry of list(object(params.run).entries)) {
					const said = entry.kind === 'context' ? /^PONYTAIL MODE (?:OFF|(?:ACTIVE|CHANGED) — level: (\w+))/.exec(str(entry.text)) : null;
					if (said) { this.level = said[1] ?? 'off'; this.drawBand(); }
				}
				return;
			case 'turn/started': this.turn = str(object(params.turn).id); return;
			case 'item/agentMessage/delta': this.streamed.add(str(params.itemId)); this.emit({ type: 'delta', id: str(params.itemId), text: str(params.delta) }); return;
			case 'item/started': this.item(item, id); return;
			case 'item/completed':
				if ((item.type === 'agentMessage' || item.type === 'plan') && !this.streamed.has(id) && str(item.text)) { this.emit({ type: 'message', id, text: str(item.text) }); }
				if (item.type === 'webSearch') { this.item(item, id); }
				if (TOOL_ITEMS.has(str(item.type))) {
					const output = item.type === 'mcpToolCall' ? list(object(item.result).content).map((part) => str(part.text)).filter(Boolean).join('\n') || str(object(item.error).message) : str(item.aggregatedOutput);
					this.edits.delete(id);
					this.emit({ type: 'toolDone', id, failed: item.status === 'failed' || item.status === 'declined', output: clip(output) });
				}
				return;
			case 'serverRequest/resolved': {
				const ask = String(params.requestId);
				if (this.asks.delete(ask)) { this.emit({ type: 'askClosed', id: ask }); }
				return;
			}
			case 'error': if (params.willRetry !== true) { this.failure = str(object(params.error).message); } return;
			case 'turn/completed': {
				const turn = object(params.turn);
				this.streamed.clear();
				this.countTurn(turn); this.level ??= 'off'; this.drawBand();
				this.emit({ type: 'done', error: turn.status === 'failed' ? str(object(turn.error).message) || this.failure || 'failed' : undefined });
				return;
			}
		}
	}

	private noteLevel(text: string): void { this.level = PONYTAIL_COMMAND.exec(text)?.[1]?.toLowerCase() ?? this.level; }
	private countTurn(turn: Json): void { this.usage.turns += 1; this.usage.ms += Number(turn.durationMs) || 0; }

	private item(item: Json, id: string): void {
		if (!TOOL_ITEMS.has(str(item.type))) { return; }
		const changes = list(item.changes);
		const diff = changes.map((change) => `${this.relative(str(change.path))}\n${str(change.diff)}`).join('\n\n');
		if (item.type === 'fileChange') { this.edits.set(id, diff); }
		const [name, summary, detail] = item.type === 'commandExecution' ? ['Bash', str(item.command), str(item.command)]
			: item.type === 'fileChange' ? ['Edit', changes.map((change) => this.relative(str(change.path))).join(', '), diff]
				: item.type === 'webSearch' ? ['WebSearch', str(item.query), str(item.query)]
					: [`${str(item.server)}.${str(item.tool)}`, '', JSON.stringify(item.arguments ?? {}, null, 2)];
		this.emit({ type: 'tool', id, name, summary: summary.split('\n')[0], detail: clip(detail) });
	}

	private ask(id: unknown, method: string, params: Json): void {
		const ask = this.describe(method, params);
		if (!ask) {
			this.write({ id, error: { code: -32601, message: 'Not supported by this client' } });
			this.emit({ type: 'refused', request: method });
			return;
		}
		this.asks.set(String(id), { id, method, params });
		this.emit({ type: 'ask', id: String(id), ...ask });
	}

	private describe(method: string, params: Json): Ask | undefined {
		const approval = { reason: str(params.reason), canRemember: true };
		switch (method) {
			case 'item/commandExecution/requestApproval': return { ...approval, name: 'Bash', detail: [str(params.command), str(object(params.networkApprovalContext).host)].filter(Boolean).join('\n') };
			case 'item/fileChange/requestApproval': return { ...approval, name: 'Edit', detail: [this.edits.get(str(params.itemId)), str(params.grantRoot)].filter(Boolean).join('\n\n') };
			case 'item/permissions/requestApproval': return { ...approval, name: t('acesso extra'), detail: JSON.stringify(extraAccess(params), null, 2) };
			case 'item/tool/requestUserInput': return { name: 'Codex', detail: '', reason: '', canRemember: false, fields: list(params.questions).map((question) => ({
				id: str(question.id), title: str(question.question), options: choices(question.options), other: question.isOther === true, secret: question.isSecret === true, required: true })) };
			case 'mcpServer/elicitation/request': {
				const meta = object(params._meta), server = str(params.serverName), kind = meta.codex_approval_kind;
				// É por aqui, e não por um pedido próprio, que o Codex pergunta se pode usar a ferramenta de um servidor MCP.
				return kind === 'mcp_tool_call' ? { name: `${server}.${str(meta.tool_name)}`, detail: JSON.stringify(meta.tool_params ?? {}, null, 2), reason: str(meta.tool_description), canRemember: strings(meta.persist).includes('session') }
					: kind === undefined ? mcpAsk(server, params, object(params.requestedSchema)) : undefined;
			}
		}
		return undefined;
	}
}

/** Rede e pastas além do sandbox: só o que foi pedido, sem os campos vazios. */
const extraAccess = (params: Json): Json => Object.fromEntries(Object.entries(object(params.permissions)).filter(([, value]) => value !== null));

const TOOL_ITEMS = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch']);
