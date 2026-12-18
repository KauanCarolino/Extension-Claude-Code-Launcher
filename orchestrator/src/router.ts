// Roteador: escolhe o modelo e o caminho de cada passo por confiança, risco, cota e histórico local.
import { CAPS } from './budget';
import { isConfident, learnedTurns, type Calibration } from './calibrate';
import type { Job, PlanStep, Provider, ProviderId, RoutePath, Step } from './types';

export const CHEAP_MAX_FILES = 3;
/** Teto absoluto de turnos de uma chamada, mesmo depois de dobrar. */
export const MAX_TURNS = 40;

export function choosePath(step: PlanStep, cal: Calibration, threshold?: number): RoutePath {
	const confident = isConfident(cal, step.confidence, threshold);
	const small = step.files.length > 0 && step.files.length <= CHEAP_MAX_FILES;
	return confident && step.risk === 'low' && small ? 'cheap' : 'full';
}

type TurnShape = Readonly<{ files: Step['files']; context?: Step['context']; turnLimitHits?: Step['turnLimitHits'] }>;

/** Turnos que o tamanho do passo acrescenta: dois por arquivo editável além do segundo e um por referência (até cinco). */
export function stepExtraTurns(step: TurnShape): number {
	return 2 * Math.max(0, step.files.length - 2) + Math.min(step.context?.length ?? 0, 5);
}

/** Teto-base do caminho: o fixo, ou o que os passos de verdade pediram (`learnedTurns`), se for maior. */
export function baseTurns(path: RoutePath, cal?: Calibration): number {
	return Math.min(Math.max(CAPS[path].maxTurns, learnedTurns(cal, path) ?? 0), MAX_TURNS);
}

/**
 * Teto de turnos de um passo: o teto-base do caminho mais os turnos do tamanho do passo. Cada vez que o passo
 * bateu no teto, o seguinte dobra, até `MAX_TURNS`.
 */
export function stepTurns(path: RoutePath, step: TurnShape, cal?: Calibration): number {
	const base = baseTurns(path, cal) + stepExtraTurns(step);
	return Math.min(base * 2 ** Math.min(step.turnLimitHits ?? 0, 6), MAX_TURNS);
}

export interface PickOptions {
	/** Falha de tarefa fica no mesmo modelo: ele vem primeiro se ainda tiver cota. */
	sticky?: ProviderId;
	/** Segundo reparo: o outro modelo, se estiver disponível. */
	prefer?: ProviderId;
}

export type Pick = { provider: Provider } | { provider: null; reasons: string[] };

export async function pickProvider(job: Job, providers: readonly Provider[], opts: PickOptions = {}): Promise<Pick> {
	const order: ProviderId[] = [];
	for (const id of [opts.prefer, opts.sticky, job.preferredProvider, ...providers.map((p) => p.id)]) {
		if (id && !order.includes(id)) order.push(id);
	}
	const reasons: string[] = [];
	for (const id of order) {
		const provider = providers.find((p) => p.id === id);
		if (!provider) continue;
		const block = job.quota[id];
		if (block) {
			// Nenhum turno novo no modelo que encheu a cota.
			reasons.push(`${id}: quota (${block.reason})`);
			continue;
		}
		const status = await provider.available();
		if (!status.ok) {
			reasons.push(`${id}: ${status.reason ?? 'unavailable'}`);
			continue;
		}
		return { provider };
	}
	return { provider: null, reasons };
}

export function otherProvider(id: ProviderId | undefined, providers: readonly Provider[]): ProviderId | undefined {
	return providers.find((p) => p.id !== id)?.id;
}
