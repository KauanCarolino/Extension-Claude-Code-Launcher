// Quando a cota volta: o horário que a própria mensagem de limite traz. Sem ele, ninguém adivinha.
// Formatos aceitos, de mensagens do Claude Code e do Codex:
//   "resets 3pm (America/Sao_Paulo)", "resets Dec 8, 10:30am (Europe/London)", "resets at 15:00"
//   "try again in 2 hours 5 minutes", "try again in 3 days", "try again at 3:04 PM",
//   "try again at Dec 26th, 2026 3:05 PM"
//   "usage limit reached|1748548800" (segundos Unix), "resets_in_seconds": 7200, "resets_at": "2026-12-04T18:00:00Z"

/** Mais longe que isso é texto lido errado: nenhum limite das assinaturas passa de um mês. */
const MAX_AHEAD_MS = 31 * 24 * 3600 * 1000;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

interface Wall { year: number; month: number; day: number; hour: number; minute: number }

/** Data e hora de parede de `at` no fuso `tz`. Fuso inválido: `undefined`. */
function wallClock(at: Date, tz: string): Wall | undefined {
	try {
		const parts = new Intl.DateTimeFormat('en-US', {
			timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
		}).formatToParts(at);
		const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
		return { year: get('year'), month: get('month') - 1, day: get('day'), hour: get('hour') % 24, minute: get('minute') };
	} catch {
		return undefined;
	}
}

/** O instante em que o relógio de parede de `tz` marca `wall`. Duas passadas acertam a virada do horário de verão. */
function fromWall(wall: Wall, tz: string): Date | undefined {
	const guess = Date.UTC(wall.year, wall.month, wall.day, wall.hour, wall.minute);
	let at = guess;
	for (let i = 0; i < 2; i++) {
		const seen = wallClock(new Date(at), tz);
		if (!seen) return undefined;
		const offset = Date.UTC(seen.year, seen.month, seen.day, seen.hour, seen.minute) - at;
		at = guess - offset;
	}
	return new Date(at);
}

function localZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

function hour24(hour: number, ampm: string | undefined): number | undefined {
	if (!ampm) return hour <= 23 ? hour : undefined;
	if (hour < 1 || hour > 12) return undefined;
	const pm = ampm.toLowerCase().startsWith('p');
	return (hour % 12) + (pm ? 12 : 0);
}

/** Próxima vez que o relógio de `tz` marca a hora pedida (hoje ou amanhã), ou a data dada (este ano ou o próximo). */
function nextWallTime(now: Date, tz: string, hour: number, minute: number, date?: { month: number; day: number }): Date | undefined {
	const today = wallClock(now, tz);
	if (!today) return undefined;
	if (date) {
		for (const year of [today.year, today.year + 1]) {
			const at = fromWall({ year, month: date.month, day: date.day, hour, minute }, tz);
			if (at && at.getTime() > now.getTime() - 60_000) return at;
		}
		return undefined;
	}
	for (const extra of [0, 1]) {
		// Dia seguinte pelo calendário UTC: com o dia 31, Date.UTC rola para o mês seguinte sozinho.
		const at = fromWall({ ...today, day: today.day + extra, hour, minute }, tz);
		if (at && at.getTime() > now.getTime() - 60_000) return at;
	}
	return undefined;
}

const UNITS: Record<string, number> = { d: 86400, h: 3600, m: 60, s: 1 };

function durationSeconds(text: string): number | undefined {
	let total = 0;
	let found = false;
	for (const m of text.matchAll(/(\d+)\s*(days?|d\b|hours?|hrs?|h\b|minutes?|mins?|m\b|seconds?|secs?|s\b)/gi)) {
		total += Number(m[1]) * UNITS[m[2][0].toLowerCase()];
		found = true;
	}
	return found ? total : undefined;
}

function sane(at: Date | undefined, now: Date): Date | undefined {
	if (!at || Number.isNaN(at.getTime())) return undefined;
	const ahead = at.getTime() - now.getTime();
	return ahead > -60_000 && ahead <= MAX_AHEAD_MS ? at : undefined;
}

/**
 * O instante em que a cota volta, lido da mensagem de limite do CLI. `undefined` quando a mensagem não diz,
 * ou diz algo que não faz sentido (no passado, mais de um mês à frente).
 */
export function parseResetAt(text: string, now: Date): Date | undefined {
	if (!text) return undefined;
	const flat = text.replace(/[‘’ʼ]/g, "'").replace(/\s+/g, ' ');

	const unix = /limit reached\|(\d{10,13})\b/i.exec(flat);
	if (unix) {
		const n = Number(unix[1]);
		return sane(new Date(unix[1].length > 10 ? n : n * 1000), now);
	}
	const iso = /resets?_?at"?\s*[:=]\s*"?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))/i.exec(flat);
	if (iso) return sane(new Date(iso[1]), now);
	const inSeconds = /resets?_in_seconds"?\s*[:=]\s*(\d+)/i.exec(flat);
	if (inSeconds) return sane(new Date(now.getTime() + Number(inSeconds[1]) * 1000), now);

	const tryIn = /(?:try again|resets?) in ((?:\d+\s*[a-z]+[\s,]*(?:and\s+)?)+)/i.exec(flat);
	if (tryIn) {
		const secs = durationSeconds(tryIn[1]);
		if (secs !== undefined) return sane(new Date(now.getTime() + secs * 1000), now);
	}

	// "resets Dec 8, 3pm (Europe/London)", "resets 3:30pm", "try again at 3:04 PM", "will reset at 15:00"
	const clock = /(?:resets?|try again)\s+(?:at\s+|on\s+)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:\d{4},?\s+)?(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*)\))?/i.exec(flat);
	if (clock) {
		const [, monthName, dayText, hourText, minuteText, ampm, zone] = clock;
		// Sem am/pm e sem minutos, "resets 3" não é hora: é outra coisa.
		if (!ampm && minuteText === undefined) return undefined;
		const hour = hour24(Number(hourText), ampm?.replace(/\./g, ''));
		const minute = minuteText === undefined ? 0 : Number(minuteText);
		if (hour === undefined || minute > 59) return undefined;
		const month = monthName ? MONTHS.indexOf(monthName.toLowerCase()) : -1;
		if (monthName && month < 0) return undefined;
		const date = month >= 0 ? { month, day: Number(dayText) } : undefined;
		const tz = zone && wallClock(now, zone) ? zone : localZone();
		return sane(nextWallTime(now, tz, hour, minute, date), now);
	}
	return undefined;
}
