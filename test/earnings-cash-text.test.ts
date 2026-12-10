import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  cashByDay, cashCardVisible, cashCreditLabel, cashDayLabel, cashErrorText, cashListErrorText, cashMessages, cashOpenHint, collectionState,
  driverCashCreditLabel, driverCashErrorText, pendingSummary, receiveSummary,
} from '../src/lib/earnings/cash-text.ts';
import { EarningsRequestError } from '../src/lib/earnings/session-request.ts';

// displayCents usa o espaço fixo do Intl entre "R$" e o número.
const plain = (text: string) => text.replace(/ /g, ' ');
const state = (c: { cents: number; coveredCents: number; settledOn: string | null }) => {
  const result = collectionState(c);
  return { ...result, label: plain(result.label) };
};

test('collectionState: coberta, parcial e nada coberto', () => {
  assert.deepEqual(state({ cents: 8990, coveredCents: 8990, settledOn: '2026-12-09' }), { label: 'Repassado em 09/12', tone: 'green' });
  assert.deepEqual(state({ cents: 12060, coveredCents: 6010, settledOn: null }), { label: 'Falta R$ 60,50', tone: 'amber' });
  assert.deepEqual(state({ cents: 7200, coveredCents: 0, settledOn: null }), { label: 'A repassar', tone: 'gray' });
});

test('pendingSummary: plural e singular, com o dia da semana em minúsculas', () => {
  assert.equal(pendingSummary(6, '2026-12-08'), '6 entregas em dinheiro desde terça, 08/12');
  assert.equal(pendingSummary(1, '2026-12-05'), '1 entrega em dinheiro desde sábado, 05/12');
});

test('textos de crédito: tela e app, sempre com o valor positivo', () => {
  assert.equal(plain(cashCreditLabel(-1200)), 'Crédito de R$ 12,00');
  assert.equal(plain(driverCashCreditLabel(-1200)), 'Você repassou R$ 12,00 a mais');
});

test('cashDayLabel: dia da semana e data curta', () => {
  assert.equal(cashDayLabel('2026-12-10'), 'Quinta, 10/12');
  assert.equal(cashDayLabel('2026-12-07'), 'Segunda, 07/12');
});

test('mensagens de erro do caixa, com o texto combinado', () => {
  assert.equal(cashMessages.earnings_cash_pending_changed, 'O valor a repassar mudou. Atualize a tela e confira de novo.');
  assert.equal(cashMessages.earnings_cash_amount_too_high, 'O valor é maior que o que falta repassar.');
  assert.equal(cashMessages.earnings_invalid_cash_date, 'Escolha uma data entre o início do controle e hoje.');
  assert.equal(cashMessages.earnings_cash_request_conflict, 'Este recebimento já foi registrado com outros dados. Feche a janela e abra de novo.');
  const fallback = () => 'outro';
  assert.equal(cashErrorText(new EarningsRequestError(409, 'earnings_cash_pending_changed'), fallback), cashMessages.earnings_cash_pending_changed);
  assert.equal(cashErrorText(new EarningsRequestError(404, 'earnings_cash_paused'), fallback), cashErrorText(new EarningsRequestError(404, 'earnings_cash_not_found'), fallback));
  assert.equal(cashErrorText(new EarningsRequestError(503, 'earnings_unavailable'), fallback), 'outro');
  assert.equal(cashErrorText(null, fallback), 'outro');
});

