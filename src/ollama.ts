import * as http from 'node:http';
import { t } from './i18n';

export const OLLAMA_URL = 'http://127.0.0.1:11434';
const cloudModel = /(?:^|[:-])cloud(?:[:/-]|$)/i;

export function validOllamaModel(name: string): boolean {
	return name.length <= 200 && /^(?:hf\.co\/)?(?:[\w][\w.-]*\/)?[\w][\w.-]*(?::[\w][\w.-]*)?$/.test(name) && !cloudModel.test(name);
}

/**
 * undefined indica que o servidor não está disponível. Uma lista vazia indica que ele respondeu.
 * shortcut: modelos de embedding, que não conversam, saem pelo nome e pela família; use `capabilities` do `/api/show` quando um escapar.
 */
export async function ollamaModels(): Promise<string[] | undefined> {
	try {
		const response = await fetch(OLLAMA_URL + '/api/tags', { signal: AbortSignal.timeout(1500), redirect: 'error' });
		if (!response.ok) { return undefined; }
		const { models } = await response.json() as { models?: Array<{ name?: unknown; remote_host?: string; remote_model?: string; details?: { family?: string } }> };
		if (!Array.isArray(models)) { return undefined; }
		return [...new Set(models.flatMap((model) => typeof model?.name === 'string' && model.name.trim()
			&& !model.remote_host && !model.remote_model && !cloudModel.test(model.name) && !/embed|bert/i.test(`${model.name} ${model.details?.family}`) ? [model.name] : []))];
	} catch { return undefined; }
}

/** Por `node:http`, e não `fetch`: o `fetch` desiste após 300 s sem dados, e o Ollama fica calado enquanto confere um modelo grande. */
export async function pullOllamaModel(name: string, signal: AbortSignal, report: (message: string) => void): Promise<void> {
	if (!validOllamaModel(name)) { throw new Error(t('Informe um nome de modelo local válido, como qwen2.5:1.5b.')); }
	const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
		http.request(OLLAMA_URL + '/api/pull', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal }, resolve)
			.on('error', reject).end(JSON.stringify({ model: name, stream: true }));
	});
	response.setEncoding('utf8');
	let pending = '';
	if (response.statusCode !== 200) {
		for await (const chunk of response) { pending += chunk; }
		let error: unknown; try { error = (JSON.parse(pending) as { error?: unknown }).error; } catch { /* Sem JSON, vale o código HTTP. */ }
		throw new Error(typeof error === 'string' && error ? error.slice(0, 400) : `HTTP ${response.statusCode}`);
	}
	let previous = '';
	const result = (line: string): boolean => {
		const entry = JSON.parse(line) as { error?: string; status?: string; total?: number; completed?: number };
		if (entry.error) { throw new Error(entry.error.slice(0, 400)); }
		if (entry.total && Number.isFinite(entry.completed)) {
			const message = t('Baixando arquivo… {0}%', Math.min(100, Math.floor((entry.completed ?? 0) / entry.total * 100)));
			if (message !== previous) { report(message); previous = message; }
		}
		return entry.status === 'success';
	};
	for await (const chunk of response) {
		pending += chunk;
		const lines = pending.split('\n');
		pending = lines.pop() ?? '';
		if (lines.some((line) => line.trim() && result(line))) { return; }
	}
	if (!pending.trim() || !result(pending)) { throw new Error(t('O download terminou sem confirmação do Ollama.')); }
}

export function ollamaUnavailable(): string { return t('Instale e inicie o Ollama em 127.0.0.1:11434 para usar o agente Local.'); }
export function ollamaEmpty(): string { return t('Baixe um modelo local com suporte a ferramentas no Ollama, por exemplo: ollama pull qwen3:4b'); }
