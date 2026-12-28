import { loadQuotaFixtures, matchesQuotaFixtures } from './providers/quota';
export { parseResetAt } from './reset';

const fixtures = { claude: loadQuotaFixtures('claude'), codex: loadQuotaFixtures('codex') };

export function isChatQuota(provider: 'claude' | 'codex', text: string): boolean {
	return matchesQuotaFixtures(text.replace(/^API Error:\s*/i, ''), fixtures[provider], 'startsWith');
}
