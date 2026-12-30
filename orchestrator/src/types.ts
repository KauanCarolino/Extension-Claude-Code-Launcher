// Contrato do orquestrador: esquema da tarefa, do projeto e a interface única dos modelos.
// A memória da tarefa é o arquivo do job mais o branch; a conversa do modelo não entra aqui.

export type ProviderId = 'claude' | 'codex';

export const PROVIDER_IDS: readonly ProviderId[] = ['claude', 'codex'];

export type JobState =
	| 'planning'
	| 'running'
	| 'blocked_quota'
	| 'blocked_test'
	| 'needs_human'
	// Teste verde sem `--pr`: a tarefa terminou, mas nenhum PR foi aberto.
	| 'passed'
	| 'pr_open';

/** `skipped`: a pessoa tirou o passo do caminho depois de confirmar o plano. Ele nunca roda. */
export type StepStatus = 'pending' | 'running' | 'done' | 'skipped';

export type Risk = 'low' | 'medium' | 'high';

/**
 * Por que a tarefa parou. A aba do editor traduz o código e oferece a ação que resolve;
 * `reason` continua com o detalhe, em inglês, para o terminal e o `status`.
 */
export type ReasonCode =
	| 'questions'
	| 'planner_invalid'
	| 'planner_failed'
	| 'planner_edited'
	| 'review_edited'
	| 'no_provider'
	| 'quota'
	| 'max_turns'
	| 'no_change'
	| 'outside_files'
	| 'denied_files'
	| 'git_touched'
	| 'check_failed'
	| 'worker_failed'
	| 'foreign_commit'
	| 'checkout_changed'
	| 'branch_missing'
	| 'test_failed'
	| 'test_dirty'
	| 'setup_failed';

export interface PlanStep {
	id: string;
	title: string;
	/** O que o passo pode criar, editar ou apagar. Lista vazia: qualquer arquivo fora da deny list. */
	files: string[];
	/** Referências que o worker lê para entender o passo, sem poder editar. */
	context?: string[];
	doneWhen: string;
	confidence: number;
	risk: Risk;
}

export interface Plan {
	goal: string;
	steps: PlanStep[];
}

export interface Step extends PlanStep {
	status: StepStatus;
	/** Modelo que tentou o passo por último; falha de tarefa fica nele. */
	provider?: ProviderId;
	/** Commit do orquestrador que fechou o passo. */
	commit?: string;
	/** Falhas de tarefa (não de cota) desde a última retomada. */
	attempts: number;
	/** O que o worker disse ter mudado, na linha final da resposta. */
	summary?: string;
	/** Turnos que a última chamada usou, quando o CLI informa. */
	turns?: number;
	/** Por que a última tentativa falhou: volta ao worker na tentativa seguinte, também depois de retomar. */
	lastFailure?: string;
	/** Vezes que o passo bateu no teto de turnos. Cada uma dobra o teto da tentativa seguinte, até `MAX_TURNS`. */
	turnLimitHits?: number;
	/** Modelo da última chamada: o do `project.json` ou o que o CLI informou. */
	model?: string;
	/** Caminho e teto de turnos previstos quando o plano foi feito, para a pessoa ver antes de confirmar. */
	route?: { path: RoutePath; maxTurns: number; ceiling?: number };
}

export interface QuotaBlock {
	at: string;
	reason: string;
	/** Quando a cota volta, se a mensagem de limite disse. A aba e `resume --wait` retomam nessa hora. */
	resetsAt?: string;
}

export interface TestRecord {
	command: string;
	exitCode: number | null;
	timedOut: boolean;
	passed: boolean;
	durationMs: number;
	at: string;
	/** Últimas linhas da saída, que vão para o pacote de reparo. */
	tail: string;
	/** Testes que falharam, lidos da saída inteira quando o runner é conhecido: dão nome ao commit de reparo. */
	failures?: string[];
	/** Commit testado: o PR só sai se o branch ainda estiver nele. */
	sha?: string;
}

/** Teste rodado no commit base, antes de qualquer edição. Só informa: não impede confirmar o plano. */
export interface BaselineTest extends TestRecord {
	/** Arquivos que o próprio teste deixou na árvore: sem `.gitignore` para eles, um reparo os commitaria. */
	leftovers?: string[];
}

export interface JobEvent {
	at: string;
	state: JobState;
	note?: string;
}

/** Uma fala da conversa sobre o plano: as perguntas do planner e as respostas ou pedidos de ajuste da pessoa. */
export interface DialogEntry {
	from: 'planner' | 'person';
	text: string;
	at: string;
}

/**
 * Arquivo anexado ao pedido. Sem `text` ou `image`: caminho relativo ao repositório, que o planner lê.
 * Com `text` ou `image`: arquivo externo capturado ao anexar e enviado ao planner.
 */
