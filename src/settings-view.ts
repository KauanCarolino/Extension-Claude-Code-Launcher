import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { scanClaudeCache, stillUnused, UNUSED_DAYS, type CacheItem, type CacheReport } from './claude-cache';
import { currentLanguage, htmlLanguage, m, t } from './i18n';
import { deleteToTrash } from './remote';

const SECTION = 'claudeCodeLauncher';

/** Opções na ordem da aba, com um nome curto. Tipo, limites, padrão e descrição vêm do `package.json`. */
export const SETTING_GROUPS: ReadonlyArray<{ title: string; settings: ReadonlyArray<readonly [key: string, label: string]> }> = [
	{ title: m('Geral'), settings: [
		['language', m('Idioma da interface')], ['defaultChat', m('Chat padrão')], ['chat.autoTransfer', m('Trocar de agente ao atingir a cota')],
		['showStatusBarItem', m('Item na barra de status')], ['manageEditorGroups', m('Organizar os grupos do chat')],
		['showPermissionsTab', m('Mostrar aba Permissões')], ['showHooksTab', m('Mostrar aba Hooks')],
	] },
	{ title: m('Revisão das mudanças'), settings: [
		['inlineChanges', m('Marcas das mudanças no código')], ['captureCommandChanges', m('Registrar mudanças feitas por comandos')], ['hookExecutionMode', m('Execução do registro de mudanças')],
	] },
	{ title: m('Histórico local'), settings: [
		['historyRetentionDays', m('Retenção (dias)')], ['historyMaxStorageMB', m('Limite de armazenamento (MiB)')], ['historyExcludedPatterns', m('Arquivos excluídos das cópias')],
	] },
	{ title: m('Orquestrador'), settings: [
		['orchestrator.autoResume', m('Retomar quando a cota voltar')], ['orchestrator.cliPath', m('Caminho da CLI orquestra')],
	] },
];

export interface SettingSchema { type?: string; enum?: string[]; enumDescriptions?: string[]; minimum?: number; maximum?: number; description?: string }

/** O texto enviado pela página no tipo da opção. `undefined`: valor inválido ou opção que só se edita no editor. */
export function parseSetting(schema: SettingSchema, text: string): boolean | number | string | undefined {
	if (schema.type === 'boolean') { return text === 'true' ? true : text === 'false' ? false : undefined; }
	if (schema.enum) { return schema.enum.includes(text) ? text : undefined; }
	if (schema.type !== 'integer' || !/^\d{1,9}$/.test(text)) { return undefined; }
	const value = Number(text);
	return value >= (schema.minimum ?? 0) && value <= (schema.maximum ?? Infinity) ? value : undefined;
}

const totalBytes = (items: ReadonlyArray<{ bytes: number }>): number => items.reduce((sum, { bytes }) => sum + bytes, 0);

function formatSize(bytes: number): string {
	const [value, unit] = bytes < 1024 ** 2 ? [Math.ceil(bytes / 1024), 'KB'] : bytes < 1024 ** 3 ? [bytes / 1024 ** 2, 'MB'] : [bytes / 1024 ** 3, 'GB'];
	return `${value.toLocaleString(htmlLanguage(), { maximumFractionDigits: 1 })} ${unit}`;
}

function formatPercent(share: number): string {
	const text = (value: number) => value.toLocaleString(htmlLanguage(), { style: 'percent', maximumFractionDigits: 1 });
	return share > 0 && share < 0.001 ? t('menos de {0}', text(0.001)) : text(share);
}

/** As três fatias do disco. `id` escolhe a cor na página; `share` vai de 0 a 1. */
function diskView({ places, disk }: CacheReport) {
	if (!disk) { return undefined; }
	const codex = totalBytes(places.filter(place => place.codex));
	const claude = totalBytes(places) - codex, other = Math.max(0, disk.total - disk.free - claude - codex);
	return { total: formatSize(disk.total), parts: [
		{ id: 'claude', label: t('Cache do Claude'), bytes: claude },
		{ id: 'codex', label: t('Cache do Codex'), bytes: codex },
		{ id: 'other', label: t('Outros arquivos'), bytes: other }, { id: 'free', label: t('Livre'), bytes: disk.free },
	].map(({ id, label, bytes }) => ({ id, label, share: bytes / disk.total, percent: formatPercent(bytes / disk.total), size: formatSize(bytes) })) };
}

/** Aba de configurações da view do launcher: mostra e grava as opções `claudeCodeLauncher.*` do usuário. */
export class SettingsController implements vscode.Disposable {
	private readonly listener: vscode.Disposable;
	private cache?: CacheReport;
	private clearing = false;

