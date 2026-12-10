import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  CASH_PRESETS, cashCustomProblem, cashListChange, cashListQuery, cashListWindow, cashPresetRange, cashRangeDays, clampCashRange,
  emptyCashDeliveries, emptyCashReceipts, initialCashListFilters,
} from '../src/lib/earnings/cash-period.ts';
import {
  cashErrorText, cashMessages, cashPageOf, cashPeriodProblems, cashPresetLabels, cashRangeLabel, cashReceiptBy, cashShowing, cashStartNotice, cashListTexts,
} from '../src/lib/earnings/cash-text.ts';
import { EarningsRequestError } from '../src/lib/earnings/session-request.ts';

// Hoje é quinta, 10/12/2026; a semana vai de segunda a domingo.
const today = '2026-12-10';

test('cashPresetRange: hoje, esta semana (cortada em hoje), semana passada, este mês e mês passado', () => {
  assert.deepEqual(cashPresetRange('hoje', today), { from: '2026-12-10', to: '2026-12-10' });
  assert.deepEqual(cashPresetRange('semana', today), { from: '2026-12-07', to: '2026-12-10' });
  assert.deepEqual(cashPresetRange('semana-passada', today), { from: '2026-11-30', to: '2026-12-06' });
  assert.deepEqual(cashPresetRange('mes', today), { from: '2026-12-01', to: '2026-12-10' });
  assert.deepEqual(cashPresetRange('mes-passado', today), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(CASH_PRESETS, ['hoje', 'semana', 'semana-passada', 'mes', 'mes-passado']);
});

test('cashPresetRange: domingo e segunda, virada de ano e fevereiro bissexto', () => {
  assert.deepEqual(cashPresetRange('semana', '2026-12-13'), { from: '2026-12-07', to: '2026-12-13' });
  assert.deepEqual(cashPresetRange('semana-passada', '2026-12-13'), { from: '2026-11-30', to: '2026-12-06' });
  assert.deepEqual(cashPresetRange('semana', '2026-12-07'), { from: '2026-12-07', to: '2026-12-07' });
  assert.deepEqual(cashPresetRange('mes-passado', '2027-01-05'), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(cashPresetRange('semana-passada', '2027-01-01'), { from: '2026-12-21', to: '2026-12-27' });
  assert.deepEqual(cashPresetRange('mes-passado', '2028-03-03'), { from: '2028-02-01', to: '2028-02-29' });
});

test('clampCashRange corta no início do controle (com aviso) e em hoje', () => {
  assert.deepEqual(clampCashRange({ from: '2026-12-01', to: '2026-12-10' }, '2026-12-07', today), { from: '2026-12-07', to: '2026-12-10', clamped: true });
  assert.deepEqual(clampCashRange({ from: '2026-12-07', to: '2026-12-10' }, '2026-12-07', today), { from: '2026-12-07', to: '2026-12-10', clamped: false });
  // O fim depois de hoje é cortado sem aviso (o aviso é só o do início do controle).
  assert.deepEqual(clampCashRange({ from: '2026-12-08', to: '2026-12-31' }, '2026-12-07', today), { from: '2026-12-08', to: '2026-12-10', clamped: false });
  // Período todo antes do início: o corte deixa from > to (nada a listar).
  assert.deepEqual(clampCashRange({ from: '2026-11-01', to: '2026-11-30' }, '2026-12-07', today), { from: '2026-12-07', to: '2026-11-30', clamped: true });
});

test('cashListWindow: período pedido, cortado, vazio e longo demais', () => {
  assert.deepEqual(cashListWindow({ preset: 'semana' }, '2026-12-07', today),
    { requested: { from: '2026-12-07', to: '2026-12-10' }, range: { from: '2026-12-07', to: '2026-12-10' }, clamped: false, empty: false, tooLong: false });
  const month = cashListWindow({ preset: 'mes' }, '2026-12-07', today);
  assert.deepEqual(month.range, { from: '2026-12-07', to: '2026-12-10' });
  assert.equal(month.clamped, true);
  const before = cashListWindow({ preset: 'mes-passado' }, '2026-12-07', today);
  assert.equal(before.empty, true);
  assert.deepEqual(before.requested, { from: '2026-11-01', to: '2026-11-30' });
  // 93 dias contando o primeiro e o último passam; 94 não.
  assert.equal(cashRangeDays({ from: '2026-09-09', to: '2026-12-10' }), 93);
  assert.equal(cashListWindow({ preset: 'custom', from: '2026-09-09', to: '2026-12-10' }, '2026-01-01', today).tooLong, false);
  assert.equal(cashListWindow({ preset: 'custom', from: '2026-09-08', to: '2026-12-10' }, '2026-01-01', today).tooLong, true);
  // O corte pelo início vem antes da conta dos 93 dias.
  assert.equal(cashListWindow({ preset: 'custom', from: '2026-01-01', to: '2026-12-10' }, '2026-12-07', today).tooLong, false);
});

test('cashCustomProblem: datas faltando, fora de ordem e período longo demais', () => {
  assert.equal(cashCustomProblem({ from: '', to: '2026-12-10' }, '2026-12-07', today), 'missing');
  assert.equal(cashCustomProblem({ from: '2026-12-31x', to: '2026-12-10' }, '2026-12-07', today), 'missing');
  assert.equal(cashCustomProblem({ from: '2026-12-10', to: '2026-12-08' }, '2026-12-07', today), 'order');
  assert.equal(cashCustomProblem({ from: '2026-08-01', to: '2026-12-10' }, '2026-01-01', today), 'too_long');
  assert.equal(cashCustomProblem({ from: '2026-08-01', to: '2026-12-10' }, '2026-12-07', today), null);
  assert.equal(cashCustomProblem({ from: '2026-12-08', to: '2026-12-09' }, '2026-12-07', today), null);
  assert.equal(cashPeriodProblems.too_long, 'Escolha um período de até 93 dias.');
  assert.equal(cashPeriodProblems.missing, 'Escolha as duas datas.');
  assert.equal(cashPeriodProblems.order, 'Escolha uma data inicial antes da final.');
});

test('trocar qualquer filtro volta para a página 1; trocar a página não mexe nos filtros', () => {
  assert.deepEqual(initialCashListFilters, { period: { preset: 'semana' }, driverId: null, situacao: 'todas', search: '', deliveriesPage: 1, receiptsPage: 1 });
  const on3 = { ...initialCashListFilters, deliveriesPage: 3, receiptsPage: 2 };
  for (const change of [{ period: { preset: 'mes' as const } }, { driverId: 'x' }, { situacao: 'aberto' as const }, { search: 'Ana' }]) {
    const next = cashListChange(on3, change);
    assert.equal(next.deliveriesPage, 1, JSON.stringify(change));
    assert.equal(next.receiptsPage, 1, JSON.stringify(change));
  }
  assert.deepEqual(cashListChange(on3, { deliveriesPage: 4 }), { ...on3, deliveriesPage: 4 });
  assert.deepEqual(cashListChange(on3, { receiptsPage: 1 }), { ...on3, receiptsPage: 1 });
});

test('cashListQuery: busca vazia fica de fora, busca com espaços é aparada; recebimentos sem situação nem busca', () => {
  const range = { from: '2026-12-07', to: '2026-12-10' };
  const params = (query: string) => Object.fromEntries(new URLSearchParams(query));
  assert.deepEqual(params(cashListQuery({ lista: 'entregas', range, situacao: 'todas', driverId: null, search: '   ', page: 1 })),
    { lista: 'entregas', de: '2026-12-07', ate: '2026-12-10', situacao: 'todas', pagina: '1' });
  assert.deepEqual(params(cashListQuery({ lista: 'entregas', range, situacao: 'aberto', driverId: 'd-1', search: '  Ana Paula ', page: 2 })),
    { lista: 'entregas', de: '2026-12-07', ate: '2026-12-10', situacao: 'aberto', entregador: 'd-1', busca: 'Ana Paula', pagina: '2' });
  assert.deepEqual(params(cashListQuery({ lista: 'recebimentos', range, situacao: 'aberto', driverId: 'd-1', search: 'Ana', page: 3 })),
    { lista: 'recebimentos', de: '2026-12-07', ate: '2026-12-10', entregador: 'd-1', pagina: '3' });
  // A busca vai com no máximo 100 caracteres (o servidor recusa mais).
  assert.equal(params(cashListQuery({ lista: 'entregas', range, situacao: 'todas', driverId: null, search: 'a'.repeat(150), page: 1 })).busca.length, 100);
});

test('páginas vazias para o período todo antes do início do controle', () => {
  const range = { from: '2026-12-07', to: '2026-11-30' };
  const deliveries = emptyCashDeliveries(range, '2026-12-07');
  assert.equal(deliveries.total, 0);
  assert.deepEqual(deliveries.rows, []);
  assert.deepEqual(deliveries.counts, { open: 0, settled: 0, all: 0, partial: 0 });
  assert.equal(deliveries.stale, false);
  assert.equal(deliveries.page, 1);
  const receipts = emptyCashReceipts(range, '2026-12-07');
  assert.equal(receipts.total, 0);
  assert.equal(receipts.activeCents, 0);
  assert.deepEqual(receipts.rows, []);
});

test('textos novos: início do controle, período, paginação e o erro de período longo', () => {
  assert.equal(cashStartNotice('2026-12-07'), 'O controle começa em 07/12/2026.');
  assert.equal(cashMessages.earnings_cash_period_too_long, 'Escolha um período de até 93 dias.');
  assert.equal(cashErrorText(new EarningsRequestError(400, 'earnings_cash_period_too_long'), () => 'outro'), 'Escolha um período de até 93 dias.');
  assert.equal(cashListTexts.noDeliveries, 'Nenhuma entrega neste período.');
  assert.equal(cashListTexts.noReceipts, 'Nenhum recebimento neste período.');
  assert.equal(cashListTexts.previous, 'Anterior');
  assert.equal(cashListTexts.next, 'Próxima');
  assert.equal(cashShowing(1, 50, 3, 3, 'entrega', 'entregas'), 'Mostrando 1 a 3 de 3 entregas');
  assert.equal(cashShowing(2, 50, 20, 70, 'recebimento', 'recebimentos'), 'Mostrando 51 a 70 de 70 recebimentos');
  assert.equal(cashShowing(1, 50, 1, 1, 'entrega', 'entregas'), 'Mostrando 1 a 1 de 1 entrega');
  assert.equal(cashPageOf(1, 1), 'Página 1 de 1');
  assert.equal(cashRangeLabel({ from: '2026-12-07', to: '2026-12-10' }), '07/12 a 10/12');
  assert.equal(cashRangeLabel({ from: '2026-12-10', to: '2026-12-10' }), '10/12');
  assert.deepEqual(cashPresetLabels, { hoje: 'Hoje', semana: 'Esta semana', 'semana-passada': 'Semana passada', mes: 'Este mês', 'mes-passado': 'Mês passado', custom: 'Personalizado' });
});

test('cashReceiptBy: quem confirmou e a hora, com o dia quando foi registrado em outro dia', () => {
  assert.equal(cashReceiptBy({ receivedOn: '2026-12-10', createdAt: '2026-12-10T21:10:00.000Z', createdByName: 'Carla Mendes' }), 'Carla Mendes às 18:10');
  assert.equal(cashReceiptBy({ receivedOn: '2026-12-08', createdAt: '2026-12-09T21:40:00.000Z', createdByName: ' Carla Mendes ' }), 'Carla Mendes em 09/12 às 18:40');
  assert.equal(cashReceiptBy({ receivedOn: '2026-12-10', createdAt: '2026-12-10T21:10:00.000Z', createdByName: null }), 'Às 18:10');
});