export interface Attachment {
	path: string;
	text?: string;
	/** Imagem externa capturada ao anexar; não depende do arquivo original ao retomar. */
	image?: { mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string };
}

export interface Job {
	version: 1;
	id: string;
	slug: string;
	request: string;
	/** Arquivos de contexto do pedido (`--context`). */
	attachments?: Attachment[];
	createdAt: string;
	updatedAt: string;
	state: JobState;
	/** Motivo do estado atual quando ele para a tarefa. */
	reason?: string;
	/** Código do motivo, junto com `reason`. */
	reasonCode?: ReasonCode;
	/** Passo a que o motivo se refere, quando há um. */
	reasonStep?: string;
	branch: string;
	baseBranch: string;
	baseCommit: string;
	/** Branch em que a pessoa estava ao criar a tarefa. Ausente quando o HEAD estava solto. */
	startBranch?: string;
	/** Para onde o PR vai: `baseBranch` quando a base da tarefa já está nele, senão o branch de origem. */
	prBase?: string;
	preferredProvider: ProviderId;
	/** Presente só no fluxo em equipe. Planejamento e execução têm preferências independentes. */
	teamPlanner?: ProviderId;
	plan?: Plan;
	planConfirmed: boolean;
	planAttempts: number;
	/** Modelo que planejou por último: "tentar com o outro" depois de um planner que falhou sai dele. */
	plannerProvider?: ProviderId;
	/** Vezes que o planner ficou sem turnos: a tentativa seguinte, também depois de retomar, tem o dobro. */
	planTurnLimitHits?: number;
	/** O mesmo para os reparos. */
	repairTurnLimitHits?: number;
	/** Perguntas do planner ainda sem resposta: a tarefa espera a pessoa antes de planejar. */
	questions?: string[];
	/** Conversa sobre o plano, na ordem. Volta inteira ao planner a cada novo plano. */
	dialog?: DialogEntry[];
	/** Último plano que a pessoa pediu para mudar: o planner parte dele. */
	previousPlan?: Plan;
	steps: Step[];
	repairCycles: number;
	/** Modelos que encheram a cota nesta execução; `resume` limpa e tenta de novo. */
	quota: Partial<Record<ProviderId, QuotaBlock>>;
	timing: {
		modelMs: Partial<Record<ProviderId, number>>;
		/** Tempo do teste do projeto: o da base e os rodados depois dos passos. */
		testMs: number;
		/** Tempo parado em `blocked_quota`, fora do tempo de modelo. */
		quotaWaitMs: number;
		quotaSince?: string;
		endedAt?: string;
	};
	budget: {
		/** Estimativa local de tokens de entrada; não é a fatura da assinatura. */
		inputTokensEstimate: number;
		calls: number;
		/** O que o CLI disse ter usado, incluindo cache. Também não é a fatura. */
		reportedInputTokens?: number;
		reportedOutputTokens?: number;
		/** Parte do uso informado que foi para chamadas descartadas: tentativas que falharam, cota e plano inválido. */
		discardedInputTokens?: number;
		discardedOutputTokens?: number;
	};
	lastTest?: TestRecord;
	baselineTest?: BaselineTest;
	/** O que o git ignorava na worktree depois do `setup` ou do último teste; o que passar disso é da pessoa. */
	ignored?: string[];
	/** A calibração só conta a primeira rodada de teste de cada tarefa. */
	calibrationRecorded: boolean;
	/** Pedido com `--pr`: depois do teste verde, o orquestrador envia o branch e abre o PR. */
	wantPr?: boolean;
	/**
	 * Reparos commitados que pedem uma pessoa antes do merge: só apagam linhas, ou mexem em arquivos de teste ou de
	 * tradução. O teste passou com eles, mas passar apagando não é o mesmo que consertar. Seguram o PR automático.
	 */
	flaggedRepairs?: FlaggedRepair[];
	/** Arquivos de validação que mudaram entre a base e o commit testado. */
	validationFiles?: string[];
	/** Última revisão do branch (`review` no projeto). */
	review?: ReviewRecord;
	/** Revisões feitas nesta tarefa: no máximo duas, com um reparo entre elas. */
	reviewRounds?: number;
	/** Pasta da worktree da tarefa (`worktree` no projeto). Sai quando a tarefa termina ou é arquivada. */
	worktree?: string;
	pr?: { url: string };
	/** Por que o último push ou `gh pr create` falhou; `resume --pr` tenta de novo sem refazer nada. */
	prError?: string;
	events: JobEvent[];
}

export type PacketKind = 'plan' | 'step' | 'repair' | 'review';

export type RoutePath = 'cheap' | 'full' | 'repair' | 'plan' | 'review';

