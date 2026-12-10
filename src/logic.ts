// Regras puras, sem a API do editor: dá para testar com `node --test` (ver test/).

export interface Snapshot {
	exists: boolean;
	text: string | null;
	large: boolean;
	/** sha1 do texto, guardado em launcher-changes/blobs/<hash>.txt (log a partir da 0.7). */
	hash?: string | null;
}

export interface RawEntry {
	id: string;
	time: string;
	session?: string | null;
	tool?: string | null;
	file: string;
	before: Snapshot | null;
	after: Snapshot | null;
	reason?: string | null;
	transcript?: string | null;
	toolUseId?: string | null;
}

export type Status = 'accepted' | 'rejected';

/** Windows e macOS não diferenciam maiúsculas no caminho; Linux diferencia. */
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';

/**
 * Chave estável de um arquivo: barras diferentes contam como o mesmo caminho e,
 * onde o sistema de arquivos não diferencia maiúsculas, letras também.
 */
export function fileKey(file: string, caseInsensitive = CASE_INSENSITIVE_FS): string {
	const slashes = file.replace(/\\/g, '/');
	return caseInsensitive ? slashes.toLowerCase() : slashes;
}

const BLOB_HASH = /^[0-9a-f]{40}$/;

/** Hash de blob válido (evita montar caminhos com texto qualquer vindo do log). */
export function isBlobHash(hash: unknown): hash is string {
	return typeof hash === 'string' && BLOB_HASH.test(hash);
}

/**
 * Snapshot com o texto preenchido a partir do blob, quando o log guarda só o
 * hash. Sem o blob, o texto fica null e o snapshot conta como desconhecido.
 */
export function resolveSnapshot(snapshot: Snapshot | null, getBlob: (hash: string) => string | undefined): Snapshot | null {
	if (!snapshot || snapshot.text !== null || !snapshot.exists || snapshot.large || !isBlobHash(snapshot.hash)) {
		return snapshot;
	}
	return { ...snapshot, text: getBlob(snapshot.hash) ?? null };
}

/** Hashes de blob citados nas linhas do log (ou de qualquer JSON com snapshots `before`/`after`). */
export function referencedBlobs(lines: readonly string[]): Set<string> {
	const hashes = new Set<string>();
	for (const line of lines) {
		if (!line.trim()) {
			continue;
		}
		try {
			const entry = JSON.parse(line) as Partial<RawEntry>;
			for (const snapshot of [entry.before, entry.after]) {
				if (snapshot && isBlobHash(snapshot.hash)) {
					hashes.add(snapshot.hash);
				}
			}
		} catch {
			// Linha incompleta: o hook pode estar escrevendo.
		}
	}
	return hashes;
}

export interface ActiveChat {
	/** Conversas cujo título coincide com o da aba em foco. Mais de uma quando há títulos repetidos. */
	sessions: string[];
	title: string;
	/** Conversas identificadas por outras abas de chat abertas; só as mudanças delas podem ficar ocultas. */
	elsewhere: string[];
}

export interface ChatSessionCandidate { id: string; title: string; updated: number; aliases?: readonly string[] }

/** A aba oficial mostra no máximo 25 caracteres: os 24 primeiros seguidos de "…" (webview da extensão oficial). */
const OFFICIAL_TAB_TITLE_MAX = 25;
const ELLIPSIS = '…';
/** Rótulo da aba oficial antes da primeira mensagem: não identifica conversa nenhuma. */
const OFFICIAL_EMPTY_TAB_LABEL = 'Claude Code';
const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Conversas que podem estar por trás de um rótulo de aba, da mais recente para a mais antiga. */
export function sessionsForTabLabel(label: string, sessions: readonly ChatSessionCandidate[]): string[] {
	const exact = normalize(label);
	if (!exact || exact === OFFICIAL_EMPTY_TAB_LABEL) { return []; }
	const cut = label.length <= OFFICIAL_TAB_TITLE_MAX && label.endsWith(ELLIPSIS) ? label.slice(0, -ELLIPSIS.length) : undefined;
	const fits = (candidate: string): boolean => normalize(candidate) === exact
		|| cut !== undefined && cut.length > 0 && candidate.length > cut.length && (candidate.startsWith(cut) || normalize(candidate).startsWith(normalize(cut)));
	const matches = sessions.filter((session) => [session.title, ...(session.aliases ?? [])].some(fits))
		.sort((a, b) => b.updated - a.updated);
	return [...new Set(matches.map((session) => session.id))];
}

/**
 * Associa a aba em foco às conversas gravadas pelo título, único dado que a aba expõe.
 * Títulos repetidos não são desempatados: todas as conversas com aquele título entram.
 * `otherLabels` são os rótulos das demais abas de chat abertas; as conversas delas formam `elsewhere`.
 * Sem correspondência, devolve null e o painel mostra tudo.
 */
export function matchChatSessions(label: string, sessions: readonly ChatSessionCandidate[], otherLabels: readonly string[] = []): ActiveChat | null {
	const focused = sessionsForTabLabel(label, sessions);
	if (!focused.length) { return null; }
	const elsewhere = new Set(otherLabels.flatMap((other) => sessionsForTabLabel(other, sessions)));
	for (const id of focused) { elsewhere.delete(id); }
	return { sessions: focused, title: normalize(label), elsewhere: [...elsewhere] };
}
