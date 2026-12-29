import * as vscode from 'vscode';
import { findCodex, readUsage, type ProviderId, type UsageWindow } from './chat-agents';
import { htmlLanguage, t } from './i18n';
import { findClaude } from './plugins';

const PROVIDERS = [
	{ id: 'claude', name: 'Claude', extension: 'anthropic.claude-code', find: findClaude },
	{ id: 'codex', name: 'Codex', extension: 'openai.chatgpt', find: findCodex },
] as const;
/** Cada leitura abre um processo de cada agente; abrir a view várias vezes não repete isso. */
const FRESH = 5 * 60_000;
/** Daqui em diante a barra muda de cor. */
const HIGH = 80;

export interface LimitRow { label: string; percent: number; reset: string; high: boolean }
export interface ProviderLimits { id: ProviderId; name: string; windows: LimitRow[]; note?: string }

function windowLabel(minutes: number): string {
	if (minutes === 10080) { return t('Semana'); }
	return minutes >= 1440 ? t('{0} dias', Math.round(minutes / 1440)) : t('{0} h', Math.round(minutes / 60));
}

function resetText(at: number | undefined, now = new Date()): string {
	if (!at) { return ''; }
	const date = new Date(at), today = date.toDateString() === now.toDateString();
	return t('volta {0}', new Intl.DateTimeFormat(htmlLanguage(), { ...(today ? {} : { weekday: 'short' }), hour: '2-digit', minute: '2-digit' }).format(date));
}

export function limitRow({ minutes, percent, resetsAt }: UsageWindow): LimitRow {
	const rounded = Math.max(0, Math.min(100, Math.round(percent)));
	return { label: windowLabel(minutes), percent: rounded, reset: resetText(resetsAt), high: rounded >= HIGH };
}

const bar = (percent: number): string => '█'.repeat(Math.round(percent / 10)) + '░'.repeat(10 - Math.round(percent / 10));

/** Os limites das assinaturas, lidos sob demanda, e o botão deles na barra de status. */
export class LimitsController implements vscode.Disposable {
	/** `undefined` enquanto nada foi lido. */
	report: ProviderLimits[] | undefined;
	private readAt = 0;
	private pending: Promise<void> | undefined;
	private readonly item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
	private readonly subscriptions: vscode.Disposable[];

	constructor(private readonly onChange: () => void) {
		this.item.name = t('Limites das assinaturas');
		this.item.command = 'claude-code-launcher.showLimits';
		this.render();
		this.subscriptions = [this.item, vscode.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration('claudeCodeLauncher.showStatusBarItem')) { this.render(); }
		})];
	}

	/** Sem `force`, uma leitura recente vale. */
	refresh(force = false): Promise<void> {
		if (!force && this.report && Date.now() - this.readAt < FRESH) { return Promise.resolve(); }
		return this.pending ??= this.load().finally(() => { this.pending = undefined; });
	}

	private async load(): Promise<void> {
		const found = await Promise.all(PROVIDERS.map(async ({ id, name, extension, find }): Promise<ProviderLimits | undefined> => {
			// Só quem tem a extensão oficial: é com o login dela que o Agent Lobby conversa.
			const extensionPath = vscode.extensions.getExtension(extension)?.extensionPath;
			if (!extensionPath) { return undefined; }
			try {
				const bin = await find(extensionPath);
				if (!bin) { return undefined; }
				const windows = await readUsage(id, bin);
				return windows ? { id, name, windows: windows.map(limitRow) } : { id, name, windows: [], note: t('Sem limites de assinatura') };
			} catch {
				// Sem número antigo no lugar: um limite desatualizado engana.
				return { id, name, windows: [], note: t('Indisponível') };
			}
		}));
		this.report = found.filter((item): item is ProviderLimits => !!item);
		this.readAt = Date.now();
		this.render();
		this.onChange();
	}

	private lines(provider: ProviderLimits): Array<{ label: string; description: string }> {
		return provider.windows.length
			? provider.windows.map((row) => ({ label: `${bar(row.percent)} ${row.percent}% · ${row.label}`, description: row.reset }))
			: [{ label: provider.note ?? '', description: '' }];
	}

	private render(): void {
		const high = !!this.report?.some((provider) => provider.windows.some((row) => row.high));
		this.item.text = '$(dashboard) ' + t('Limites');
		this.item.backgroundColor = high ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
		this.item.tooltip = this.report?.length
			? this.report.map((provider) => [provider.name, ...this.lines(provider).map((line) => `${line.label}  ${line.description}`)].join('\n')).join('\n\n')
			: t('Ver os limites das assinaturas');
		if (vscode.workspace.getConfiguration('claudeCodeLauncher').get<boolean>('showStatusBarItem', true)) { this.item.show(); } else { this.item.hide(); }
	}

	dispose(): void { this.subscriptions.forEach((item) => item.dispose()); }
}
