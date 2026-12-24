import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import * as vscode from 'vscode';
import { t } from './i18n';
import { findExecutable } from './node-runtime';
import {
	actionArgs, atTurnCeiling, chatContext, cliError, codexHome, flaggedRepairText, parseCodexModels, jobActions, locksOwnedBy, otherProviderOf, parseProviders, projectTemplate, PROVIDERS, readJobs, repoRootOf, resolveCli, stopHint, stopProcess,
	validJobId, validRequest, validStepId,
	type CliCommand, type CodexModelView, type JobView, type OrchestraAction, type OrchestraProvider, type ProvidersView,
} from './orchestra';

/** Linhas do log ao vivo que a página mostra; o canal de saída guarda tudo. */
const LOG_LINES = 14;
/** O mesmo teto da CLI (`MAX_ATTACHMENTS`): mais que isso ela recusa o pedido. */
const MAX_CONTEXT_FILES = 10;
const SETTING = 'claudeCodeLauncher.orchestrator.cliPath';
const AUTO_RESUME = 'claudeCodeLauncher.orchestrator.autoResume';
/** Folga depois da hora dada pela mensagem de limite: o relógio do provedor e o daqui não batem no segundo. */
const AUTO_RESUME_GRACE_MS = 60_000;
const SHOW_TAB = 'claude-code-launcher.showOrchestra';

interface Running {
	child: ChildProcess;
	label: string;
	kind: OrchestraAction['kind'];
	jobId?: string;
	startedAt: number;
	log: string[];
	stopping: boolean;
}

interface Folder { root: string; name: string }

/** O `project.json` como a aba o mostra: o objeto, o erro de leitura, e se o arquivo existe (sem ele, o modelo inicial). */
interface ProjectRead { project: Record<string, unknown> | null; error: string | null; exists: boolean }

/** Fim de uma ação, para a notificação: o código de saída e se a pessoa parou. */
interface Finished { code: number | null; stopped: boolean; error?: string }

/**
 * Pastas locais do workspace, cada uma na raiz do seu repositório: é lá que a CLI grava `.orquestra/`, mesmo
 * quando a pasta aberta é uma subpasta do repositório.
 */
const localFolders = (): Folder[] => (vscode.workspace.workspaceFolders ?? [])
	.filter((folder) => folder.uri.scheme === 'file')
	.map((folder) => ({ root: repoRootOf(folder.uri.fsPath), name: folder.name || path.basename(folder.uri.fsPath) }))
	// Duas pastas do mesmo repositório são a mesma escolha: fica o nome da primeira.
	.filter((folder, index, all) => all.findIndex((other) => other.root === folder.root) === index);

/** Nome de um anexo na página: o caminho no repositório, ou o nome do arquivo de fora. */
function contextName(root: string, file: string): { name: string; outside: boolean } {
	const rel = path.relative(root, file);
	const outside = !rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);
	return { name: outside ? path.basename(file) : rel.split(path.sep).join('/'), outside };
}

/** Aba "Orquestrador" da view do launcher: pedido, plano, passos e PR, sempre pela CLI `orquestra`. */
export class OrchestraController implements vscode.Disposable {
	active = false;
	private folderIndex = 0;
	private jobs: JobView[] = [];
	private providers: ProvidersView | undefined;
	/** Modelos que o Codex lista para a conta (`~/.codex/models_cache.json`), para o seletor das configurações. */
	private codexModels: CodexModelView[] = [];
	/** Data de modificação do cache lido por último: sem mudança, ele não é lido de novo. */
	private codexModelsMtime = -1;
	private checkingProviders = false;
	private cli: CliCommand | undefined;
	private cliChecked = false;
	private running: Running | undefined;
	private lastError: string | undefined;
	/** Resultado do último "Planejar": a página só limpa o pedido digitado quando um job nasceu dele. */
	private planOutcome: { seq: number; created: boolean } | undefined;
	private planSeq = 0;
	/** Arquivos de contexto escolhidos para o próximo "Planejar", em caminho absoluto. A página só vê os nomes. */
	private contextFiles: string[] = [];
	private postTimer: NodeJS.Timeout | undefined;
	private jobsTimer: NodeJS.Timeout | undefined;
	private resumeTimer: NodeJS.Timeout | undefined;
	/** Retomadas automáticas já tentadas, por job e horário: uma cota que não voltou não vira laço. */
	private autoTried = new Set<string>();
	/** Uma varredura da retomada automática por vez: ela lê os jobs de cada pasta antes de decidir. */
	private autoResuming = false;
	private watchers: vscode.Disposable[] = [];
	/**
	 * Pastas do workspace já levadas à raiz do repositório. Achar a raiz sobe as pastas no disco, e `post` roda a cada
	 * linha do log de uma execução: a busca vale até as pastas mudarem ou a aba pedir uma atualização.
	 */
	private folderCache: Folder[] | undefined;
	/** O último `project.json` lido, pela identidade do arquivo: um redesenho só relê depois de uma mudança. */
	private projectCache: { file: string; mtimeMs: number; size: number; read: ProjectRead } | undefined;
	private postSequence = 0;
	private jobsSequence = 0;
	private disposed = false;
	private readonly output = vscode.window.createOutputChannel('Orquestra');

