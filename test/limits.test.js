'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { claudeUsage, codexUsage } = require('../out/chat-agents');

test('Claude: janelas de 5 h e da semana; conta sem assinatura não informa limites', () => {
  const response = { rate_limits_available: true, rate_limits: {
    five_hour: { utilization: 65, resets_at: '2026-12-29T16:50:00+00:00' }, seven_day: { utilization: 14, resets_at: null }, seven_day_opus: null } };
  assert.deepEqual(claudeUsage(response), [
    { minutes: 300, percent: 65, resetsAt: Date.parse('2026-12-29T16:50:00Z') }, { minutes: 10080, percent: 14, resetsAt: undefined }]);
  assert.equal(claudeUsage({ ...response, rate_limits_available: false }), undefined);
  assert.equal(claudeUsage({ rate_limits_available: true, rate_limits: null }), undefined);
});

test('Codex: horário em segundos; resposta sem janelas não vira zero', () => {
  const response = { rateLimits: { primary: { usedPercent: 79, windowDurationMins: 300, resetsAt: 1798563138 }, secondary: null } };
  assert.deepEqual(codexUsage(response), [{ minutes: 300, percent: 79, resetsAt: 1798563138000 }]);
  assert.equal(codexUsage({}), undefined);
});

function controller(readUsage) {
  let now = 0;
  const mock = {
    vscode: {
      StatusBarAlignment: { Right: 2 },
      window: { createStatusBarItem: () => ({ show() {}, dispose() {} }) },
      workspace: { getConfiguration: () => ({ get: () => true }), onDidChangeConfiguration: () => ({ dispose() {} }) },
      extensions: { getExtension: (id) => id === 'anthropic.claude-code' ? { extensionPath: '/ext' } : undefined },
    },
    './chat-agents': { readUsage },
    './plugins': { findClaude: async () => '/claude' },
    './i18n': { t: (text) => text },
  };
  const exports = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../out/limits'), 'utf8'), {
    exports, require: (id) => mock[id], Date: class extends Date { static now() { return now; } },
  });
  return { limits: new exports.LimitsController(), advance: (ms) => { now += ms; } };
}

test('uma falha volta a ser consultada após um minuto e um sucesso vale por cinco', async () => {
  let reads = 0;
  const { limits, advance } = controller(async () => {
    if (++reads === 1) { throw new Error('Timeout'); }
    return [{ minutes: 300, percent: reads }];
  });
  await limits.refresh();
  assert.equal(limits.report[0].note, 'Indisponível');
  advance(59_999);
  await limits.refresh();
  assert.equal(reads, 1);
  advance(1);
  await limits.refresh();
  assert.equal(limits.report[0].windows[0].percent, 2);
  advance(299_999);
  await limits.refresh();
  assert.equal(reads, 2);
  advance(1);
  await limits.refresh();
  assert.equal(reads, 3);
  limits.dispose();
});

test('o clique durante uma leitura automática garante uma nova consulta e agrupa outros cliques', async () => {
  let complete, reads = 0;
  const first = new Promise(resolve => { complete = resolve; });
  const { limits } = controller(async () => ++reads === 1 ? first : [{ minutes: 300, percent: 55 }]);
  const auto = limits.refresh();
  const manual = limits.refresh(true);
  assert.equal(limits.refresh(true), manual);
  assert.equal(limits.refresh(), manual);
  complete([{ minutes: 300, percent: 50 }]);
  await auto;
  await manual;
  assert.equal(reads, 2);
  assert.equal(limits.report[0].windows[0].percent, 55);
  limits.dispose();
});

test('depois de três novas tentativas rápidas, uma falha persistente passa a esperar cinco minutos', async () => {
  let reads = 0;
  const { limits, advance } = controller(async () => { reads += 1; throw new Error('Timeout'); });
  await limits.refresh();
  for (let i = 0; i < 3; i += 1) { advance(60_000); await limits.refresh(); }
  assert.equal(reads, 4);
  advance(60_000);
  await limits.refresh();
  assert.equal(reads, 4);
  advance(240_000);
  await limits.refresh();
  assert.equal(reads, 5);
  limits.dispose();
});
