#!/usr/bin/env node
// Binário falso do `claude` para os testes do adapter: imita versão, parser de flags e a saída JSON do `-p`.
// Comportamento por variável: FAKE_CLAUDE_VERSION, FAKE_CLAUDE_REJECT, FAKE_CLAUDE_MODE, FAKE_CLAUDE_LOG.
'use strict';
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const env = process.env;

if (args.includes('--version')) {
	process.stdout.write(`${env.FAKE_CLAUDE_VERSION || '2.1.332 (Claude Code)'}\n`);
	process.exit(0);
}

const WITH_VALUE = new Set(['--input-format', '--output-format', '--max-turns', '--permission-prompts', '--permission-mode', '--tools', '--allowedTools', '--disallowedTools', '--model']);
const BOOL = new Set(['-p', '--no-session-persistence', '--verbose']);
const opts = {};
for (let i = 0; i < args.length; i++) {
	const a = args[i];
	if (a === env.FAKE_CLAUDE_REJECT || (!WITH_VALUE.has(a) && !BOOL.has(a))) {
		process.stderr.write(`error: unknown option '${a}'\n`);
		process.exit(1);
	}
	if (WITH_VALUE.has(a)) opts[a] = args[++i];
	else opts[a] = true;
}

const prompt = fs.readFileSync(0, 'utf8');
if (env.FAKE_CLAUDE_LOG) {
	fs.appendFileSync(
		env.FAKE_CLAUDE_LOG,
		`${JSON.stringify({ args, prompt, cwd: process.cwd(), apiKey: Boolean(env.ANTHROPIC_API_KEY), nested: Boolean(env.CLAUDECODE) })}\n`,
	);
}

const stream = opts['--output-format'] === 'stream-json';
if (stream && !opts['--verbose']) {
	// O Claude Code de verdade recusa stream-json no -p sem --verbose.
	process.stderr.write('Error: When using --print, --output-format=stream-json requires --verbose\n');
	process.exit(1);
}
const model = opts['--model'] || 'claude-sonnet-5-5';

/** No stream-json, eventos antes do resultado: o init e, no worker, uma chamada de ferramenta. */
function events(toolUse) {
	if (!stream) return;
	process.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', model, cwd: process.cwd() })}\n`);
	if (toolUse) {
		const message = { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'tu_1', name: toolUse.name, input: toolUse.input }] };
		process.stdout.write(`${JSON.stringify({ type: 'assistant', message })}\n`);
		process.stdout.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'file text' }] } })}\n`);
	}
}

function reply(obj, code = 0) {
	const usage = { input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 20 };
	const modelUsage = { [model]: { inputTokens: 100, outputTokens: 20 }, 'claude-haiku-5-5': { inputTokens: 10, outputTokens: 1 } };
	process.stdout.write(`${JSON.stringify({ type: 'result', num_turns: 2, usage, modelUsage, ...obj })}\n`);
	process.exit(code);
}

const mode = env.FAKE_CLAUDE_MODE || 'fix';
if (mode === 'hang') {
	// Fica rodando até alguém matar: o teste do "Parar" confere que a CLI leva o modelo junto.
	if (env.FAKE_CLAUDE_PIDFILE) fs.writeFileSync(env.FAKE_CLAUDE_PIDFILE, String(process.pid));
	setInterval(() => {}, 1000);
	return;
}
if (mode === 'garbage') {
	process.stdout.write('not json at all\n');
	process.exit(0);
}
if (mode === 'error') {
	reply({ subtype: 'success', is_error: true, result: 'Something unexpected went wrong (usage-ish words: limit 429)' }, 1);
}

const readOnly = opts['--tools'] === 'Read,Glob,Grep';
// Linha que o Claude Code 2.x monta quando a janela de 5 horas acaba.
const QUOTA = "You've hit your 5-hour limit · resets 3pm (America/Sao_Paulo)";
if (mode === 'quota' || (mode === 'quota-worker' && !readOnly)) {
	reply({ subtype: 'success', is_error: true, result: QUOTA }, 1);
}
if (mode === 'max-turns' && !readOnly) {
	events({ name: 'Read', input: { file_path: path.join(process.cwd(), 'math.js') } });
	reply({ subtype: 'error_max_turns', is_error: true, num_turns: Number(opts['--max-turns']) + 1, errors: ['Reached maximum number of turns'] }, 1);
}
if (mode === 'questions' && readOnly) {
	events();
	reply({ subtype: 'success', is_error: false, result: JSON.stringify({ questions: ['Which file holds add()?'] }) });
}
if (readOnly) {
	events({ name: 'Glob', input: { pattern: '**/*.js' } });
	const plan = {
		goal: 'add() returns the sum',
		steps: [{ id: '1', title: 'Fix add in math.js', files: ['math.js'], doneWhen: 'node --test passes', confidence: 0.9, risk: 'low' }],
	};
	reply({ subtype: 'success', is_error: false, result: `Here is the plan:\n${JSON.stringify(plan)}` });
}

const file = path.join(process.cwd(), 'math.js');
events({ name: 'Edit', input: { file_path: file, old_string: 'a - b', new_string: 'a + b' } });
fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('a - b', 'a + b'));
reply({ subtype: 'success', is_error: false, result: 'Fixed add in math.js.' });
