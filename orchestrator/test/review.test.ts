// Revisão cruzada (`review` no projeto): o outro modelo lê o branch testado, e o que ele achar vira reparo ou aviso.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { parseReviewReply } from '../src/plan';
import { parseProject } from '../src/project';
import type { ProjectConfig } from '../src/types';
import { prBody } from '../src/pr';
import type { Publisher } from '../src/pr';
import { FakeProvider, type FakeScript } from '../src/providers/fake';
import { createJob, planJob, resumeJob, runJob } from '../src/runner';
import { formatStatus } from '../src/status';
import { context, git, makeRepo, planJson, project, read, step } from './helpers';

const PLAN = planJson([step('1', ['a.txt', 'b.txt'])]);
const APPROVED = '{"approved":true}';
const PROBLEMS = '{"approved":false,"problems":["b.txt is missing the footer the request asked for"]}';

/** Claude planeja e escreve; o roteiro da revisão é do Codex. */
function pair(review: FakeScript, repair: FakeScript = () => ({ files: { 'b.txt': 'footer' } })) {
	const claude = new FakeProvider({
		id: 'claude',
		script: (p, n) => (p.kind === 'plan' ? { output: PLAN } : p.kind === 'repair' ? repair(p, n) : p.kind === 'review' ? { output: APPROVED } : { files: { 'a.txt': 'A' } }),
	});
	const codex = new FakeProvider({ id: 'codex', script: review });
	return { claude, codex };
}

test('review: the reply is read strictly', () => {
	assert.deepEqual(parseReviewReply('```json\n{"approved":true}\n```'), { approved: true, problems: [] });
	assert.deepEqual(parseReviewReply('{"approved":false,"problems":["x"," x ","",  "y"]}'), { approved: false, problems: ['x', 'y'] });
	assert.deepEqual(parseReviewReply('{"approved":true,"problems":["but this"]}'), { approved: false, problems: ['but this'] }, 'problems mean not approved');
	assert.equal(parseReviewReply(`{"approved":false,"problems":${JSON.stringify(['1', '2', '3', '4', '5', '6', '7'])}}`).problems.length, 5);
	assert.throws(() => parseReviewReply('{"approved":false}'), /must list the problems/);
	assert.throws(() => parseReviewReply('{"ok":true}'), /approved must be/);
	assert.throws(() => parseReviewReply('looks good to me'), /invalid JSON/);
});