	constructor(private readonly extension: vscode.Extension<unknown>, private readonly postToView: (message: unknown) => void) {
		this.listener = vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration(SECTION)) { this.post(); } });
	}

	dispose(): void { this.listener.dispose(); }

	private schemas(): Record<string, SettingSchema | undefined> { return this.extension.packageJSON.contributes.configuration.properties; }

	/** Textos do manifesto no idioma da interface: em `packageJSON` eles vêm no idioma do editor, que pode ser outro. */
	private manifestTexts(): Record<string, string | undefined> {
		const file = currentLanguage() === 'en' ? 'package.nls.json' : 'package.nls.pt-br.json';
		try { return JSON.parse(fs.readFileSync(path.join(this.extension.extensionPath, file), 'utf8')); } catch { return {}; }
	}

	private post(): void {
		const config = vscode.workspace.getConfiguration(SECTION), schemas = this.schemas(), texts = this.manifestTexts();
		this.postToView({ type: 'settings', groups: SETTING_GROUPS.map(({ title, settings }) => ({ title: t(title), items: settings.map(([key, label]) => {
			const schema = schemas[`${SECTION}.${key}`] ?? {}, saved = config.inspect<unknown>(key);
			const kind = schema.type === 'boolean' ? 'toggle' : schema.enum ? 'choice' : schema.type === 'integer' ? 'number' : 'editor';
			return { key, label: t(label), description: texts[`config.${key}`] ?? schema.description, kind, minimum: schema.minimum, maximum: schema.maximum,
				options: schema.enum?.map((value, position) => ({ value, description: texts[`config.${key}.${value}`] ?? schema.enumDescriptions?.[position] })),
				// A aba grava nas configurações do usuário; o projeto pode ter um valor próprio, que vale acima.
				value: kind === 'editor' ? undefined : saved?.globalValue ?? saved?.defaultValue, overridden: saved?.workspaceValue !== undefined };
		}) })), cache: this.cache && {
			total: formatSize(totalBytes(this.cache.places)), places: this.cache.places.map(({ label, bytes }) => ({ label: t(label), size: formatSize(bytes) })),
			unused: this.cache.unused.length ? formatSize(totalBytes(this.cache.unused)) : undefined, days: UNUSED_DAYS, clearing: this.clearing, disk: diskView(this.cache),
		} });
	}

	private async measureCache(): Promise<void> { this.cache = await scanClaudeCache(); this.post(); }

	/** Manda para a lixeira o que está sem uso, depois de confirmar. Um item que falha não impede os outros. */
	private async clearCache(): Promise<void> {
		if (this.clearing) { return; }
		this.clearing = true;
		try {
			const { unused } = this.cache = await scanClaudeCache();
			const clear = t('Mover para a lixeira');
			const choice = unused.length ? await vscode.window.showWarningMessage(t('Limpar {0} do cache do Claude?', formatSize(totalBytes(unused))), { modal: true,
				detail: t('Vão para a lixeira os temporários, logs e sobras sem alteração há mais de {0} dias, inclusive arquivos de rascunho que o Claude criou nessas sessões. Conversas, memória, plugins e login não são tocados.', UNUSED_DAYS) }, clear) : undefined;
			if (choice !== clear) { return; }
			const moved: CacheItem[] = [], failures: string[] = [];
			await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t('Limpando o cache do Claude…') }, async () => {
				for (const item of unused) {
					if (!await stillUnused(item.path)) { continue; }
					try { await deleteToTrash(vscode.Uri.file(item.path), true); moved.push(item); } catch (error) { failures.push(error instanceof Error ? error.message : String(error)); }
				}
			});
			if (moved.length) { void vscode.window.showInformationMessage(t('{0} do cache do Claude foram para a lixeira. O espaço só é liberado quando você a esvaziar.', formatSize(totalBytes(moved)))); }
			if (failures.length) { void vscode.window.showWarningMessage(t('Itens do cache que não puderam ser movidos: {0}. {1}', failures.length, failures[0])); }
		} finally {
			this.clearing = false;
			await this.measureCache();
		}
	}

	async handle(command: string, key?: string, text?: string): Promise<void> {
		const known = SETTING_GROUPS.some(({ settings }) => settings.some(([name]) => name === key));
		if (command === 'settings.open') {
			await vscode.commands.executeCommand('workbench.action.openSettings', known ? `${SECTION}.${key}` : `@ext:${this.extension.id}`);
			return;
		}
		if (command === 'settings.clearCache') { await this.clearCache(); return; }
		const value = command === 'settings.set' && known ? parseSetting(this.schemas()[`${SECTION}.${key}`] ?? {}, text ?? '') : undefined;
		if (key && value !== undefined && vscode.workspace.getConfiguration(SECTION).inspect(key)?.defaultValue === undefined) {
			// Atualizar a extensão e reiniciar só as extensões deixa a janela com as opções da versão anterior.
			const reload = t('Recarregar janela');
			void vscode.window.showWarningMessage(t('Esta opção chegou numa atualização da extensão e só pode ser alterada depois de recarregar a janela.'), reload).then((choice) => {
				if (choice === reload) { void vscode.commands.executeCommand('workbench.action.reloadWindow'); }
			});
		} else if (key && value !== undefined) {
			try { await vscode.workspace.getConfiguration(SECTION).update(key, value, vscode.ConfigurationTarget.Global); } catch (error) {
				void vscode.window.showErrorMessage(`${t('Configurações')}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		this.post();
		if (command === 'settings.refresh') { await this.measureCache(); }
	}
}