	constructor(private readonly context: vscode.ExtensionContext, private readonly postToView: (message: unknown) => void,
		private readonly viewVisible: () => boolean = () => true) {
		this.rewatch();
		context.subscriptions.push(this.output,
			vscode.workspace.onDidChangeWorkspaceFolders(() => this.foldersChanged()),
			vscode.workspace.onDidChangeConfiguration((event) => {
				if (event.affectsConfiguration(SETTING)) { this.cliChecked = false; this.providers = undefined; void this.refresh(true); }
				if (event.affectsConfiguration(AUTO_RESUME)) { this.schedulePost(0); }
			}));
		// Um relógio de meio minuto, não um timer até a hora: sobrevive a suspender e acordar a máquina.
		this.resumeTimer = setInterval(() => { void this.autoResume(); }, 30_000);
	}

	private autoResumeOn(): boolean {
		return vscode.workspace.getConfiguration().get<boolean>(AUTO_RESUME, true) !== false;
	}

	/**
	 * Retoma sozinho um job parado por cota quando a hora que a mensagem de limite deu passou. Uma vez por job e
	 * horário: se a cota ainda não voltou, a CLI grava o horário novo, e só ele agenda outra tentativa. Olha todas
	 * as pastas do workspace, não só a escolhida na aba: um job de outra pasta também espera a cota.
	 */
	private async autoResume(now = Date.now()): Promise<void> {
		if (this.disposed || this.running || this.autoResuming || !this.autoResumeOn()) { return; }
		this.autoResuming = true;
		try {
			const due = (j: JobView) => j.state === 'blocked_quota' && !!j.resumeAt
				&& Date.parse(j.resumeAt) + AUTO_RESUME_GRACE_MS <= now && !this.autoTried.has(`${j.id}@${j.resumeAt}`);
			for (const folder of this.folders()) {
				// Do disco também na pasta escolhida: `this.jobs` fica vazio até a aba ser aberta.
				const job = (await readJobs(folder.root)).find(due);
				if (!job?.resumeAt) { continue; }
				// A leitura acima é assíncrona: outra ação pode ter começado nesse meio tempo.
				if (this.disposed || this.running) { return; }
				this.autoTried.add(`${job.id}@${job.resumeAt}`);
				this.output.appendLine(t('[cota de volta: retomando {0} sozinho]', job.id));
				void vscode.window.showInformationMessage(t('Orquestrador: a cota voltou; retomando a tarefa "{0}".', job.request.split('\n')[0].slice(0, 80)));
				await this.run({ kind: 'resume', id: job.id, discard: false }, t('Retomando: a cota voltou…'), undefined, folder);
				return;
			}
		} finally {
			this.autoResuming = false;
		}
	}

	dispose(): void {
		this.disposed = true;
		clearTimeout(this.postTimer); clearTimeout(this.jobsTimer); clearInterval(this.resumeTimer);
		this.watchers.forEach((w) => w.dispose());
		// Fechar o editor não deixa um modelo editando sozinho.
		if (this.running) { stopProcess(this.running.child); }
	}

	/** Pastas locais do workspace, cada uma na raiz do seu repositório (ver `folderCache`). */
	private folders(): Folder[] {
		this.folderCache ??= localFolders();
		return this.folderCache;
	}

	private folder(): Folder | undefined {
		const folders = this.folders();
		return folders[Math.min(this.folderIndex, folders.length - 1)];
	}

	/** Outra pasta entrou ou saiu do workspace: a escolhida, se continua aberta, fica com os anexos e os jobs dela. */
	private foldersChanged(): void {
		const root = this.folder()?.root;
		this.folderCache = undefined;
		const index = this.folders().findIndex((folder) => folder.root === root);
		if (index >= 0) { this.folderIndex = index; } else { this.selectFolder(0); }
		this.rewatch();
		this.refreshJobs(0);
	}

	private selectFolder(index: number): void {
		this.folderIndex = index;
		this.postSequence++;
		this.jobsSequence++;
		this.contextFiles = [];
		this.jobs = [];
		this.providers = undefined;
	}

	/** Lê o `project.json` só quando a identidade dele mudou; sem mudança, o redesenho usa a leitura anterior. */
	private async readProject(root: string): Promise<ProjectRead> {
		const file = path.join(root, '.orquestra', 'project.json');
		let stat: fs.Stats | undefined;
		try { stat = await fs.promises.stat(file); } catch { /* sem project.json: a aba mostra o modelo inicial */ }
		const cached = this.projectCache;
		if (cached && cached.file === file && cached.mtimeMs === (stat?.mtimeMs ?? -1) && cached.size === (stat?.size ?? -1)) { return cached.read; }
		let read: ProjectRead;
		try {
			const project = JSON.parse(stat ? await fs.promises.readFile(file, 'utf8') : projectTemplate(undefined)) as unknown;
			if (!project || typeof project !== 'object' || Array.isArray(project)) { throw new Error('project.json must be an object'); }
			read = { project: project as Record<string, unknown>, error: null, exists: !!stat };
		} catch (error) {
			read = { project: null, error: error instanceof Error ? error.message : String(error), exists: !!stat };
		}
		this.projectCache = { file, mtimeMs: stat?.mtimeMs ?? -1, size: stat?.size ?? -1, read };
		return read;
	}