test('review: the other model reads the tested branch, read-only, and approves', async () => {
	const cwd = makeRepo();
	const { claude, codex } = pair(() => ({ output: APPROVED }));
	const ctx = context(cwd, [claude, codex], project(['a.txt=A'], { review: true }));
	const job = await runJob(ctx, await createJob(ctx, 'write a and b'));
	assert.equal(job.state, 'passed', job.reason);
	const review = codex.calls.find((c) => c.kind === 'review');
	assert.ok(review, 'codex reviewed, since claude wrote the steps');
	assert.equal(review.readOnly, true);
	assert.match(review.prompt, /Request: write a and b/);
	assert.match(review.prompt, /\+A/, 'the branch diff goes to the reviewer');
	assert.deepEqual([job.review?.provider, job.review?.approved, job.review?.sha], ['codex', true, job.lastTest?.sha]);
	assert.match(formatStatus(job, new Date()), /Review: {2}approved by codex/);
	assert.match(prBody(job), /## Review\n\nReviewed and approved by codex\./);
});

test('review: problems become one repair, the test runs again, and a second review approves', async () => {
	const cwd = makeRepo();
	const { claude, codex } = pair((_p, n) => ({ output: n === 1 ? PROBLEMS : APPROVED }));
	const ctx = context(cwd, [claude, codex], project(['a.txt=A'], { review: true }));
	const job = await runJob(ctx, await createJob(ctx, 'write a and b'));
	assert.equal(job.state, 'passed', job.reason);
	assert.equal(job.reviewRounds, 2);
	assert.equal(job.repairCycles, 1);
	assert.equal(job.review?.approved, true);
	const repair = claude.calls.find((c) => c.kind === 'repair');
	assert.ok(repair);
	assert.match(repair.prompt, /a review of the branch found these problems[^\n]*\n- b\.txt is missing the footer/i);
	assert.doesNotMatch(repair.prompt, /The project test failed/);
	assert.equal(git(cwd, 'log', '-1', '--format=%s', job.branch), 'Repair 1: address the review');
	assert.equal(git(cwd, 'show', `${job.branch}:b.txt`), 'footer');
});

test('review: a repair cut short by quota runs on resume, without paying for the first review again', async () => {
	const cwd = makeRepo();
	let full = true;
	const { claude, codex } = pair(
		(p) => (p.kind === 'repair' ? { quota: true } : { output: codex.calls.filter((c) => c.kind === 'review').length === 1 ? PROBLEMS : APPROVED }),
		() => (full ? { quota: true } : { files: { 'b.txt': 'footer' } }),
	);
	const ctx = context(cwd, [claude, codex], project(['a.txt=A'], { review: true }));
	const paused = await runJob(ctx, await createJob(ctx, 'write a and b'));
	assert.deepEqual([paused.state, paused.reviewRounds, paused.repairCycles], ['blocked_quota', 1, 0]);
	full = false;
	const job = await resumeJob(ctx, paused.id);
	assert.equal(job.state, 'passed', job.reason);
	assert.equal(git(cwd, 'show', `${job.branch}:b.txt`), 'footer');
	assert.deepEqual([job.review?.approved, job.reviewRounds, job.repairCycles], [true, 2, 1]);
	assert.equal(codex.calls.filter((c) => c.kind === 'review').length, 2, 'one review of each commit');
});

test('review: a repair that stopped for the person is not tried again on resume; the problems stay in view', async () => {
	const cwd = makeRepo();
	const { claude, codex } = pair(() => ({ output: PROBLEMS }), () => ({ files: { 'outside.txt': 'x' } }));
	const ctx = context(cwd, [claude, codex], project(['a.txt=A'], { review: true }));
	const stopped = await runJob(ctx, await createJob(ctx, 'write a and b'));
	assert.deepEqual([stopped.state, stopped.reasonCode], ['needs_human', 'outside_files']);
	const job = await resumeJob(ctx, stopped.id);
	assert.equal(job.state, 'passed', job.reason);
	assert.equal(job.review?.approved, false);
	assert.equal(claude.calls.filter((c) => c.kind === 'repair').length, 1);
	assert.equal(codex.calls.length, 1);
});

test('review: problems that remain hold the pull request back until the person decides', async () => {
	const cwd = makeRepo();
	const { claude, codex } = pair(() => ({ output: PROBLEMS }));
	let opened = 0;
	const publisher: Publisher = { available: async () => ({ ok: true }), open: async () => ({ url: `https://github.com/o/r/pull/${++opened}`, reused: false }) };
	const ctx = context(cwd, [claude, codex], project(['a.txt=A'], { review: true, maxRepairCycles: 0 }), { publisher });
	const job = await runJob(ctx, await createJob(ctx, 'write a and b'), { pr: true });
	assert.equal(job.state, 'passed');
	assert.equal(opened, 0, 'no pull request on its own');
	assert.match(job.prError ?? '', /the review found problems/);
	assert.match(formatStatus(job, new Date()), /Review: {2}codex found problems:\n {2}- b\.txt is missing the footer/);
	assert.match(prBody(job), /codex found problems that were left for the person to judge:\n\n- b\.txt is missing/);
	// Só `--pr` é a decisão da pessoa: um `resume` sem ele deixa o PR retido.
	assert.equal((await resumeJob(ctx, job.id)).state, 'passed');
	assert.equal(opened, 0, 'a plain resume does not open the held pull request');
	assert.equal((await resumeJob(ctx, job.id, { pr: true })).state, 'pr_open');
	assert.equal(opened, 1);
});

test('review: models.<cli>.review picks the reviewer model, and without it the plan model reviews', async () => {
	const reviewModel = async (models: ProjectConfig['models']) => {
		const pairOf = pair(() => ({ output: APPROVED }));
		const ctx = context(makeRepo(), [pairOf.claude, pairOf.codex], project(['a.txt=A'], { review: true, models }));
		const job = await runJob(ctx, await createJob(ctx, 'write a'));
		assert.equal(job.state, 'passed', job.reason);
		return pairOf.codex.calls.find((c) => c.kind === 'review')?.model;
	};
	assert.equal(parseProject({ models: { codex: { review: 'gpt-5' } } }).models.codex?.review, 'gpt-5');
	assert.equal(await reviewModel({ codex: { plan: 'gpt-5-plan', review: 'gpt-5-review' } }), 'gpt-5-review');
	assert.equal(await reviewModel({ codex: { plan: 'gpt-5-plan' } }), 'gpt-5-plan');
});

test('review: no other model, quota or a bad reply never stop the job', async () => {
	// Só o Claude: ele revisa o que escreveu, e diz isso no log.
	let cwd = makeRepo();
	const solo = pair(() => ({ output: APPROVED })).claude;
	const lines: string[] = [];
	let ctx = context(cwd, [solo], project(['a.txt=A'], { review: true }), { log: (m) => lines.push(m) });
	let job = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(job.review?.provider, 'claude');
	assert.ok(lines.some((l) => /the same model that wrote the steps/.test(l)));

	// Codex sem cota na revisão: o Claude revisa no lugar, e a tarefa termina.
	cwd = makeRepo();
	let models = pair(() => ({ quota: true, stderr: 'try again in 2 hours' }));
	ctx = context(cwd, [models.claude, models.codex], project(['a.txt=A'], { review: true }));
	job = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(job.state, 'passed', job.reason);
	assert.equal(job.review?.provider, 'claude');
	assert.ok(job.quota.codex?.resetsAt, 'the quota is noted, with its reset time');

	// Resposta que não é o JSON pedido: sem revisão, com o motivo nos eventos.
	cwd = makeRepo();
	models = pair(() => ({ output: 'Looks fine to me!' }));
	ctx = context(cwd, [models.claude, models.codex], project(['a.txt=A'], { review: true }));
	job = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(job.state, 'passed');
	assert.equal(job.review, undefined);
	assert.ok(job.events.some((e) => /review skipped: the reviewer did not reply as asked/.test(e.note ?? '')));
});

test('review: a file the person saves during the review stops the job and is kept', async () => {
	const cwd = makeRepo();
	const save = (p: { cwd: string }) => fs.writeFileSync(path.join(p.cwd, 'a.txt'), 'my fix\n');
	const { claude, codex } = pair(() => ({ output: APPROVED, during: save }));
	const ctx = context(cwd, [claude, codex], project(['a.txt=A'], { review: true }));
	const job = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(job.state, 'needs_human');
	assert.equal(job.reasonCode, 'review_edited');
	assert.match(job.reason ?? '', /files changed while the reviewer was reading \(a\.txt\)/);
	assert.equal(read(cwd, 'a.txt'), 'my fix\n', 'nothing was reset in the person\'s checkout');
});

test('review: off by default, no call is made', async () => {
	const cwd = makeRepo();
	const { claude, codex } = pair(() => ({ output: APPROVED }));
	const ctx = context(cwd, [claude, codex], project(['a.txt=A']));
	const job = await runJob(ctx, await createJob(ctx, 'write a'));
	assert.equal(job.state, 'passed');
	assert.equal([...claude.calls, ...codex.calls].filter((c) => c.kind === 'review').length, 0);
});

test('team: Claude plans, Codex implements after confirmation, Claude reviews the tested diff', async () => {
	const { claude, codex } = pair(() => ({ files: { 'a.txt': 'A' } }));
	const ctx = context(makeRepo(), [claude, codex], project(['a.txt=A'], { review: false, defaultProvider: 'codex' }));
	const job = await createJob(ctx, 'write a', 'team');
	await planJob(ctx, job);
	assert.deepEqual(claude.calls.map((c) => c.kind), ['plan']);
	assert.equal(codex.calls.length, 0);
	assert.equal(job.planConfirmed, false);
	const finished = await resumeJob(ctx, job.id);
	assert.equal(finished.state, 'passed', finished.reason);
	assert.equal(finished.steps[0].provider, 'codex');
	assert.deepEqual(claude.calls.map((c) => c.kind), ['plan', 'review']);
	assert.match(claude.calls[1].prompt, /\+A/);
	assert.equal(finished.review?.sha, finished.lastTest?.sha);
	assert.equal(ctx.project.review, false);
});

test('team: a solo agent cannot approve its own work or publish automatically', async () => {
	const { claude } = pair(() => ({}));
	const publisher: Publisher = { available: async () => ({ ok: true }), open: async () => assert.fail('unexpected PR') };
	const ctx = context(makeRepo(), [claude], project(['a.txt=A']), { publisher });
	const job = await runJob(ctx, await createJob(ctx, 'write a', 'team'), { pr: true });
	assert.equal(job.state, 'passed', job.reason);
	assert.equal(job.review, undefined);
	assert.match(job.prError ?? '', /no cross review/);
	assert.match(formatStatus(job, new Date()), /No cross review/);
});
