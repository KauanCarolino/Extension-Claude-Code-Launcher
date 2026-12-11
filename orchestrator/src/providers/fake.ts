// Provedor falso: aplica um patch conhecido e, quando o teste pede, devolve o texto de cota gravado.
// Fica nos testes para sempre. Ele imita o `id` de um provedor real para o roteador tratar igual.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Provider, ProviderId, RunHooks, RunResult, WorkPacket } from '../types';
import { matchesQuotaFixtures, quotaFixture } from './quota';

export interface FakeAction {
	/** Conteúdo novo por caminho relativo; `null` apaga. Também é aplicado antes de uma cota, para simular edição pela metade. */
	files?: Record<string, string | null | undefined>;
	output?: string;
	exitCode?: number;
	/** Responde com o texto de cota gravado em `fixtures/quota/<quotaFixtureName>`. */
	quota?: boolean;
	/** Desobedece a instrução e commita sozinho. */
	commit?: boolean;
	stderr?: string;
	/** Termina como um CLI que ficou sem turnos. */
	hitTurnLimit?: boolean;
	turns?: number;
	model?: string;
	usage?: { inputTokens: number; outputTokens: number };
	/** Linhas de andamento, como as de um CLI de verdade. */
	progress?: string[];
	/** Roda durante a chamada, antes da resposta: para simular a pessoa mexendo na árvore no meio do passo. */
	during?: (packet: WorkPacket) => void;
}

export type FakeScript = (packet: WorkPacket, call: number) => FakeAction;

export interface FakeOptions {
	id: ProviderId;
	script: FakeScript;
	unavailable?: string;
	quotaFixtureName?: string;
}

export class FakeProvider implements Provider {
	readonly id: ProviderId;
	readonly calls: WorkPacket[] = [];
	unavailable: string | undefined;
	private readonly script: FakeScript;
	private readonly quotaText: string;

	constructor(opts: FakeOptions) {
		this.id = opts.id;
		this.script = opts.script;
		this.unavailable = opts.unavailable;
		this.quotaText = quotaFixture(opts.quotaFixtureName ?? 'fake.txt');
	}

	async available(): Promise<{ ok: boolean; reason?: string }> {
		return this.unavailable ? { ok: false, reason: this.unavailable } : { ok: true };
	}

	async run(packet: WorkPacket, hooks?: RunHooks): Promise<RunResult> {
		this.calls.push(packet);
		const action = this.script(packet, this.calls.length);
		const started = Date.now();
		for (const line of action.progress ?? []) hooks?.progress?.(line);
		if (!packet.readOnly) {
			for (const [rel, content] of Object.entries(action.files ?? {})) {
				const file = path.join(packet.cwd, rel);
				if (content === undefined) continue;
				if (content === null) {
					fs.rmSync(file, { force: true });
				} else {
					fs.mkdirSync(path.dirname(file), { recursive: true });
					fs.writeFileSync(file, content);
				}
			}
			if (action.commit) {
				execFileSync('git', ['add', '-A'], { cwd: packet.cwd });
				execFileSync('git', ['commit', '--quiet', '-m', 'worker commit'], { cwd: packet.cwd });
			}
		}
		action.during?.(packet);
		const extra = {
			...(action.usage ? { usage: action.usage } : {}),
			...(action.turns !== undefined ? { turns: action.turns } : {}),
			...(action.model ? { model: action.model } : {}),
		};
		if (action.quota) {
			// `stderr` junto com a cota: o resto da mensagem de limite, como o horário em que ela volta.
			const stderr = action.stderr ? `${this.quotaText}\n${action.stderr}` : this.quotaText;
			return { exitCode: 1, output: '', stderr, durationMs: Date.now() - started, ...extra };
		}
		if (action.hitTurnLimit) {
			return { exitCode: 1, output: '', stderr: '', error: 'fake error_max_turns', durationMs: Date.now() - started, hitTurnLimit: true, ...extra };
		}
		return {
			exitCode: action.exitCode ?? 0,
			output: action.output ?? 'done',
			stderr: action.stderr ?? '',
			durationMs: Date.now() - started,
			...extra,
		};
	}

	isQuotaError(result: RunResult): boolean {
		return matchesQuotaFixtures(`${result.output}\n${result.stderr}`, [this.quotaText]);
	}
}
