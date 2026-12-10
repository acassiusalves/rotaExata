import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WeeklyDriverWeek } from '../src/lib/earnings/weekly-contract.ts';
import { paymentsByMonth, receivedInMonth, toReceive, weekPaymentState, type DriverWallet } from '../src/lib/earnings/driver-wallet.ts';

function week(partial: Partial<WeeklyDriverWeek> & Pick<WeeklyDriverWeek, 'weekStart'>): WeeklyDriverWeek {
  return { status: 'closed', provisional: false, revision: 1, grossCents: null, balanceCents: 0, closedAt: null, payout: null, ...partial };
}

// Ordem do banco: week_start decrescente.
const wallet: DriverWallet = {
  today: '2026-12-09',
  weeks: [
    week({ weekStart: '2026-12-07', status: 'draft', provisional: true, revision: 0, balanceCents: 38500 }),
    week({ weekStart: '2026-11-30', balanceCents: 92000, closedAt: '2026-12-08T13:00:00Z' }),
    week({ weekStart: '2026-11-23', balanceCents: 81200, closedAt: '2026-11-30T13:00:00Z', payout: { paidOn: '2026-12-02', method: 'pix', cents: 81200 } }),
    week({ weekStart: '2026-11-16', balanceCents: 50000, closedAt: '2026-11-24T13:00:00Z', payout: { paidOn: '2026-11-30', method: 'pix', cents: 50000 } }),
    week({ weekStart: '2026-11-09', balanceCents: -2000, closedAt: '2026-11-17T13:00:00Z' }),
  ],
  advances: [{ id: 'adv-1', weekStart: '2026-11-30', paidOn: '2026-12-03', cents: 10000 }],
};
const byStart = (start: string) => wallet.weeks.find(w => w.weekStart === start)!;

test('a receber soma só semanas fechadas sem pagamento e com saldo positivo', () => {
  assert.deepEqual(toReceive(wallet), { cents: 92000, weeks: [byStart('2026-11-30')] });
});

test('recebido no mês usa a data do pagamento e o mês do banco', () => {
  assert.deepEqual(receivedInMonth(wallet), { cents: 91200, weeks: 1, advances: 1 });
  assert.equal(receivedInMonth(wallet, '2026-11').cents, 50000);
});

test('situação da semana', () => {
  assert.equal(weekPaymentState({ status: 'draft', balanceCents: 38500, payout: null }), 'review');
  assert.equal(weekPaymentState({ status: 'closed', balanceCents: 92000, payout: null }), 'awaiting');
  assert.equal(weekPaymentState({ status: 'closed', balanceCents: 0, payout: null }), 'nothing');
  assert.equal(weekPaymentState({ status: 'closed', balanceCents: -2000, payout: null }), 'negative');
  assert.equal(weekPaymentState({ status: 'closed', balanceCents: 92000, payout: { paidOn: '2026-12-10', method: 'pix', cents: 92000 } }), 'paid');
});

test('pagamentos por mês: dezembro com a semana a receber, o adiantamento e a semana paga; rascunho fora', () => {
  const months = paymentsByMonth(wallet);
  assert.deepEqual(months.map(m => m.month), ['2026-12', '2026-11']);
  assert.deepEqual(months[0].items.map(i => i.kind === 'week' ? i.week.weekStart : 'adv:' + i.advance.paidOn),
    ['2026-11-30', 'adv:2026-12-03', '2026-11-23']);
  assert.ok(!months.flatMap(m => m.items).some(i => i.kind === 'week' && i.week.status === 'draft'));
});

test('semana negativa aparece no mês do fechamento com o saldo negativo', () => {
  const november = paymentsByMonth(wallet).find(m => m.month === '2026-11')!;
  const negative = november.items.find(i => i.kind === 'week' && i.week.weekStart === '2026-11-09')!;
  assert.equal(negative.cents, -2000);
  assert.equal(negative.kind === 'week' && negative.state, 'negative');
  assert.deepEqual(november.items.map(i => i.kind === 'week' ? i.week.weekStart : 'adv'), ['2026-11-16', '2026-11-09']);
});
