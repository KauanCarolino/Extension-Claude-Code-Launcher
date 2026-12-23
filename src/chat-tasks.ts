/**
 * Os subagentes e os comandos em segundo plano de uma aba do chat. `ChatTasks` guarda o que a página mostra; os dois
 * leitores traduzem para ela as mensagens de cada protocolo. Sem dependência do VS Code.
 */
import * as fs from 'node:fs';
import { t } from './i18n';

export type TaskStatus = 'running' | 'done' | 'failed' | 'stopped';
export interface TaskTool { id: string; name: string; summary: string; status: TaskStatus }
export interface ChatTask {
	id: string; kind: 'agent' | 'shell'; name: string; status: TaskStatus; started: number; ended?: number;
	/** O tipo do subagente, como `general-purpose`. */
	role?: string; model?: string;
	/** O que foi pedido ao subagente, ou o comando. */
	prompt?: string;
	/** A mensagem da pessoa que levou ao subagente, quando o pedido não vem: o Codex atual o envia criptografado. */
	origin?: string;
	/** A tarefa que começou esta. */
	parent?: string;
	/** A chamada da ferramenta que a começou. */
	call?: string;
	background: boolean; tokens?: number;
	/** O que está fazendo agora. */
	activity: string;
	/** As últimas ferramentas; `toolCount` conta todas. */
	tools: TaskTool[]; toolCount: number;
	result?: string;
	/** A pessoa pediu para parar e o agente ainda não confirmou. */
	stopping?: boolean;
}
/** O que se grava para a lista voltar com a janela. */
export interface SavedTasks { saved: number; tasks: Omit<Entry, 'logSize'>[] }
/** O Codex instalado não encerra um comando sozinho: só reiniciando o agente. */
export class RestartNeeded extends Error {}
interface Entry extends ChatTask { log: string[]; logSize: number; outputFile?: string }

type Json = Record<string, unknown>;
const object = (value: unknown): Json => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
const list = (value: unknown): Json[] => Array.isArray(value) ? value.map(object) : [];
const str = (value: unknown): string => typeof value === 'string' ? value : '';
const count = (value: unknown): number | undefined => typeof value === 'number' && value > 0 ? value : undefined;

