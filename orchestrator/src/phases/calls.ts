// Chamadas de modelo: tempo e uso de cada provedor, a saída bruta das que falham e a leitura da cota.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { debug } from '../debug';
import { jobsDir, transition } from '../job';
import { parseResetAt } from '../reset';
import { firstTextLine } from '../text';
import type { Job, Provider, ProviderId, RunResult, WorkPacket } from '../types';
import { firstLine, log, nowOf, storeOf, type Context } from './context';

/** Conta o tempo de modelo à parte de cada provedor e a estimativa de entrada. */
export async function callProvider(ctx: Context, job: Job, provider: Provider, packet: WorkPacket): Promise<RunResult> {
	const started = Date.now();
	let result: RunResult;
	try {
		result = await provider.run(packet, { progress: (message) => log(ctx, `  ${message}`) });
	} catch (err) {
		result = { exitCode: null, output: '', stderr: '', durationMs: Date.now() - started, error: (err as Error).message };
	}
	const elapsed = Date.now() - started;
	job.timing.modelMs[provider.id] = (job.timing.modelMs[provider.id] ?? 0) + elapsed;
	job.budget.inputTokensEstimate += packet.estimatedTokens;
	job.budget.calls += 1;
	if (result.usage) {
		job.budget.reportedInputTokens = (job.budget.reportedInputTokens ?? 0) + result.usage.inputTokens;
		job.budget.reportedOutputTokens = (job.budget.reportedOutputTokens ?? 0) + result.usage.outputTokens;
	}
	if (result.error || result.exitCode !== 0) saveFailedRun(ctx, job, provider.id, packet, result);
	return result;
}

/**
 * Cota só numa chamada que falhou ou que não entregou nada (`usable` falso: plano ilegível, nenhum arquivo
 * mudado). Uma resposta útil que cita o texto de um limite (um pedido sobre essas mensagens, por exemplo) não
 * pode ser descartada nem tirar o modelo do caminho; um limite devolvido com código 0 continua sendo cota
 * (`isQuotaError` diz se a resposta é a mensagem ou só a cita).
 */
export function hitQuota(provider: Provider, result: RunResult, usable: boolean): boolean {
	return (!!result.error || result.exitCode !== 0 || !usable) && provider.isQuotaError(result);
}

/** O uso de uma chamada cujo resultado foi jogado fora: a aba mostra quanto se perdeu em tentativas. */
export function discardUsage(job: Job, result: RunResult): void {
	if (!result.usage) return;
	job.budget.discardedInputTokens = (job.budget.discardedInputTokens ?? 0) + result.usage.inputTokens;
	job.budget.discardedOutputTokens = (job.budget.discardedOutputTokens ?? 0) + result.usage.outputTokens;
}

/** Guarda a saída bruta de cada chamada que falhou: é dela que sai uma fixture de cota nova. */
function saveFailedRun(ctx: Context, job: Job, provider: ProviderId, packet: WorkPacket, result: RunResult): void {
	try {
		const dir = path.join(jobsDir(storeOf(ctx)), `${job.id}.runs`);
		fs.mkdirSync(dir, { recursive: true });
		const name = `${String(job.budget.calls).padStart(3, '0')}-${provider}-${packet.kind}${packet.step ? `-${packet.step.id}` : ''}.txt`;
		const body = [
			`exit: ${String(result.exitCode)}`,
			`error: ${result.error ?? ''}`,
			'--- raw',
			result.raw ?? [result.output, result.stderr].filter(Boolean).join('\n'),
		].join('\n');
		fs.writeFileSync(path.join(dir, name), body);
	} catch (err) {
		// Falhar ao guardar o log nunca para a tarefa.
		debug(`saving the output of a failed ${provider} call`, err);
	}
}

export function blockForQuota(ctx: Context, job: Job, provider: Provider, result: RunResult, where: string): void {
	const reason = firstLine(result);
	const resetsAt = parseResetAt([result.error, result.stderr, result.output, result.raw].filter(Boolean).join('\n'), nowOf(ctx));
	job.quota[provider.id] = { at: nowOf(ctx).toISOString(), reason, ...(resetsAt ? { resetsAt: resetsAt.toISOString() } : {}) };
	transition(job, 'blocked_quota', nowOf(ctx), `${provider.id} hit its quota during ${where}`, { code: 'quota' });
	log(ctx, `${provider.id} hit its quota during ${where}${resetsAt ? `; it resets at ${resetsAt.toISOString()}` : ''}.`);
}

/**
 * Resumo do worker para o card, o commit e o PR: a primeira linha com conteúdo da resposta final. Uma linha que
 * termina em ":" ("Fiz as mudanças:") é preâmbulo, e o resumo é a seguinte.
 */
export function summaryOf(output: string): string | undefined {
	const lines = output.split(/\r?\n/).filter((l) => l.trim());
	const line = lines.find((l) => !l.trim().endsWith(':')) ?? lines[0] ?? '';
	return firstTextLine(line, 300) || undefined;
}
