import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { cashCreditCents, cashDaySelection, cashOpenCents, cashOpenDays, cashReceiveItems, cashRemainingAfter } from '../src/lib/earnings/cash-open.ts';
import type { CashCollection } from '../src/lib/earnings/cash-contract.ts';

const item = (stopKey: string, routeDay: string, orderNumber: string, deliveredAt: string | null, cents: number, coveredCents = 0, settledOn: string | null = null): CashCollection =>
  ({ stopKey, routeDay, routeCode: null, orderNumber, customerName: null, deliveredAt, cents, coveredCents, settledOn });

// Cenário da Task 1 (horários de São Paulo, UTC-3); d3 quitada em 11/12.
const d1 = item('d1', '2026-12-08', 'P5173', '2026-12-08T13:20:00Z', 9690);
const d2 = item('d2', '2026-12-08', 'P5180', '2026-12-08T14:05:00Z', 6690);
const d3 = item('d3', '2026-12-09', 'P5197', '2026-12-09T17:10:00Z', 700, 700, '2026-12-11');
const d4 = item('d4', '2026-12-09', 'P5205', '2026-12-09T19:45:00Z', 10990);
const all = [d2, d4, d1, d3];

test('cashOpenDays: só o que está em aberto, dia mais novo primeiro, com o já recebido do dia', () => {
  const days = cashOpenDays(all);
  assert.deepEqual(days.map(d => d.day), ['2026-12-09', '2026-12-08']);
  assert.deepEqual(days[0].items.map(i => i.stopKey), ['d4']);
  assert.deepEqual(days[0].received, { count: 1, cents: 700 });
  assert.equal(days[0].dueCents, 10990);
  assert.deepEqual(days[1].items.map(i => i.stopKey), ['d1', 'd2']);
  assert.deepEqual(days[1].received, { count: 0, cents: 0 });
  assert.equal(days[1].dueCents, 16380);
});

test('cashOpenDays: dia sem entrega em aberto não aparece; horário nulo por último; empate pela parada; parcial deve o que falta', () => {
  assert.deepEqual(cashOpenDays([d3]), []);
  const a = item('b', '2026-12-08', 'P1', null, 100);
  const b = item('a', '2026-12-08', 'P2', null, 100);
  const c = item('z', '2026-12-08', 'P3', '2026-12-08T13:00:00Z', 100);
  assert.deepEqual(cashOpenDays([a, b, c])[0].items.map(i => i.stopKey), ['z', 'a', 'b']);
  const part = cashOpenDays([item('p', '2026-12-08', 'P4', null, 12060, 6010)])[0];
  assert.equal(part.items[0].dueCents, 6050);
  assert.equal(part.dueCents, 6050);
  assert.deepEqual(part.received, { count: 0, cents: 0 });
});

test('cashDaySelection: nenhuma, algumas ou todas', () => {
  const day = cashOpenDays(all)[1];
  assert.equal(cashDaySelection(day, new Set()), 'none');
  assert.equal(cashDaySelection(day, new Set(['d1'])), 'some');
  assert.equal(cashDaySelection(day, new Set(['d1', 'd2'])), 'all');
  assert.equal(cashDaySelection(day, new Set(['d4'])), 'none');
});

test('cashReceiveItems: todas, por chave e ignorando chave que não está em aberto', () => {
  const days = cashOpenDays(all);
  assert.deepEqual(cashReceiveItems(days, 'all'), [
    { stopKey: 'd4', cents: 10990 }, { stopKey: 'd1', cents: 9690 }, { stopKey: 'd2', cents: 6690 },
  ]);
  assert.deepEqual(cashReceiveItems(days, new Set(['d2', 'd3', 'd4'])), [{ stopKey: 'd4', cents: 10990 }, { stopKey: 'd2', cents: 6690 }]);
});

test('cashRemainingAfter: o que continua em aberto, com os dias em ordem crescente', () => {
  const days = cashOpenDays(all);
  assert.deepEqual(cashRemainingAfter(days, new Set(['d1', 'd2'])), { count: 1, cents: 10990, days: ['2026-12-09'] });
  assert.deepEqual(cashRemainingAfter(days, 'all'), { count: 0, cents: 0, days: [] });
  assert.deepEqual(cashRemainingAfter(days, new Set()), { count: 3, cents: 27370, days: ['2026-12-08', '2026-12-09'] });
});

test('cashOpenCents e cashCreditCents: os campos do banco; sem eles, o pendente positivo em aberto e o negativo crédito', () => {
  assert.deepEqual([cashOpenCents({ pendingCents: 10290, openCents: 10990 }), cashCreditCents({ pendingCents: 10290, creditCents: 700 })], [10990, 700]);
  assert.deepEqual([cashOpenCents({ pendingCents: 11690 }), cashCreditCents({ pendingCents: 11690 })], [11690, 0]);
  assert.deepEqual([cashOpenCents({ pendingCents: -700 }), cashCreditCents({ pendingCents: -700 })], [0, 700]);
  assert.deepEqual([cashOpenCents({ pendingCents: 0 }), cashCreditCents({ pendingCents: 0 })], [0, 0]);
  // null, texto ou número inválido contam como campo que não veio.
  assert.deepEqual([cashOpenCents({ pendingCents: 11690, openCents: null }), cashCreditCents({ pendingCents: -700, creditCents: '700' })], [11690, 700]);
  assert.deepEqual([cashOpenCents({ pendingCents: 11690, openCents: Number.NaN }), cashCreditCents({})], [11690, 0]);
});