const MAX_FINISHED = 30;
const MAX_TOOLS = 100;
const MAX_TEXT = 20_000;
/** Do transcript e da saída de um comando, fica o final. */
const MAX_LOG = 1_000_000;
/** Do transcript de cada tarefa, no arquivo gravado. */
const MAX_SAVED_LOG = 100_000;
const clip = (text: string): string => text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '\n…' : text;
const firstLine = (text: string): string => text.trim().split('\n')[0].slice(0, 200);
/** Cerca maior que qualquer uma de dentro do texto. */
function fenced(text: string): string {
	const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`{3,}/g)].map((match) => match[0].length + 1)));
	return `${fence}\n${text}\n${fence}`;
}

export class ChatTasks {
	private readonly entries = new Map<string, Entry>();
	constructor(private readonly changed: () => void = () => undefined) {}

	get size(): number { return this.entries.size; }
	get running(): ChatTask[] { return [...this.entries.values()].filter((task) => task.status === 'running'); }
	isRunning(id: string | undefined): boolean { return id !== undefined && this.entries.get(id)?.status === 'running'; }
	get(id: string): ChatTask | undefined { return this.entries.get(id); }
	byCall(call: string): ChatTask | undefined { return [...this.entries.values()].find((task) => task.call === call); }

	/** O que a lista mostra: as em andamento primeiro, e as mais novas antes. */
	summary() {
		return [...this.entries.values()].sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.started - a.started)
			.map(({ id, kind, name, status, started, ended, parent, tokens, activity, stopping }) => ({ id, kind, name, status, started, ended, parent, tokens, activity, stopping }));
	}
	detail(id: string): ChatTask | undefined {
		const entry = this.entries.get(id);
		if (!entry) { return undefined; }
		const { log: _log, logSize: _size, outputFile: _file, ...task } = entry;
		return task;
	}

	/** Uma tarefa que começou. Um agente já encerrado pode ser acordado com outro pedido: ele volta com o que já tinha feito. */
	add(task: Pick<ChatTask, 'id' | 'kind' | 'name'> & Partial<Pick<ChatTask, 'started' | 'role' | 'model' | 'prompt' | 'origin' | 'parent' | 'call' | 'background'>>): void {
		const given = Object.fromEntries(Object.entries(task).filter(([, value]) => value !== undefined && value !== ''));
		let entry = this.entries.get(task.id);
		if (!entry) {
			entry = { background: false, activity: '', tools: [], toolCount: 0, log: [], logSize: 0, status: 'running', started: Date.now(), ...task };
			this.entries.set(task.id, entry);
		} else if (entry.status === 'running') {
			Object.assign(entry, given, { started: entry.started });
		} else {
			Object.assign(entry, { started: Date.now() }, given, { status: 'running', ended: undefined, result: undefined, stopping: undefined, activity: '' });
		}
		if (entry.prompt) { entry.prompt = clip(entry.prompt); }
		if (entry.origin) { entry.origin = clip(entry.origin); }
		this.changed();
	}

	update(id: string, change: Partial<Pick<Entry, 'tokens' | 'activity' | 'model' | 'background' | 'stopping' | 'outputFile'>>): void {
		const entry = this.entries.get(id);
		if (!entry) { return; }
		Object.assign(entry, Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)));
		if (change.activity) { entry.activity = firstLine(change.activity); }
		this.changed();
	}

	/** O fim pode chegar em mais de uma mensagem: a primeira decide o estado, e as outras só completam. */
	finish(id: string, status: Exclude<TaskStatus, 'running'>, result?: string): void {
		const entry = this.entries.get(id);
		if (!entry) { return; }
		if (entry.status === 'running') {
			// Um comando encerrado a pedido da pessoa sai com erro.
			entry.status = entry.stopping && status === 'failed' ? 'stopped' : status;
			entry.ended = Date.now(); entry.stopping = undefined; entry.activity = '';
			for (const tool of entry.tools) { if (tool.status === 'running') { tool.status = 'stopped'; } }
		}
		if (result) { entry.result = clip(result); }
		const finished = [...this.entries.values()].filter((task) => task.status !== 'running').sort((a, b) => (a.ended ?? 0) - (b.ended ?? 0));
		for (const old of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED))) { this.entries.delete(old.id); }
		this.changed();
	}

	tool(id: string, tool: { id: string; name: string; summary: string; detail: string }): void {
		const entry = this.entries.get(id);
		if (!entry || entry.tools.some((item) => item.id === tool.id)) { return; }
		entry.tools.push({ id: tool.id, name: tool.name, summary: firstLine(tool.summary), status: 'running' });
		if (entry.tools.length > MAX_TOOLS) { entry.tools.shift(); }
		entry.toolCount += 1;
		entry.activity = [tool.name, firstLine(tool.summary)].filter(Boolean).join(' · ');
		this.write(entry, `### ${tool.name}\n\n${fenced(tool.detail)}`);
		this.changed();
	}
	toolDone(id: string, tool: string, failed: boolean, output: string): void {
		const entry = this.entries.get(id);
		if (!entry) { return; }
		const item = entry.tools.find((known) => known.id === tool);
		if (item) { item.status = failed ? 'failed' : 'done'; }
		if (output) { this.write(entry, `${failed ? t('Falhou') : t('Saída')}:\n\n${fenced(output)}`); }
		this.changed();
	}
	/** O que o subagente disse. */
	say(id: string, text: string): void {
		const entry = this.entries.get(id);
		if (!entry || !text.trim()) { return; }
		entry.activity = firstLine(text);
		this.write(entry, text);
		this.changed();
	}
	/** Um pedaço da saída de um comando. */
	output(id: string, text: string): void { const entry = this.entries.get(id); if (entry) { this.write(entry, text); } }

	private write(entry: Entry, text: string): void {
		entry.log.push(text); entry.logSize += text.length;
		while (entry.logSize > MAX_LOG && entry.log.length > 1) { entry.logSize -= entry.log.shift()?.length ?? 0; }
	}

	/** O transcript de um subagente, em Markdown, ou a saída de um comando. */
	async transcript(id: string): Promise<string | undefined> {
		const entry = this.entries.get(id);
		if (!entry) { return undefined; }
		if (entry.kind === 'shell') {
			const output = entry.outputFile ? await readEnd(entry.outputFile) : undefined;
			return [entry.prompt && `$ ${entry.prompt}`, output ?? (entry.log.join('') || entry.result)].filter(Boolean).join('\n\n');
		}
		const last = entry.log.at(-1);
		return [`# ${entry.name}`, [entry.role, entry.model].filter(Boolean).join(' · '), entry.prompt ? `## ${t('Pedido')}\n\n${entry.prompt}` : entry.origin && `## ${t('Sua mensagem que levou a este agente')}\n\n${entry.origin}`, `## ${t('Trabalho')}`, ...entry.log,
			entry.result && entry.result !== last && `## ${t('Resultado')}\n\n${entry.result}`].filter(Boolean).join('\n\n');
	}

	save(): SavedTasks {
		return { saved: Date.now(), tasks: [...this.entries.values()].map(({ logSize: _size, log, ...task }) => {
			let size = 0, from = log.length;
			while (from > 0 && size + log[from - 1].length <= MAX_SAVED_LOG) { from -= 1; size += log[from].length; }
			return { ...task, log: log.slice(from) };
		}) };
	}
	/** O que rodava quando a janela fechou parou com ela. */
	restore({ saved, tasks }: SavedTasks): void {
		for (const task of tasks) {
			this.entries.set(task.id, { ...task, logSize: task.log.reduce((sum, text) => sum + text.length, 0) });
			if (task.status === 'running') { this.finish(task.id, 'stopped'); Object.assign(this.entries.get(task.id) ?? {}, { ended: saved }); }
		}
	}

	/** O processo do agente acabou, e o que ele deixou rodando acabou com ele. */
	stopAll(): void { for (const task of this.running) { this.finish(task.id, 'stopped'); } }
	/** O `/clear` não encerra o que ainda roda. */
	clearFinished(): void {
		for (const task of [...this.entries.values()]) { if (task.status !== 'running') { this.entries.delete(task.id); } }
		this.changed();
	}
}

