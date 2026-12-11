import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { FakeProvider } from '../src/providers/fake';
import { createJob, runJob } from '../src/runner';
import type { ProviderId } from '../src/types';
import { context, git, makeRepo, planJson, project, read, step } from './helpers';

for (const first of ['claude', 'codex'] as ProviderId[]) {
	const second = first === 'claude' ? 'codex' : 'claude';
	for (const kind of ['step', 'repair'] as const) {
		test(`${kind}: ${first} hands partial tracked, deleted and new files to ${second}`, async () => {
			const cwd = makeRepo();
			fs.writeFileSync(path.join(cwd, 'a.txt'), 'original');
			fs.writeFileSync(path.join(cwd, 'delete.txt'), 'obsolete');
			git(cwd, 'add', '.');
			git(cwd, 'commit', '-qm', 'fixtures');
			const plan = planJson([step('1', ['a.txt', 'new.txt', 'delete.txt'])]);
			const source = new FakeProvider({ id: first, script: (p) => {
				if (p.kind === 'plan') return { output: plan };
				if (kind === 'repair' && p.kind === 'step') return { files: { 'a.txt': 'broken' } };
				return { files: { 'a.txt': 'partial', 'new.txt': 'keep me', 'delete.txt': null }, quota: true,
					usage: { inputTokens: 100, outputTokens: 20 } };
			} });
			const target = new FakeProvider({ id: second, script: (p) => {
				assert.equal(p.kind, kind);
				assert.equal(read(cwd, 'a.txt'), 'partial');
				assert.equal(read(cwd, 'new.txt'), 'keep me');
				assert.equal(read(cwd, 'delete.txt'), null);
				assert.match(p.diff ?? '', /\+partial/);
				assert.match(p.diff ?? '', /\+keep me/);
				assert.match(p.diff ?? '', /-obsolete/);
				assert.ok(p.prompt.includes(`${first} started this work and hit its quota`));
				return { files: { 'a.txt': 'finished' } };
			} });
			const ctx = context(cwd, [source, target], project(['a.txt=finished', 'new.txt=keep me']));
			const job = await runJob(ctx, await createJob(ctx, 'finish', first));
			assert.equal(job.state, 'passed', job.reason);
			assert.equal(job.steps[0].attempts, 0);
			assert.equal(job.repairCycles, kind === 'repair' ? 1 : 0);
			assert.equal(job.budget.discardedInputTokens, undefined);
			assert.equal(git(cwd, 'status', '--porcelain'), '');
		});

		for (const outcome of ['quota', 'failure', 'unavailable'] as const) {
			test(`${kind}: ${outcome} after handover discards with a backup and accounts for both calls`, async () => {
				const cwd = makeRepo();
				const plan = planJson([step('1', ['a.txt'])]);
				const source = new FakeProvider({ id: first, script: (p) => p.kind === 'plan' ? { output: plan }
					: kind === 'repair' && p.kind === 'step' ? { files: { 'a.txt': 'broken' } }
					: { files: { 'a.txt': 'partial' }, quota: true, usage: { inputTokens: 100, outputTokens: 20 } } });
				let calls = 0;
				const target = new FakeProvider({ id: second, unavailable: outcome === 'unavailable' ? 'missing' : undefined, script: (p) => {
					if (++calls === 1) {
						assert.equal(read(cwd, 'a.txt'), 'partial');
						assert.match(p.diff ?? '', /partial/);
					} else assert.equal(read(cwd, 'a.txt'), kind === 'repair' ? 'broken' : null);
					return { quota: outcome === 'quota', exitCode: 1, stderr: 'worker error', usage: { inputTokens: 50, outputTokens: 10 } };
				} });
				const ctx = context(cwd, [source, target], project(['a.txt=finished'], { maxRepairCycles: 1 }));
				const job = await runJob(ctx, await createJob(ctx, 'finish', first));
				assert.equal(job.state, outcome === 'failure' ? 'needs_human' : 'blocked_quota');
				assert.equal(read(cwd, 'a.txt'), kind === 'repair' ? 'broken' : null);
				assert.equal(job.budget.discardedInputTokens, 100 + calls * 50);
				assert.equal(git(cwd, 'status', '--porcelain'), '');
				const runs = path.join(cwd, '.orquestra', 'jobs', `${job.id}.runs`);
				const backup = fs.readdirSync(runs).find((n) => n.startsWith('discarded-'));
				assert.ok(backup);
				assert.equal(fs.readFileSync(path.join(runs, backup, 'a.txt'), 'utf8'), 'partial');
			});
		}
	}
}

test('quota during a fix hands over all edits and keeps usage when the next model finishes', async () => {
	const cwd = makeRepo();
	let calls = 0;
	const source = new FakeProvider({ id: 'claude', script: (p) => {
		if (p.kind === 'plan') return { output: planJson([step('1', ['a.txt'])]) };
		if (++calls === 1) return { hitTurnLimit: true, files: { 'a.txt': 'first edit' }, usage: { inputTokens: 100, outputTokens: 10 } };
		assert.match(p.diff ?? '', /first edit/);
		return { quota: true, files: { 'a.txt': 'fix edit' }, usage: { inputTokens: 50, outputTokens: 5 } };
	} });
	const target = new FakeProvider({ id: 'codex', script: (p) => {
		assert.equal(read(cwd, 'a.txt'), 'fix edit');
		assert.match(p.diff ?? '', /fix edit/);
		return { files: { 'a.txt': 'finished' } };
	} });
	const ctx = context(cwd, [source, target], project(['a.txt=finished']));
	const job = await runJob(ctx, await createJob(ctx, 'finish'));
	assert.equal(job.state, 'passed', job.reason);
	assert.equal(job.budget.discardedInputTokens, undefined);
	assert.equal(job.steps[0].attempts, 0);
});

test('a quota handover removes files outside the step before the next model sees them', async () => {
	const cwd = makeRepo();
	const source = new FakeProvider({ id: 'claude', script: (p) => p.kind === 'plan'
		? { output: planJson([step('1', ['a.txt'])]) }
		: { files: { 'a.txt': 'partial', 'stray.txt': 'outside' }, quota: true } });
	const target = new FakeProvider({ id: 'codex', script: (p) => {
		assert.equal(read(cwd, 'stray.txt'), null);
		assert.doesNotMatch(p.diff ?? '', /outside/);
		return { files: { 'a.txt': 'finished' } };
	} });
	const ctx = context(cwd, [source, target], project(['a.txt=finished']));
	assert.equal((await runJob(ctx, await createJob(ctx, 'finish'))).state, 'passed');
});

test('a quota hit with denied edits stops before handing them to another model', async () => {
	const cwd = makeRepo();
	const source = new FakeProvider({ id: 'claude', script: (p) => p.kind === 'plan'
		? { output: planJson([step('1', ['a.txt'])]) }
		: { files: { 'a.txt': 'partial', '.env': 'secret' }, quota: true } });
	const target = new FakeProvider({ id: 'codex', script: () => ({}) });
	const ctx = context(cwd, [source, target], project(['a.txt=finished']));
	const job = await runJob(ctx, await createJob(ctx, 'finish'));
	assert.equal(job.reasonCode, 'denied_files');
	assert.equal(target.calls.length, 0);
	assert.equal(git(cwd, 'status', '--porcelain'), '');
});
