'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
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