async function readEnd(file: string): Promise<string | undefined> {
	const handle = await fs.promises.open(file, 'r').catch(() => undefined);
	if (!handle) { return undefined; }
	try {
		const { size } = await handle.stat(), length = Math.min(size, MAX_LOG), buffer = Buffer.alloc(length);
		const { bytesRead } = await handle.read(buffer, 0, length, size - length);
		return buffer.toString('utf8', 0, bytesRead);
	} catch { return undefined; } finally { await handle.close(); }
}

/** Como o adaptador descreve uma ferramenta na conversa; `undefined` para o que não é uma. */
export type DescribeTool = (item: Json) => { name: string; summary: string; detail: string } | undefined;
type Call = (method: string, params: Json) => Promise<Json>;

// ---- Claude Code ---------------------------------------------------------------------

const CLAUDE_STATUS: Record<string, Exclude<TaskStatus, 'running'>> = { completed: 'done', failed: 'failed', stopped: 'stopped', killed: 'stopped' };

export class ClaudeTaskReader {
	/** O comando de cada chamada em andamento: o aviso de que uma tarefa começou traz só a descrição. */
	private readonly commands = new Map<string, string>();
	constructor(private readonly tasks: ChatTasks, private readonly describe: DescribeTool) {}

	read(message: Json): void {
		if (message.type === 'system') { this.system(message); return; }
		if (message.type !== 'assistant' && message.type !== 'user') { return; }
		const parent = str(message.parent_tool_use_id), owner = parent ? (this.tasks.get(str(message.agent_id)) ?? this.tasks.byCall(parent))?.id : undefined, body = object(message.message);
		if (owner && str(body.model)) { this.tasks.update(owner, { model: str(body.model) }); }
		for (const block of list(body.content)) {
			const id = str(block.id);
			if (block.type === 'tool_use') {
				const command = str(object(block.input).command), tool = this.describe(block);
				if (command) { this.commands.set(id, command); }
				if (owner && tool) { this.tasks.tool(owner, { id, ...tool }); }
			} else if (block.type === 'tool_result') { this.result(owner, block, object(message.tool_use_result)); }
			else if (block.type === 'text' && owner && message.type === 'assistant') { this.tasks.say(owner, str(block.text)); }
		}
	}

	private result(owner: string | undefined, block: Json, launch: Json): void {
		const call = str(block.tool_use_id), output = typeof block.content === 'string' ? block.content : list(block.content).map((part) => str(part.text)).filter(Boolean).join('\n');
		this.commands.delete(call);
		if (owner) { this.tasks.toolDone(owner, call, block.is_error === true, clip(output)); }
		if (str(launch.backgroundOutputPath)) { this.tasks.update(str(launch.backgroundTaskId), { outputFile: str(launch.backgroundOutputPath) }); }
		// Um subagente que o agente ficou esperando termina quando a ferramenta responde.
		const task = this.tasks.byCall(call);
		if (task?.kind === 'agent' && !task.background) { this.tasks.finish(task.id, block.is_error === true ? 'failed' : 'done', output); }
	}