test('abas Entregas e Recebimentos: pedido recusado fala dos filtros; o diálogo de recebimento continua com o texto dele', () => {
  const fallback = () => 'outro';
  const invalid = new EarningsRequestError(400, 'earnings_invalid_cash_request');
  assert.equal(cashListErrorText(invalid, fallback), 'Confira os filtros e tente de novo.');
  assert.equal(cashErrorText(invalid, fallback), 'Confira o valor, a data e a observação.');
  // Os demais códigos seguem as mensagens do caixa e a mensagem geral.
  assert.equal(cashListErrorText(new EarningsRequestError(400, 'earnings_cash_period_too_long'), fallback), 'Escolha um período de até 93 dias.');
  assert.equal(cashListErrorText(new EarningsRequestError(404, 'earnings_cash_paused'), fallback), 'O fechamento de caixa ainda não está disponível.');
  assert.equal(cashListErrorText(new EarningsRequestError(503, 'earnings_unavailable'), fallback), 'outro');
  assert.equal(cashListErrorText(null, fallback), 'outro');
});

test('cartão Em aberto no período: entregas em aberto e quantas já têm parte repassada', () => {
  assert.equal(cashOpenHint(7, 1), '7 entregas, 1 com parte repassada');
  assert.equal(cashOpenHint(7, 3), '7 entregas, 3 com parte repassada');
  assert.equal(cashOpenHint(1, 1), '1 entrega, 1 com parte repassada');
  assert.equal(cashOpenHint(2, 0), '2 entregas');
  assert.equal(cashOpenHint(1, 0), '1 entrega');
  assert.equal(cashOpenHint(0, 0), 'Nenhuma entrega em aberto');
});

test('semana grande demais tem mensagem própria; no app, caixa desligado ou pausado diz que o controle não está disponível', () => {
  const fallback = () => 'outro';
  assert.equal(cashErrorText(new EarningsRequestError(503, 'earnings_cash_week_too_large'), fallback),
    'Esta semana tem entregas demais para ler de uma vez. Avise o suporte.');
  for (const code of ['earnings_cash_not_found', 'earnings_cash_paused']) {
    assert.equal(driverCashErrorText(new EarningsRequestError(404, code), fallback), 'O controle de dinheiro ainda não está disponível.', code);
  }
  assert.equal(driverCashErrorText(new EarningsRequestError(404, 'earnings_cash_driver_not_found'), fallback), 'outro');
  assert.equal(driverCashErrorText(new EarningsRequestError(503, 'earnings_unavailable'), fallback), 'outro');
  assert.equal(driverCashErrorText(new EarningsRequestError(401, 'earnings_unauthorized'), fallback), 'outro');
  assert.equal(driverCashErrorText(null, fallback), 'outro');
});

// Conta do Marcos na ordem do banco (abatimento): dia da rota, depois horário da entrega, depois a parada.
const collections = [
  { routeDay: '2026-12-08', cents: 8990, coveredCents: 8990 },
  { routeDay: '2026-12-08', cents: 12060, coveredCents: 6010 },
  { routeDay: '2026-12-09', cents: 4500, coveredCents: 0 },
  { routeDay: '2026-12-09', cents: 7690, coveredCents: 0 },
  { routeDay: '2026-12-09', cents: 11000, coveredCents: 0 },
  { routeDay: '2026-12-10', cents: 7200, coveredCents: 0 },
  { routeDay: '2026-12-10', cents: 4800, coveredCents: 0 },
];
const summary = (cents: number) => {
  const result = receiveSummary(collections, 41240, cents);
  return result && { ...result, settled: plain(result.settled), remaining: plain(result.remaining) };
};

test('resumo do recebimento com o valor igual ao pendente', () => {
  assert.deepEqual(summary(41240), { settled: 'Quita as 6 entregas de 08/12 a 10/12.', remaining: 'Fica a repassar: R$ 0,00.', full: true });
});

