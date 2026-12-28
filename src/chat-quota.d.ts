// scripts/build.cjs compila o mesmo detector de cota e relógio da CLI para o chat.
export function isChatQuota(provider: 'claude' | 'codex', text: string): boolean;
export function parseResetAt(text: string, now: Date): Date | undefined;