/** Por que um reparo pede uma pessoa: só apagou linhas, ou mexeu em arquivos de teste ou de tradução. */
export type RepairConcern = 'deletions_only' | 'test_files' | 'translation_files';

export interface FlaggedRepair {
	/** `repair-<n>`, como no trailer do commit. */
	step: string;
	sha: string;
	concerns: RepairConcern[];
	/** Os arquivos de teste ou de tradução que o reparo mudou. */
	files: string[];
	at: string;
}

/** Revisão do branch por um modelo, depois do teste verde: o que ele achou e em qual commit. */
export interface ReviewRecord {
	provider: ProviderId;
	approved: boolean;
	/** Problemas que pedem conserto antes do merge; vazio quando aprovou. */
	problems: string[];
	/** Commit revisado. Um commit novo no branch pede outra revisão. */
	sha: string;
	at: string;
}

/** O que atravessa para o modelo. O repositório inteiro e a sessão do outro modelo ficam de fora. */
export interface WorkPacket {
	/** Imagens enviadas como conteúdo visual, separadas do prompt de texto. */
	images?: Array<{ name: string; image: NonNullable<Attachment['image']> }>;
	jobId: string;
	kind: PacketKind;
	cwd: string;
	path: RoutePath;
	maxTurns: number;
	/** Só leitura: o planner não edita nada. */
	readOnly: boolean;
	goal: string;
	step?: PlanStep;
	doneTitles: string[];
	allowedFiles: string[];
	/** Arquivos que o worker deve ler, sem editar. */
	context?: string[];
	deny: string[];
	diff?: string;
	testTail?: string;
	/** Modelo pedido ao CLI (`--model`). Ausente: o padrão do CLI. */
	model?: string;
	/** Texto final enviado ao modelo. Passo e reparo são cortados para o teto do caminho; o do planner não é cortado, só a conversa tem teto. */
	prompt: string;
	estimatedTokens: number;
}

export interface RunResult {
	exitCode: number | null;
	/** Saída padrão do modelo; no planner, é onde vem o JSON. */
	output: string;
	stderr: string;
	durationMs: number;
	/** Falha ao iniciar o processo, timeout etc. */
	error?: string;
	/** Saída bruta do CLI, para reconhecer cota e para capturar fixture nova. */
	raw?: string;
	/** Tokens que o próprio CLI relatou, quando relata. */
	usage?: { inputTokens: number; outputTokens: number };
	turns?: number;
	/** A chamada acabou no teto de turnos: a próxima tentativa recebe mais. */
	hitTurnLimit?: boolean;
	/** Modelo que o CLI disse ter usado. */
	model?: string;
}

/** O que o adapter conta enquanto o modelo trabalha, uma linha por ferramenta usada. */
export interface RunHooks {
	progress?(message: string): void;
}

export interface Provider {
	id: ProviderId;
	available(): Promise<{ ok: boolean; reason?: string }>;
	run(packet: WorkPacket, hooks?: RunHooks): Promise<RunResult>;
	/** Só reconhece mensagens guardadas como fixture. Erro desconhecido não é cota. */
	isQuotaError(result: RunResult): boolean;
}

/** Modelo por caminho em cada CLI. */
export type ModelMap = Partial<Record<ProviderId, Partial<Record<RoutePath, string>>>>;

export interface ProjectConfig {
	/** String roda pelo shell do sistema; lista roda direto, sem reinterpretar aspas. */
	test: string | string[];
	/** Checagem curta opcional antes de cada commit de passo. */
	check?: string | string[];
	baseBranch: string;
	maxRepairCycles: number;
	testTimeoutSec: number;
	/** Teto de cada chamada de modelo. */
	modelTimeoutSec: number;
	defaultProvider: ProviderId;
	deny: string[];
	/** Comandos que o worker pode rodar para ver um erro pontual, como `npm test -- *`. Vazio: sem shell. */
	allowBash: string[];
	/** Remoto para onde `--pr` envia o branch. */
	remote: string;
	/** Abre o PR como rascunho. */
	prDraft: boolean;
	/** Idioma do objetivo, dos títulos (e por isso dos commits) e do `doneWhen`. Ausente: o idioma do pedido. */
	language?: string;
	/** `--model` de cada caminho em cada CLI. Vazio: o modelo padrão do CLI. */
	models: ModelMap;
	/** Roda o teste no commit base depois de planejar, para avisar antes da confirmação se ele já falha ou deixa arquivos. */
	baselineTest: boolean;
	/** Depois do teste verde, o outro modelo revisa o branch inteiro antes de a tarefa terminar. */
	review: boolean;
	/** Cada tarefa roda numa worktree própria, fora da árvore da pessoa. */
	worktree: boolean;
	/** Comando que prepara uma worktree nova antes do planejamento, como `npm ci`. */
	setup?: string | string[];
}