	private system(message: Json): void {
		const id = str(message.task_id), usage = object(message.usage);
		switch (message.subtype) {
			// Um comando que o agente espera terminar já aparece na conversa.
			case 'task_started': if (isAgent(message) || message.is_backgrounded !== false) { this.start(message, message.is_backgrounded === true); } return;
			case 'background_tasks_changed': for (const task of list(message.tasks)) { this.start(task, true); } return;
			case 'task_progress': this.tasks.update(id, { tokens: count(usage.total_tokens), activity: str(message.description) }); return;
			case 'task_updated': {
				const patch = object(message.patch), status = CLAUDE_STATUS[str(patch.status)];
				if (patch.is_backgrounded === true) { this.tasks.update(id, { background: true }); }
				if (status) { this.tasks.finish(id, status); }
				return;
			}
			case 'task_notification': {
				const task = this.tasks.get(id);
				this.tasks.update(id, { tokens: count(usage.total_tokens), outputFile: task?.kind === 'shell' ? str(message.output_file) || undefined : undefined });
				this.tasks.finish(id, CLAUDE_STATUS[str(message.status)] ?? 'done', str(message.summary) === task?.name ? undefined : str(message.summary));
				return;
			}
		}
	}

	private start(task: Json, background: boolean): void {
		const call = str(task.tool_use_id), id = str(task.task_id);
		// A lista de tarefas é repetida a cada mudança e pode trazer uma que acabou de terminar.
		if (!id || (!call && this.tasks.get(id))) { if (background) { this.tasks.update(id, { background }); } return; }
		this.tasks.add({ id, kind: isAgent(task) ? 'agent' : 'shell', name: str(task.description) || str(task.subagent_type) || id, role: str(task.subagent_type) || undefined,
			prompt: str(task.prompt) || this.commands.get(call), parent: str(task.parent_task_id) || undefined, call: call || undefined, background: background || undefined, started: count(task.start_time) });
	}
}
const isAgent = (task: Json): boolean => /agent|workflow|teammate/.test(str(task.task_type));

// ---- Codex ---------------------------------------------------------------------------

interface OpenCommand { thread: string; process: string; command: string; started: number; output: string }

export class CodexTaskReader {
	/** O turno em andamento de cada conversa: é por ele que se para um subagente. */
	private readonly turns = new Map<string, string>();
	/** Comandos sem fim anunciado. Os que passam do fim do turno estão em segundo plano. */
	private readonly commands = new Map<string, OpenCommand>();
	/** A última mensagem da pessoa. */
	asked = '';
	constructor(private readonly tasks: ChatTasks, private readonly describe: DescribeTool, private readonly call: Call) {}

	/** `main`: a conversa da aba. As dos subagentes chegam pelo mesmo canal. */
	read(method: string, params: Json, main: string): void {
		const thread = str(params.threadId), item = object(params.item), id = str(item.id), child = thread !== main;
		switch (method) {
			case 'turn/started':
				this.turns.set(thread, str(object(params.turn).id));
				// Outro pedido a um subagente que já tinha terminado.
				if (child) { const task = this.tasks.get(thread); if (task && task.status !== 'running') { this.tasks.add({ id: thread, kind: 'agent', name: task.name }); } }
				return;
			case 'turn/completed': this.turnDone(thread, object(params.turn), child); return;
			case 'thread/tokenUsage/updated': if (child) { this.tasks.update(thread, { tokens: count(object(object(params.tokenUsage).total).totalTokens) }); } return;
			case 'item/commandExecution/outputDelta': {
				const open = this.commands.get(str(params.itemId));
				if (open) { open.output = (open.output + str(params.delta)).slice(-MAX_LOG); this.tasks.output(str(params.itemId), str(params.delta)); }
				return;
			}
			case 'item/started': this.agents(item, thread, main); this.started(item, id, thread, child); return;
			case 'item/completed': this.agents(item, thread, main); this.completed(item, id, thread, child); return;
		}
	}