	/** Jobs e `project.json` mudam pela CLI: o watcher redesenha sem precisar perguntar a ela. */
	private rewatch(): void {
		this.watchers.forEach((w) => w.dispose());
		this.watchers = this.folders().map((folder) => {
			const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(folder.root), '.orquestra/{project.json,jobs/*.json}'));
			const changed = () => this.refreshJobs();
			w.onDidCreate(changed); w.onDidChange(changed); w.onDidDelete(changed);
			return w;
		});
	}

	private async findCli(): Promise<CliCommand | undefined> {
		if (this.cliChecked) { return this.cli; }
		const env = process.env as Record<string, string | undefined>;
		const [onPath, node] = await Promise.all([
			findExecutable('orquestra', { env, platform: process.platform }),
			findExecutable('node', { env, platform: process.platform }),
		]);
		this.cli = resolveCli({
			setting: vscode.workspace.getConfiguration().inspect<string>(SETTING)?.globalValue,
			extensionPath: this.context.extensionPath, onPath, node, fallbackNode: process.execPath, platform: process.platform,
		});
		this.cliChecked = true;
		return this.cli;
	}

	/** `providers --json`: confere claude, codex e gh sem chamar modelo. Leva um ou dois segundos. */
	private async checkProviders(): Promise<void> {
		const folder = this.folder();
		const cli = await this.findCli();
		if (!folder || !cli || this.checkingProviders) { return; }
		this.checkingProviders = true;
		this.schedulePost(0);
		let stale = false;
		try {
			const { stdout, stderr } = await this.capture(cli, actionArgs({ kind: 'providers' }), folder.root);
			// A pasta mudou durante a checagem: o resultado é da outra, e a checagem recomeça para esta.
			stale = this.folder()?.root !== folder.root;
			if (!stale) {
				this.providers = parseProviders(stdout);
				// Sem resposta (project.json inválido, pasta fora de um repositório): o motivo aparece na aba.
				if (!this.providers) { this.lastError = cliError(stderr) ?? t('A conferência dos modelos falhou; veja o canal Orquestra.'); }
			}
		} finally {
			this.checkingProviders = false;
			this.schedulePost(0);
		}
		if (stale) { void this.checkProviders(); }
	}

	/** Roda a CLI até o fim e devolve a saída. Para consultas curtas (providers, status). */
	private capture(cli: CliCommand, args: string[], cwd: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
		return new Promise((resolve) => {
			const child = spawn(cli.file, [...cli.prefix, ...args], { cwd, env: this.env(cli), windowsHide: true, shell: false });
			let stdout = '', stderr = '';
			// Um caractere de vários bytes pode chegar partido entre dois pedaços.
			const out = new StringDecoder('utf8'), err = new StringDecoder('utf8');
			child.stdout?.on('data', (b: Buffer) => { stdout += out.write(b); });
			child.stderr?.on('data', (b: Buffer) => { stderr += err.write(b); });
			child.stdin?.end();
			// `providers` sonda três vezes cada CLI (até 30 s cada) e depois o gh: o teto cobre o pior caso.
			const timer = setTimeout(() => stopProcess(child), 150_000);
			child.on('error', (error) => { clearTimeout(timer); resolve({ code: null, stdout, stderr: `${stderr}\norquestra: ${error.message}` }); });
			child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
		});
	}

	private env(cli: CliCommand): NodeJS.ProcessEnv {
		const env: NodeJS.ProcessEnv = { ...process.env };
		if (cli.electronAsNode) { env.ELECTRON_RUN_AS_NODE = '1'; } else { delete env.ELECTRON_RUN_AS_NODE; }
		return env;
	}

	/** Uma ação longa por vez: o log vai para a aba e para o canal "Orquestra". Resolve quando a CLI sai. */
	private async start(action: OrchestraAction, label: string, input?: string, folder = this.folder()): Promise<Finished | undefined> {
		const cli = await this.findCli();
		if (this.running || !folder || !cli) { return undefined; }
		const args = actionArgs(action);
		this.lastError = undefined;
		this.output.appendLine(`\n$ orquestra ${args.join(' ')}   (${folder.root})`);
		const child = spawn(cli.file, [...cli.prefix, ...args], { cwd: folder.root, env: this.env(cli), windowsHide: true, shell: false });
		const running: Running = { child, label, kind: action.kind, jobId: 'id' in action ? action.id : undefined, startedAt: Date.now(), log: [], stopping: false };
		this.running = running;
		this.schedulePost(0);
		let stderr = '';
		// Uma linha pode chegar partida entre dois pedaços: o resto fica guardado até o fim dela, por fluxo.
		const partial = { out: '', err: '' };
		const onText = (text: string, isErr: boolean, final = false) => {
			if (isErr) { stderr = (stderr + text).slice(-20_000); }
			this.output.append(text);
			const key = isErr ? 'err' : 'out';
			const lines = (partial[key] + text).split(/\r?\n/);
			partial[key] = final ? '' : lines.pop() ?? '';
			for (const line of lines) {
				if (line.trim()) { running.log.push(line.slice(0, 400)); }
			}
			running.log.splice(0, Math.max(0, running.log.length - 200));
			this.schedulePost();
		};
		const out = new StringDecoder('utf8'), err = new StringDecoder('utf8');
		child.stdout?.on('data', (b: Buffer) => onText(out.write(b), false));
		child.stderr?.on('data', (b: Buffer) => onText(err.write(b), true));
		child.stdin?.on('error', () => { /* a CLI pode sair antes de ler */ });
		child.stdin?.end(input ?? '');
		return new Promise<Finished>((resolve) => {
			let done = false;
			const finish = (code: number | null, spawnError?: string) => {
				if (done) { return; }
				done = true;
				this.running = undefined;
				// Parada à força (taskkill /F no Windows): a CLI não apagou os próprios locks, e eles citam um pid morto.
				if (running.stopping && child.pid) {
					for (const file of locksOwnedBy(folder.root, child.pid)) { try { fs.unlinkSync(file); } catch { /* já saiu */ } }
				}
				const message = spawnError ?? cliError(stderr);
				if (message && !running.stopping) {
					this.lastError = message;
					void vscode.window.showErrorMessage(t('Orquestrador: {0}', message));
				}
				this.output.appendLine(running.stopping ? t('[parado]') : t('[saiu com código {0}]', String(code)));
				this.refreshJobs(0);
				resolve({ code, stopped: running.stopping, error: message });
			};
			child.on('error', (error) => finish(null, error.message));
			child.on('close', (code) => {
				// O que sobrou sem quebra de linha no fim de cada fluxo também vai para o log.
				onText(out.end(), false, true);
				onText(err.end(), true, true);
				finish(code);
			});
		});
	}

	/**
	 * Roda uma ação longa e, no fim, avisa o resultado com uma notificação: um job de vários minutos
	 * termina enquanto a pessoa está em outra coisa. Erro da CLI já virou notificação de erro em `start`.
	 */
	private async run(action: OrchestraAction & { id: string }, label: string, input?: string, folder = this.folder()): Promise<void> {
		// A pasta da ação, não a escolhida no fim: as pastas do workspace podem mudar durante uma execução longa.
		const finished = await this.start(action, label, input, folder);
		if (!finished || finished.stopped || finished.error) { return; }
		const jobs = folder ? await readJobs(folder.root) : [];
		// A lista da aba é da pasta escolhida agora; a da ação só serve para achar o job do aviso.
		if (folder && folder.root === this.folder()?.root) { this.jobs = jobs; this.schedulePost(0); }
		const job = jobs.find((j) => j.id === action.id);
		if (job) { void this.notify(job); }
	}

	private async notify(job: JobView): Promise<void> {
		// Plano pronto ou perguntas do planner: só avisa quem não está olhando a aba. O resto leva minutos e sempre avisa.
		if (!job.planConfirmed && this.active && this.viewVisible()) { return; }
		const open = t('Abrir a aba');
		let choice: string | undefined;
		if (job.state === 'pr_open' && job.prUrl) {
			const view = t('Ver PR');
			choice = await vscode.window.showInformationMessage(t('Orquestrador: PR aberto para {0}.', job.branch), view, open);
			if (choice === view) { await vscode.env.openExternal(vscode.Uri.parse(job.prUrl, true)); return; }
		} else if (job.state === 'passed') {
			choice = job.prError
				? await vscode.window.showWarningMessage(t('Orquestrador: o teste passou, mas o PR não abriu: {0}', job.prError), open)
				: await vscode.window.showInformationMessage(t('Orquestrador: o teste passou. O branch {0} está pronto.', job.branch), open);
		} else if (job.state === 'needs_human' || job.state === 'blocked_quota' || job.state === 'blocked_test') {
			choice = await vscode.window.showWarningMessage(t('Orquestrador: {0}', stopHint(job) ?? job.reason ?? t('a tarefa parou.')), open);
		} else if (job.state === 'planning' && job.goal !== undefined) {
			choice = await vscode.window.showInformationMessage(t('Orquestrador: o plano está pronto para revisar.'), open);
		}
		if (choice === open) {
			// Mostra a view do launcher antes de trocar a aba: recolhida ou atrás de outra, a troca não apareceria.
			try { await vscode.commands.executeCommand('claude-code-launcher.home.focus'); } catch { /* view sem foco */ }
			await vscode.commands.executeCommand(SHOW_TAB);
		}
	}

	/** Agrupa as atualizações: o log chega linha a linha. */
	private schedulePost(delay = 200): void {
		if (this.disposed) { return; }
		clearTimeout(this.postTimer);
		this.postTimer = setTimeout(() => { void this.post(); }, delay);
	}

	refreshJobs(delay = 300): void {
		if (this.disposed) { return; }
		clearTimeout(this.jobsTimer);
		this.jobsTimer = setTimeout(() => { void this.readFolderJobs().then((current) => { if (current) this.schedulePost(0); }); }, delay);
	}

	private async readFolderJobs(): Promise<boolean> {
		const sequence = ++this.jobsSequence;
		const root = this.folder()?.root;
		const jobs = root ? await readJobs(root) : [];
		if (this.disposed || sequence !== this.jobsSequence || root !== this.folder()?.root) return false;
		this.jobs = jobs;
		return true;
	}

	/**
	 * Relê a lista de modelos do Codex quando o cache dele mudou. O Codex renova esse arquivo sozinho; a extensão
	 * só lê. Um arquivo enorme ali não é o cache dele.
	 */
	private async loadCodexModels(): Promise<void> {
		const file = path.join(codexHome(process.env, os.homedir()), 'models_cache.json');
		try {
			const stat = await fs.promises.stat(file);
			if (stat.mtimeMs === this.codexModelsMtime) { return; }
			this.codexModelsMtime = stat.mtimeMs;
			this.codexModels = stat.size > 8 * 1024 * 1024 ? [] : parseCodexModels(await fs.promises.readFile(file, 'utf8'));
		} catch {
			this.codexModelsMtime = -1;
			this.codexModels = [];
		}
	}

	/** Atualiza tudo. `providers` refaz a checagem dos CLIs (mais lenta). */
	async refresh(providers = false): Promise<void> {
		// Uma CLI que faltava pode ter aparecido (npm run compile, npm link): procura de novo.
		if (!this.cli) { this.cliChecked = false; }
		// Um `git init` desde a última vez muda a raiz de uma pasta.
		this.folderCache = undefined;
		if (!(await this.readFolderJobs())) return;
		await this.loadCodexModels();
		await this.post();
		if (providers || (!this.providers && !this.checkingProviders)) { void this.checkProviders(); }
	}

	/** Modelos prontos agora. Antes da primeira checagem, os dois contam: o botão aparece e a CLI decide. */
	private readyProviders(): string[] {
		return this.providers ? this.providers.providers.filter((p) => p.ok).map((p) => p.id) : [...PROVIDERS];
	}

	async post(): Promise<void> {
		if (this.disposed) { return; }
		const sequence = ++this.postSequence;
		const folders = this.folders();
		const folder = this.folder();
		const cli = await this.findCli();
		// `post` roda a cada linha de log de uma execução: nada aqui bloqueia o Extension Host lendo o disco.
		const read = folder ? await this.readProject(folder.root) : undefined;
		if (this.disposed || sequence !== this.postSequence || folder?.root !== this.folder()?.root) { return; }
		// Depois das esperas: o que vai para a página é o estado de agora.
		const running = this.running;
		const ready = this.readyProviders();
		const project = read?.project ?? null;
		const projectError = read?.error ?? null;
		this.postToView({
			type: 'orchestra',
			folders: folders.map((f) => f.name),
			folderIndex: folders.length ? Math.min(this.folderIndex, folders.length - 1) : 0,
			projectKey: folder?.root,
			hasFolder: !!folder,
			hasProject: read?.exists ?? false,
			project: project ? {
				models: project.models && typeof project.models === 'object' ? project.models : {},
				defaultProvider: project.defaultProvider === 'codex' ? 'codex' : 'claude',
				modelTimeoutSec: project.modelTimeoutSec ?? 1800,
				maxRepairCycles: project.maxRepairCycles ?? 2,
				review: project.review === true,
				worktree: project.worktree === true,
			} : null,
			projectError,
			cli: cli ? { found: true, source: cli.source } : { found: false },
			providers: this.providers ? { ...this.providers, defaultProvider: project?.defaultProvider === 'codex' ? 'codex' : 'claude' } : null,
			checkingProviders: this.checkingProviders,
			running: running ? { label: running.label, kind: running.kind, jobId: running.jobId, startedAt: running.startedAt, log: running.log.slice(-LOG_LINES), stopping: running.stopping } : null,
			lastError: this.lastError ?? null,
			planOutcome: this.planOutcome ?? null,
			contextFiles: folder ? this.contextFiles.map((file) => contextName(folder.root, file)) : [],
			codexModels: this.codexModels,
			autoResume: this.autoResumeOn(),
			// A saída do teste só serve ao contexto do chat, montado aqui: não vai para a página.
			jobs: this.jobs.map((job) => {
				const { lastTest, ...rest } = job;
				return {
					...rest,
					lastTest: lastTest ? { passed: lastTest.passed, command: lastTest.command, exitCode: lastTest.exitCode, timedOut: lastTest.timedOut, durationMs: lastTest.durationMs } : undefined,
					actions: jobActions(job, ready),
					hint: stopHint(job) ?? null,
					repairChecks: job.flaggedRepairs.map(flaggedRepairText),
					other: otherProviderOf(job) ?? null,
					turnCeiling: atTurnCeiling(job),
				};
			}),
		});
	}

	private job(id: string | undefined): JobView | undefined {
		return validJobId(id) ? this.jobs.find((j) => j.id === id) : undefined;
	}

	private async confirm(message: string, detail: string, action: string): Promise<boolean> {
		return (await vscode.window.showWarningMessage(message, { modal: true, detail }, action)) === action;
	}

	/** Planeja e conta à página se um job nasceu do pedido: sem job (árvore suja, lock, CLI ausente), o texto continua lá. */
	private async plan(provider: OrchestraProvider | 'team' | undefined, text: string): Promise<void> {
		const folder = this.folder();
		const before = new Set(this.jobs.map((j) => j.id));
		const context = [...this.contextFiles];
		const finished = await this.start({ kind: 'plan', provider, context }, t('Planejando…'), text);
		if (!finished) { return; }
		const jobs = folder ? await readJobs(folder.root) : [];
		if (folder && folder.root === this.folder()?.root) { this.jobs = jobs; }
		const created = jobs.find((j) => !before.has(j.id));
		// Os anexos foram com o job; os escolhidos durante o planejamento ficam para o próximo pedido.
		if (created) { this.contextFiles = this.contextFiles.filter((file) => !context.includes(file)); }
		this.planOutcome = { seq: ++this.planSeq, created: !!created };
		this.schedulePost(0);
		if (created && !finished.stopped && !finished.error) { void this.notify(created); }
	}

	/** `command` já passou pela lista da view. `id` só vale se for de um job listado; `text` é o pedido ou a resposta. */
	async handle(command: string, id?: string, key?: string, text?: string): Promise<void> {
		const job = this.job(id);
		try {
			switch (command) {
				case 'orchestra.refresh': await this.refresh(key === 'providers'); return;
				case 'orchestra.folder': {
					const index = Number(key);
					if (Number.isInteger(index) && index >= 0 && index < this.folders().length) {
						if (index !== this.folderIndex) this.selectFolder(index);
						await this.refresh(true);
					}
					return;
				}
				case 'orchestra.plan': {
					if (!validRequest(text) || this.running) { return; }
					const provider = PROVIDERS.includes(key as OrchestraProvider) ? key as OrchestraProvider : undefined;
					// O texto do pedido vai pelo stdin: nada dele chega à linha de comando.
					void this.plan(key === 'team' ? 'team' : provider, text);
					return;
				}
				case 'orchestra.replan': if (job && !job.planConfirmed && validRequest(text)) {
					void this.run({ kind: 'replan', id: job.id }, job.reasonCode === 'questions' ? t('Planejando com as respostas…') : t('Refazendo o plano…'), text);
				} return;
				case 'orchestra.confirm': if (job && !job.planConfirmed) {
					// Caixa desmarcada num job que já pediu PR (`run --pr`, uma confirmação recusada): a CLI esquece o pedido.
					void this.run({ kind: 'confirm', id: job.id, pr: key === 'pr', dropPr: key === 'nopr' && job.wantPr }, t('Executando o plano…'));
				} return;
				case 'orchestra.resume': if (job) { void this.run({ kind: 'resume', id: job.id, discard: false }, t('Retomando…')); } return;
				case 'orchestra.discard': if (job && await this.confirm(t('Descartar as mudanças não commitadas e retomar?'),
					t('Volta a árvore ao último commit do branch {0}. O que um passo interrompido deixou pela metade é apagado (com uma cópia em .orquestra/jobs); os passos já commitados ficam.', job.branch), t('Descartar e retomar'))) {
					void this.run({ kind: 'resume', id: job.id, discard: true }, t('Retomando…'));
				} return;
				case 'orchestra.skip': {
					const step = job?.steps.find((s) => s.id === key);
					if (!job || !step || !validStepId(step.id) || step.status === 'done') { return; }
					if (!job.planConfirmed) {
						// Antes da confirmação, tirar um passo só muda o plano: nada a perguntar.
						void this.start({ kind: 'skip', id: job.id, step: step.id }, t('Tirando o passo do plano…'));
					} else if (await this.confirm(t('Pular o passo {0} e retomar?', step.id),
						t('"{0}" não vai rodar. Os passos seguintes continuam, e o teste do projeto diz se o resultado fecha.', step.title), t('Pular e retomar'))) {
						void this.run({ kind: 'resume', id: job.id, discard: false, skip: step.id }, t('Retomando…'));
					}
					return;
				}
				case 'orchestra.switch': {
					const other = job && otherProviderOf(job);
					if (job && other) { void this.run({ kind: 'resume', id: job.id, discard: false, provider: other }, t('Retomando com {0}…', other)); }
					return;
				}
				case 'orchestra.pr': if (job && await this.confirm(t('Enviar o branch e abrir o pull request?'),
					t('O branch {0} vai para o remoto do projeto (git push, sem forçar) e o gh abre um PR para {1} com o seu login.', job.branch, job.prBase ?? job.baseBranch)
					+ (job.flaggedRepairs.length ? ' ' + t('Os reparos marcados para conferir vão listados no PR.') : ''), t('Enviar e abrir PR'))) {
					void this.run({ kind: 'pr', id: job.id }, t('Abrindo o pull request…'));
				} return;
				case 'orchestra.drop': if (job && !job.planConfirmed && await this.confirm(t('Descartar este plano?'),
					t('Nada foi editado e nenhum branch foi criado. O job sai da lista.'), t('Descartar plano'))) {
					void this.start({ kind: 'drop', id: job.id }, t('Descartando…'));
				} return;
				case 'orchestra.archive': if (job && await this.confirm(t('Arquivar esta tarefa?'),
					t('Ela sai da lista e vai para .orquestra/jobs/archive. O branch {0} fica como está.', job.branch)
					+ (job.worktree ? ' ' + t('A worktree da tarefa é apagada; o que ela tiver sem commit é copiado antes para o arquivo da tarefa, exceto arquivos da deny list e arquivos grandes.') : ''),
					t('Arquivar'))) {
					void this.start({ kind: 'archive', id: job.id }, t('Arquivando…'));
				} return;
				case 'orchestra.stop': if (this.running && !this.running.stopping) {
					this.running.stopping = true;
					stopProcess(this.running.child);
					this.schedulePost(0);
				} return;
				case 'orchestra.openPr': if (job?.prUrl) { await vscode.env.openExternal(vscode.Uri.parse(job.prUrl, true)); } return;
				case 'orchestra.openWorktree': if (job?.worktree && fs.existsSync(job.worktree)) {
					await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(job.worktree), { forceNewWindow: true });
				} return;
				case 'orchestra.chat': if (job) { await this.continueInChat(job); } return;
				case 'orchestra.diff': {
					const folder = this.folder();
					const cli = await this.findCli();
					if (!job || !folder || !cli) return;
					const result = await this.capture(cli, actionArgs({ kind: 'diff', id: job.id }), folder.root);
					if (result.code !== 0) throw new Error(cliError(result.stderr) ?? result.stderr.trim());
					const doc = await vscode.workspace.openTextDocument({ language: 'diff', content: result.stdout });
					await vscode.window.showTextDocument(doc, { preview: true });
					return;
				}
				case 'orchestra.details': {
					const folder = this.folder();
					const cli = await this.findCli();
					if (job && folder && cli) {
						const r = await this.capture(cli, actionArgs({ kind: 'status', id: job.id }), folder.root);
						this.output.appendLine(`\n${r.stdout.trimEnd() || r.stderr.trimEnd()}`);
					}
					this.output.show(true);
					return;
				}
				case 'orchestra.attach': await this.attach(); return;
				case 'orchestra.detach': {
					const index = Number(key);
					if (Number.isInteger(index) && index >= 0 && index < this.contextFiles.length) { this.contextFiles.splice(index, 1); this.schedulePost(0); }
					return;
				}
				case 'orchestra.log': this.output.show(true); return;
				case 'orchestra.createProject': if (!this.running) { await this.createProject(); } return;
				case 'orchestra.saveProject': if (!this.running && text && key && key === this.folder()?.root) { await this.saveProject(text); } return;
				case 'orchestra.settings': await vscode.commands.executeCommand('workbench.action.openSettings', SETTING); return;
			}
		} catch (error) {
			void vscode.window.showErrorMessage(t('Orquestrador: {0}', error instanceof Error ? error.message : String(error)));
		}
	}

	/**
	 * Escolhe arquivos de contexto para o próximo pedido. A CLI confere cada um ao planejar (deny list, texto,
	 * tamanho); aqui só não entram repetidos nem passam do teto.
	 */
	private async attach(): Promise<void> {
		const folder = this.folder();
		if (!folder) { return; }
		const picked = await vscode.window.showOpenDialog({
			canSelectMany: true, canSelectFiles: true, canSelectFolders: false,
			defaultUri: vscode.Uri.file(folder.root), openLabel: t('Anexar'), title: t('Arquivos de contexto para o pedido'),
		});
		if (!picked?.length) { return; }
		const files = picked.filter((uri) => uri.scheme === 'file').map((uri) => uri.fsPath);
		const next = [...new Set([...this.contextFiles, ...files])];
		if (next.length > MAX_CONTEXT_FILES) {
			void vscode.window.showWarningMessage(t('Orquestrador: no máximo {0} arquivos de contexto por pedido.', String(MAX_CONTEXT_FILES)));
		}
		this.contextFiles = next.slice(0, MAX_CONTEXT_FILES);
		this.schedulePost(0);
	}

	/**
	 * Copia o contexto da tarefa e abre uma conversa no chat padrão, para a pessoa terminar com ele o
	 * que o orquestrador não conseguiu. O texto não é enviado sozinho: a pessoa cola e revisa antes.
	 */
	private async continueInChat(job: JobView): Promise<void> {
		await vscode.env.clipboard.writeText(chatContext(job));
		try {
			await vscode.commands.executeCommand('claude-code-launcher.newTab');
		} catch { /* sem a extensão de chat, o texto continua na área de transferência */ }
		void vscode.window.showInformationMessage(t('O contexto da tarefa foi copiado. Cole na conversa nova (Ctrl+V) e revise antes de enviar.'));
	}

	/** Cria `.orquestra/project.json` com um modelo e abre para a pessoa ajustar o teste. Nunca sobrescreve. */
	private async createProject(): Promise<void> {
		const folder = this.folder();
		if (!folder) { return; }
		const file = path.join(folder.root, '.orquestra', 'project.json');
		if (!fs.existsSync(file)) {
			let pkg: string | undefined;
			try { pkg = await fs.promises.readFile(path.join(folder.root, 'package.json'), 'utf8'); } catch { /* sem package.json */ }
			await fs.promises.mkdir(path.dirname(file), { recursive: true });
			await fs.promises.writeFile(file, projectTemplate(pkg), { flag: 'wx' });
		}
		await vscode.window.showTextDocument(vscode.Uri.file(file));
		this.projectCache = undefined;
		this.schedulePost(0);
	}

	/** Atualiza apenas as opções expostas na aba; preserva teste, branch, regras e opções de PR. */
	private async saveProject(text: string): Promise<void> {
		const folder = this.folder();
		if (!folder) { return; }
		const input = JSON.parse(text) as Record<string, unknown>;
		if (!input || typeof input !== 'object' || Array.isArray(input)) { throw new Error('Invalid project settings'); }
		const models = input.models as Record<string, unknown>;
		if (!models || typeof models !== 'object' || Array.isArray(models)) { throw new Error('Invalid models'); }
		const routes = ['plan', 'cheap', 'full', 'repair', 'review'];
		const modelName = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;
		const chosen: Record<string, Record<string, string>> = {};
		for (const provider of ['claude', 'codex']) {
			const byRoute = models[provider] as Record<string, unknown>;
			if (!byRoute || typeof byRoute !== 'object' || Array.isArray(byRoute)) { throw new Error(`Invalid ${provider} models`); }
			chosen[provider] = {};
			for (const route of routes) {
				const value = byRoute[route];
				if (typeof value !== 'string' || (value && !modelName.test(value))) { throw new Error(`Invalid ${provider} model for ${route}`); }
				if (value) { chosen[provider][route] = value; }
			}
		}
		if (!['claude', 'codex'].includes(input.defaultProvider as string)) { throw new Error('Invalid default provider'); }
		if (!Number.isInteger(input.modelTimeoutSec) || (input.modelTimeoutSec as number) < 1 || (input.modelTimeoutSec as number) > 86400) { throw new Error('Invalid model timeout'); }
		if (!Number.isInteger(input.maxRepairCycles) || (input.maxRepairCycles as number) < 0 || (input.maxRepairCycles as number) > 2) { throw new Error('Invalid repair cycles'); }
		const file = path.join(folder.root, '.orquestra', 'project.json');
		const original = fs.existsSync(file) ? JSON.parse(await fs.promises.readFile(file, 'utf8')) as Record<string, unknown> : JSON.parse(projectTemplate(undefined)) as Record<string, unknown>;
		if (!original || typeof original !== 'object' || Array.isArray(original)) { throw new Error('project.json must be an object'); }
		const existingModels = original.models && typeof original.models === 'object' && !Array.isArray(original.models) ? original.models as Record<string, unknown> : {};
		const nextModels = { ...existingModels };
		for (const [provider, byRoute] of Object.entries(chosen)) {
			if (Object.keys(byRoute).length) { nextModels[provider] = byRoute; } else { delete nextModels[provider]; }
		}
		// As duas chaves são opcionais na mensagem: uma página antiga não as manda, e o arquivo fica como estava.
		for (const key of ['review', 'worktree']) {
			if (input[key] !== undefined && typeof input[key] !== 'boolean') { throw new Error(`Invalid ${key}`); }
		}
		const flags = Object.fromEntries(['review', 'worktree'].filter((key) => input[key] !== undefined).map((key) => [key, input[key]]));
		const next = { ...original, defaultProvider: input.defaultProvider, modelTimeoutSec: input.modelTimeoutSec,
			maxRepairCycles: input.maxRepairCycles, ...flags, models: nextModels };
		await fs.promises.mkdir(path.dirname(file), { recursive: true });
		await fs.promises.writeFile(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
		this.projectCache = undefined;
		this.schedulePost(0);
	}
}
