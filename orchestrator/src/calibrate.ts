// Calibração local: o teste, não o modelo, diz se a confiança declarada merece o caminho barato.
// Fica em `~/.orquestra/calibration.json` e nunca vai para o repositório.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { debug, errorCode } from './debug';

export const BASE_THRESHOLD = 0.75;
export const BAND_WIDTH = 0.2;
export const MIN_ATTEMPTS = 8;
export const MIN_SUCCESS_RATE = 0.6;

export interface Band {
	attempts: number;
	firstPass: number;
}

export interface Calibration {
	version: 1;
	/** Chave é o início da faixa, `"0.6"` para [0,6; 0,8). */
	bands: Record<string, Band>;
	/**
	 * Turnos-base que os passos do Claude usaram de fato, por caminho, sem a parte que vem dos arquivos e das
	 * referências do passo (ver `stepTurns`). Um passo que bateu no teto entra com uma vez e meia o teto, já que
	 * precisava de mais. Só as últimas `TURN_SAMPLES` amostras ficam.
	 */
	turns?: Partial<Record<'cheap' | 'full', number[]>>;
}

/** Amostras guardadas por caminho. */
export const TURN_SAMPLES = 40;
/** Teto de uma amostra: o teto absoluto de uma chamada (`MAX_TURNS` do roteador). */
const TURN_SAMPLE_MAX = 40;

export function homeDir(): string {
	return process.env.ORQUESTRA_HOME || path.join(os.homedir(), '.orquestra');
}

export function calibrationFile(): string {
	return path.join(homeDir(), 'calibration.json');
}

export function bandKey(confidence: number): string {
	const c = Math.min(Math.max(confidence, 0), 1);
	// 1,0 cai na última faixa, não numa sexta.
	const index = Math.min(Math.floor(c / BAND_WIDTH + 1e-9), Math.round(1 / BAND_WIDTH) - 1);
	return (index * BAND_WIDTH).toFixed(1);
}

export function loadCalibration(file = calibrationFile()): Calibration {
	try {
		const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Calibration;
		if (raw && raw.version === 1 && raw.bands && typeof raw.bands === 'object') return raw;
		debug(`reading ${file}`, new Error('not a calibration file of version 1; starting from an empty one'));
	} catch (err) {
		// Sem arquivo é a primeira tarefa da máquina. Um arquivo ilegível começa vazio e é regravado no fim.
		if (errorCode(err) !== 'ENOENT') debug(`reading ${file}`, err);
	}
	return { version: 1, bands: {} };
}

export function saveCalibration(cal: Calibration, file = calibrationFile()): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, `${JSON.stringify(cal, null, 2)}\n`);
	fs.renameSync(tmp, file);
}

/** Registra o resultado da primeira rodada de teste para cada confiança declarada na tarefa. */
export function recordOutcome(cal: Calibration, confidences: number[], firstPass: boolean): Calibration {
	for (const c of confidences) {
		const key = bandKey(c);
		const band = cal.bands[key] ?? { attempts: 0, firstPass: 0 };
		band.attempts += 1;
		if (firstPass) band.firstPass += 1;
		cal.bands[key] = band;
	}
	return cal;
}

/** Faixa com histórico suficiente e acerto abaixo de 60% é tratada como baixa, diga o modelo o que disser. */
export function bandIsDemoted(cal: Calibration, confidence: number): boolean {
	const band = cal.bands[bandKey(confidence)];
	if (!band || band.attempts < MIN_ATTEMPTS) return false;
	return band.firstPass / band.attempts < MIN_SUCCESS_RATE;
}

/** Guarda quantos turnos-base um passo pediu. Valores fora de 1..40 são cortados. */
export function recordTurns(cal: Calibration, route: 'cheap' | 'full', baseTurns: number): Calibration {
	if (!Number.isFinite(baseTurns)) return cal;
	const value = Math.min(Math.max(Math.round(baseTurns), 1), TURN_SAMPLE_MAX);
	const turns = cal.turns ?? {};
	const kept = Array.isArray(turns[route]) ? (turns[route] as number[]) : [];
	turns[route] = [...kept, value].slice(-TURN_SAMPLES);
	cal.turns = turns;
	return cal;
}

/**
 * Teto-base aprendido para o caminho: o percentil 90 das amostras, com pelo menos `MIN_ATTEMPTS` delas.
 * Sem histórico suficiente, `undefined`, e o teto fixo do caminho vale.
 */
export function learnedTurns(cal: Calibration | undefined, route: string): number | undefined {
	if (route !== 'cheap' && route !== 'full') return undefined;
	const raw = cal?.turns?.[route];
	const samples = Array.isArray(raw) ? raw.filter((n) => typeof n === 'number' && Number.isFinite(n) && n > 0) : undefined;
	if (!samples || samples.length < MIN_ATTEMPTS) return undefined;
	const sorted = [...samples].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.9) - 1)];
}

export function isConfident(cal: Calibration, confidence: number, threshold = BASE_THRESHOLD): boolean {
	return confidence >= threshold && !bandIsDemoted(cal, confidence);
}