test('resumo do recebimento com valor menor: quita as mais antigas e diz quando para no meio de um dia', () => {
  // 105,50 quita a parcial de 08/12 (60,50) e a P5133 (45,00); P5140 e P5144, também de 09/12, continuam em aberto.
  assert.deepEqual(summary(10550), { settled: 'Quita as entregas até 08/12 e parte de 09/12.', remaining: 'Fica a repassar: R$ 306,90.', full: false });
  // 300,00 quita 08/12 e 09/12 inteiros e sobra 7,60 para a P5162, de 10/12.
  assert.deepEqual(summary(30000), { settled: 'Quita as entregas até 09/12 e parte de 10/12.', remaining: 'Fica a repassar: R$ 112,40.', full: false });
  // 292,40 fecha exatamente em 09/12.
  assert.deepEqual(summary(29240), { settled: 'Quita as entregas até 09/12.', remaining: 'Fica a repassar: R$ 120,00.', full: false });
  // 60,50 quita só a entrega parcial de 08/12.
  assert.deepEqual(summary(6050), { settled: 'Quita as entregas até 08/12.', remaining: 'Fica a repassar: R$ 351,90.', full: false });
  // Menos que a entrega mais antiga: quita só parte dela (08/12 tem uma entrega em aberto).
  assert.deepEqual(summary(3000), { settled: 'Quita parte da entrega de 08/12.', remaining: 'Fica a repassar: R$ 382,40.', full: false });
});

test('resumo do recebimento que não fecha nem o dia mais antigo, com várias entregas nele', () => {
  // Sem 08/12: 09/12 tem três entregas em aberto.
  const later = collections.slice(2);
  const part = (cents: number) => plain(receiveSummary(later, 35190, cents)!.settled);
  assert.equal(part(1000), 'Quita parte das entregas de 09/12.');
  // 45,00 quita a P5133 inteira, mas 09/12 ainda tem duas em aberto.
  assert.equal(part(4500), 'Quita parte das entregas de 09/12.');
  assert.equal(plain(receiveSummary(later, 35190, 4500)!.remaining), 'Fica a repassar: R$ 306,90.');
});

test('resumo do recebimento: sem resumo para valor zero ou acima do pendente', () => {
  assert.equal(receiveSummary(collections, 41240, 0), null);
  assert.equal(receiveSummary(collections, 41240, 41241), null);
});

test('resumo do recebimento de uma entrega só, ou de várias no mesmo dia', () => {
  const one = receiveSummary([{ routeDay: '2026-12-10', cents: 4700, coveredCents: 0 }], 4700, 4700)!;
  assert.equal(one.settled, 'Quita a entrega de 10/12.');
  const sameDay = receiveSummary(collections.slice(5), 12000, 12000)!;
  assert.equal(sameDay.settled, 'Quita as 2 entregas de 10/12.');
});

test('cashByDay: dia mais novo primeiro e a ordem do banco dentro do dia', () => {
  const item = (stopKey: string, routeDay: string) => ({ stopKey, routeDay, routeCode: null, orderNumber: null, customerName: null, deliveredAt: null, cents: 100, coveredCents: 0, settledOn: null });
  const days = cashByDay([item('a', '2026-12-08'), item('b', '2026-12-10'), item('c', '2026-12-08'), item('d', '2026-12-10')]);
  assert.deepEqual(days.map(d => d.day), ['2026-12-10', '2026-12-08']);
  assert.deepEqual(days.map(d => d.items.map(i => i.stopKey)), [['b', 'd'], ['a', 'c']]);
});

test('cashCardVisible (R7): pendente diferente de zero ou movimento nos 60 dias', () => {
  const base = { pendingCents: 0, collectedCents: 0, receivedCents: 0, collections: [], receipts: [] };
  assert.equal(cashCardVisible(base), false);
  assert.equal(cashCardVisible({ ...base, pendingCents: 500 }), true);
  assert.equal(cashCardVisible({ ...base, pendingCents: -500 }), true);
  assert.equal(cashCardVisible({ ...base, receipts: [{ receivedOn: '2026-12-09', cents: 100 }] }), true);
  assert.equal(cashCardVisible({ ...base, collections: [{ stopKey: 'a', routeDay: '2026-12-09', routeCode: null, orderNumber: null, customerName: null, deliveredAt: null, cents: 100, coveredCents: 100, settledOn: '2026-12-09' }] }), true);
});