	/** Um subagente chamado, nas duas formas em que o Codex o anuncia. */
	private agents(item: Json, thread: string, main: string): void {
		const parent = thread === main ? undefined : thread, model = str(item.model) || undefined;
		if (item.type === 'subAgentActivity') {
			const id = str(item.agentThreadId);
			if (item.kind === 'started' && !this.tasks.get(id)) { this.tasks.add({ id, kind: 'agent', name: str(item.agentPath).split('/').at(-1) || id, model, parent, background: true, origin: this.asked }); }
			if (item.kind === 'interrupted') { this.tasks.finish(id, 'stopped'); }
		} else if (item.type === 'collabAgentToolCall' && item.tool === 'spawnAgent') {
			const prompt = str(item.prompt);
			for (const id of Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.map(str).filter(Boolean) : []) {
				if (!this.tasks.get(id)) { this.tasks.add({ id, kind: 'agent', name: firstLine(prompt).slice(0, 80) || id, model, prompt, parent, background: true }); }
			}
		}
	}

	private started(item: Json, id: string, thread: string, child: boolean): void {
		if (item.type === 'commandExecution') {
			this.commands.set(id, { thread, process: str(item.processId), command: str(list(item.commandActions)[0]?.command) || str(item.command), started: count(item.startedAtMs) ?? Date.now(), output: '' });
		}
		const tool = child ? this.describe(item) : undefined;
		// Sem o caminho do shell que o Codex põe antes do comando.
		if (tool) { this.tasks.tool(thread, { id, ...tool, summary: this.commands.get(id)?.command ?? tool.summary }); }
	}

	private completed(item: Json, id: string, thread: string, child: boolean): void {
		const failed = item.status === 'failed' || item.status === 'declined', output = str(item.aggregatedOutput);
		if (item.type === 'commandExecution') {
			const open = this.commands.get(id);
			this.commands.delete(id);
			this.tasks.finish(id, failed ? 'failed' : 'done', output || open?.output);
		}
		if (!child) { return; }
		if (item.type === 'agentMessage') { this.tasks.say(thread, str(item.text)); return; }
		const tool = this.describe(item);
		// A busca na web só traz o que foi buscado ao terminar.
		if (tool) { this.tasks.tool(thread, { id, ...tool }); this.tasks.toolDone(thread, id, failed, clip(output)); }
	}

	private turnDone(thread: string, turn: Json, child: boolean): void {
		this.turns.delete(thread);
		// Os comandos de um subagente que a pessoa parou são encerrados por `stop`.
		if (this.tasks.get(thread)?.stopping) { for (const [id, open] of this.commands) { if (open.thread === thread) { this.commands.delete(id); } } }
		else if (turn.status === 'completed') { for (const [id, open] of this.commands) { if (open.thread === thread) { this.adopt(id, open); } } }
		else {
			// O turno parou no meio: só o Codex sabe quais comandos dele continuam.
			this.call('thread/backgroundTerminals/list', { threadId: thread }).then(({ data }) => {
				const alive = new Set(list(data).map((terminal) => str(terminal.itemId)));
				for (const [id, open] of this.commands) { if (open.thread !== thread) { continue; } if (alive.has(id)) { this.adopt(id, open); } else { this.commands.delete(id); } }
			}, () => undefined);
		}
		if (!child) { return; }
		const text = list(turn.items).filter((item) => item.type === 'agentMessage').map((item) => str(item.text)).at(-1);
		this.tasks.finish(thread, turn.status === 'failed' ? 'failed' : turn.status === 'interrupted' ? 'stopped' : 'done', str(object(turn.error).message) || text);
	}

	private adopt(id: string, open: OpenCommand): void {
		if (this.tasks.isRunning(id)) { return; }
		this.tasks.add({ id, kind: 'shell', name: firstLine(open.command), prompt: open.command, started: open.started, parent: this.tasks.get(open.thread) ? open.thread : undefined, background: true });
		if (open.output) { this.tasks.output(id, open.output); }
	}

	async stop(id: string): Promise<void> {
		const open = this.commands.get(id);
		if (open) {
			// O Codex marca este pedido como experimental: numa versão sem ele, resta reiniciar o agente.
			const { terminated } = await this.call('thread/backgroundTerminals/terminate', { threadId: open.thread, processId: open.process }).catch(() => { throw new RestartNeeded(); });
			// O processo já não existia.
			if (terminated === false) { this.commands.delete(id); this.tasks.finish(id, 'stopped'); }
			return;
		}
		const turn = this.turns.get(id);
		if (!turn) { throw new Error(t('Este agente não está mais em execução.')); }
		await this.call('turn/interrupt', { threadId: id, turnId: turn });
		// Interromper o turno não encerra os comandos que ele começou. Um Codex antigo não conhece este pedido.
		await this.call('thread/backgroundTerminals/clean', { threadId: id }).catch(() => undefined);
	}
}
