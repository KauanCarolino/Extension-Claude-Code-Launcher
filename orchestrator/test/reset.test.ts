// Quando a cota volta: o horário lido da mensagem de limite, gravado no job e mostrado no status.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resumeAt } from '../src/job';
import { FakeProvider } from '../src/providers/fake';
import { parseResetAt } from '../src/reset';
import { createJob, resumeJob, runJob } from '../src/runner';
import { formatStatus } from '../src/status';
import { clock, context, makeRepo, planJson, project, step } from './helpers';

const NOW = new Date('2026-12-04T12:00:00Z');
const iso = (text: string, now = NOW) => parseResetAt(text, now)?.toISOString();

test('resume uses the provider whose quota reset and preserves the later block', async () => {
	const cwd = makeRepo();
	const time = clock(NOW.getTime());
	const claude = new FakeProvider({ id: 'claude', script: (p) => p.kind === 'plan'
		? { output: planJson([step('1', ['a.txt'])]) }
		: { quota: true, stderr: 'resets_in_seconds=3600' } });
	const codex = new FakeProvider({ id: 'codex', script: (_p, call) => call === 1
		? { quota: true, stderr: 'resets_in_seconds=60' }
		: { files: { 'a.txt': 'A' } } });
	const ctx = context(cwd, [claude, codex], project(['a.txt=A']), { now: time.now });
	const blocked = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(resumeAt(blocked)?.getTime(), NOW.getTime() + 60_000);
	const early = await resumeJob(ctx, blocked.id);
	assert.equal(early.state, 'blocked_quota');
	assert.equal(codex.calls.length, 1);
	time.advance(91_000);
	const resumed = await resumeJob(ctx, blocked.id);
	assert.equal(resumed.state, 'passed', resumed.reason);
	assert.equal(claude.calls.length, 2, 'only planning and the first worker call ran on Claude');
	assert.equal(resumed.quota.claude?.resetsAt, blocked.quota.claude?.resetsAt);
});

test('reset: a clock time with its time zone, today or tomorrow', () => {
	// São Paulo fica em UTC-3 o ano todo.
	assert.equal(iso("You've hit your 5-hour limit · resets 3pm (America/Sao_Paulo)"), '2026-12-04T18:00:00.000Z');
	assert.equal(iso('resets 10am (America/Sao_Paulo)'), '2026-12-04T13:00:00.000Z');
	assert.equal(iso('resets 10am (America/Sao_Paulo)', new Date('2026-12-04T14:00:00Z')), '2026-12-05T13:00:00.000Z', 'past today: tomorrow');
	assert.equal(iso('Your limit will reset at 3:30 PM (UTC)'), '2026-12-04T15:30:00.000Z');
	assert.equal(iso('resets 12am (UTC)'), '2026-12-05T00:00:00.000Z', 'midnight is the next one');
	// Horário de verão em Nova York em julho: UTC-4.
	assert.equal(iso('resets 3pm (America/New_York)', new Date('2026-07-01T12:00:00Z')), '2026-07-01T19:00:00.000Z');
});

test('reset: a date, a duration, a timestamp', () => {
	assert.equal(iso('weekly limit · resets Dec 8, 10:30am (Europe/London)'), '2026-12-08T10:30:00.000Z');
	assert.equal(iso('resets Jan 2, 9am (UTC)'), '2027-01-02T09:00:00.000Z', 'a date already past is next year');
	assert.equal(iso("You've hit your usage limit. Upgrade to Pro, or try again in 2 hours 5 minutes."), '2026-12-04T14:05:00.000Z');
	// O Codex escreve a data com ordinal e ano quando a volta é noutro dia, no fuso da máquina.
	assert.equal(iso('or try again at Dec 26th, 2026 3:05 PM.'), new Date(2026, 11, 26, 15, 5).toISOString());
	assert.equal(iso('try again at Jan 1st, 2027 12:30 AM (UTC)'), '2027-01-01T00:30:00.000Z');
	assert.equal(iso('try again in 3 days 1 hour'), '2026-12-07T13:00:00.000Z');
	assert.equal(iso('resets in 45m'), '2026-12-04T12:45:00.000Z');
	assert.equal(iso(`Claude AI usage limit reached|${NOW.getTime() / 1000 + 3600}`), '2026-12-04T13:00:00.000Z');
	assert.equal(iso('{"type":"usage_limit_reached","resets_in_seconds": 7200}'), '2026-12-04T14:00:00.000Z');
	assert.equal(iso('{"resets_at":"2026-12-04T18:00:00Z"}'), '2026-12-04T18:00:00.000Z');
});

test('reset: a local clock time without a zone uses the machine zone', () => {
	const expected = new Date(NOW);
	expected.setHours(15, 0, 0, 0);
	if (expected.getTime() <= NOW.getTime() - 60_000) expected.setDate(expected.getDate() + 1);
	assert.equal(iso('try again at 3:00 PM'), expected.toISOString());
	assert.equal(iso('resets at 15:00'), expected.toISOString());
});

test('reset: no time, nonsense and the far future give nothing', () => {
	assert.equal(iso("You've hit your usage limit. Try again later."), undefined);
	assert.equal(iso('resets 3'), undefined, 'a bare number is not a time');
	assert.equal(iso('resets 13pm'), undefined);
	assert.equal(iso('usage limit reached|1000000000'), undefined, 'in the past');
	assert.equal(iso('try again in 90 days'), undefined, 'more than a month ahead');
	assert.equal(iso('resets 3pm (Not/AZone)'), parseResetAt('resets 3pm', NOW)?.toISOString(), 'an unknown zone falls back to the local one');
	assert.equal(iso(''), undefined);
});

test('reset: the job keeps when the quota comes back, and status says it', async () => {
	const cwd = makeRepo();
	const time = clock(NOW.getTime());
	const claude = new FakeProvider({
		id: 'claude',
		script: (p) => (p.kind === 'plan' ? { output: planJson([step('1', ['a.txt'])]) } : { quota: true, stderr: 'resets 3pm (America/Sao_Paulo)' }),
	});
	const ctx = context(cwd, [claude], project(['a.txt=A']), { now: time.now });
	const job = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(job.state, 'blocked_quota');
	assert.equal(job.quota.claude?.resetsAt, '2026-12-04T18:00:00.000Z');
	assert.equal(resumeAt(job)?.toISOString(), '2026-12-04T18:00:00.000Z');
	assert.match(formatStatus(job, NOW), /Quota: {3}claude — .*; resets at 2026-12-04T18:00:00\.000Z/);
	assert.equal(resumeAt({ ...job, state: 'running' }), undefined, 'only a job paused by quota has a time to resume');
});
