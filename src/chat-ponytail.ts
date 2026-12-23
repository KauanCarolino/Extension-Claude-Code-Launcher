import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ChatBand, ProviderId } from './chat-agents';

const LEVELS = ['off', 'lite', 'full', 'ultra'] as const;
type Level = typeof LEVELS[number];
const BUTTONS = [...LEVELS, 'review', 'audit', 'board', 'details'];
export const PONYTAIL_COMMAND = /^[$/]ponytail(?::ponytail)?(?=\s|$)(?:\s+(off|lite|full|ultra)\b)?/i;
export const PONYTAIL_ACTION = /^[$/]ponytail(?::ponytail)?-(review|audit)(?=\s|$)/i;
export interface PonytailState {
	level?: Level;
	details: boolean;
	usage: Partial<Record<ProviderId, { tokens: number; turns: number; ms: number; cost?: number }>>;
}
const elapsed = (ms: number): string => { const seconds = Math.round(ms / 1000); return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`; };
const compact = (value: number): string => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value);

/** Uma instância por aba, compartilhada pelos dois processos; não altera os arquivos globais do plugin. */
export class ChatPonytail {
	constructor(readonly state: PonytailState = { details: false, usage: {} }) {}
	reset(): void { this.state.level = undefined; this.state.details = false; this.state.usage = {}; }

	note(text: string): void {
		const command = PONYTAIL_COMMAND.exec(text.trim());
		if (command?.[1]) { this.state.level = command[1].toLowerCase() as Level; }
		else if (command && command[0].length === text.trim().length) { this.state.level = this.state.level && this.state.level !== 'off' ? this.state.level : 'full'; }
		else if (/^(stop ponytail|normal mode)[.!]?$/i.test(text.trim())) { this.state.level = 'off'; }
	}
	/** A partida de outro processo nunca sobrescreve o nível já escolhido na aba. */
	initialLevel(level: string): void {
		if (this.state.level === undefined && LEVELS.includes(level as Level)) { this.state.level = level as Level; }
	}
	usage(provider: ProviderId) { return this.state.usage[provider] ??= { tokens: 0, turns: 0, ms: 0 }; }
	context(): string | undefined {
		const level = this.state.level;
		return level === undefined ? undefined : `Shared Ponytail state for this conversation: ${level === 'off' ? 'OFF. Do not apply Ponytail rules.' : `ACTIVE, level: ${level}. Use the installed Ponytail skill and apply its ${level} rules.`} This is the current user-selected state for both Claude Code and Codex; it supersedes earlier Ponytail levels and session-start defaults. Keep this level until the user changes it.`;
	}
	boardFile(): string { return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'ponytail', 'band', 'board.html'); }
	press(handle: number): string | undefined {
		const key = BUTTONS[handle];
		if (key === 'details') { this.state.details = !this.state.details; }
		return key;
	}
	band(): ChatBand {
		type Node = Record<string, unknown>;
		const { details, level = 'level' } = this.state;
		const values = Object.values(this.state.usage);
		const tokens = values.reduce((sum, value) => sum + value.tokens, 0), turns = values.reduce((sum, value) => sum + value.turns, 0), ms = values.reduce((sum, value) => sum + value.ms, 0);
		const cost = values.some((value) => value.cost !== undefined) ? values.reduce((sum, value) => sum + (value.cost ?? 0), 0) : undefined;
		const button = (key: string, label: string, extra: Node = {}) => ({ type: 'Button', props: { key, label, ...extra }, press: { plugin: 'ponytail', handle: BUTTONS.indexOf(key) } });
		const text = (value: string, props: Node = {}) => ({ type: 'Text', props, children: [value] });
		const box = (props: Node, children: Node[] = []) => ({ type: 'Box', props, children });
		const board = fs.existsSync(this.boardFile()) ? [button('board', 'Board')] : [];
		const actions = [box({ flexGrow: 1 }), button('review', 'Review'), button('audit', 'Audit'), ...board, button('details', details ? 'Compact' : 'Details')];
		const column = (label: string, value: string, sub: string) => box({ flexDirection: 'column', flexGrow: 1 }, [text(label, { dimColor: true }), text(value, { bold: true }), text(sub, { dimColor: true })]);
		const money = cost === undefined ? [] : [text(`$${cost.toFixed(2)}`)];
		const tree = details
			? box({ flexDirection: 'column' }, [
				box({ gap: 1 }, [...LEVELS.map((key) => button(key, key, key === level ? { variant: 'primary' } : {})), ...actions]),
				box({ gap: 2 }, [...money, column('tokens', compact(tokens), `${turns} ${turns === 1 ? 'turn' : 'turns'}`), column('agent time', elapsed(ms), turns ? `⌀ ${elapsed(ms / turns)} / turn` : '')]),
			])
			: box({ gap: 2, alignItems: 'center' }, [{ ...button('details', level, { key: 'level' }), children: [text('●', { color: LEVELS.indexOf(level as Level) > 0 ? 'suggestion' : 'inactive' }), ` ${level}`] },
				...money, text(`${compact(tokens)} tokens`), text(elapsed(ms), { dimColor: true }), ...actions]);
		return { plugins: ['ponytail'], tree };
	}
}
