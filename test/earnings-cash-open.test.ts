import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { cashCreditCents, cashDaySelection, cashOpenCents, cashOpenDays, cashRemainingAfter,
  cashDraftItems, cashDraftLines, cashDraftTotals, cashInputText, cashParseCents, cashPatchDraft, type CashDraft } from '../src/lib/earnings/cash-open.ts';
import type { CashCollection } from '../src/lib/earnings/cash-contract.ts';

const item = (stopKey: string, routeDay: string, orderNumber: string, deliveredAt: string | null, cents: number, coveredCents = 0, settledOn: string | null = null, receivedVia: CashCollection['receivedVia'] = null): CashCollection =>
  ({ stopKey, routeDay, routeCode: null, orderNumber, customerName: null, deliveredAt, cents, coveredCents, settledOn, receivedVia });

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
  assert.deepEqual(days[0].received, { count: 1, cents: 700, pix: false });
  assert.equal(days[0].dueCents, 10990);
  assert.deepEqual(days[1].items.map(i => i.stopKey), ['d1', 'd2']);
  assert.deepEqual(days[1].received, { count: 0, cents: 0, pix: false });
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
  assert.deepEqual(part.received, { count: 0, cents: 0, pix: false });
});

test('cashDaySelection: nenhuma, algumas ou todas', () => {
  const day = cashOpenDays(all)[1];
  assert.equal(cashDaySelection(day, new Set()), 'none');
  assert.equal(cashDaySelection(day, new Set(['d1'])), 'some');
  assert.equal(cashDaySelection(day, new Set(['d1', 'd2'])), 'all');
  assert.equal(cashDaySelection(day, new Set(['d4'])), 'none');
});

test('cashOpenDays: received.pix só quando todas as quitadas do dia foram por Pix', () => {
  const pix = item('x', '2026-12-09', 'P1', null, 700, 700, '2026-12-11', 'pix');
  const cash = item('y', '2026-12-09', 'P2', null, 700, 700, '2026-12-11', 'dinheiro');
  const open = item('z', '2026-12-09', 'P3', null, 500);
  assert.equal(cashOpenDays([pix, open])[0].received.pix, true);
  assert.equal(cashOpenDays([pix, cash, open])[0].received.pix, false);
  assert.equal(cashOpenDays([open])[0].received.pix, false);
});

test('cashParseCents: formatos aceitos e inválidos', () => {
  const ok: [string, number][] = [['135', 13500], ['135,5', 13550], ['135,50', 13550], ['1.350,00', 135000], ['135.50', 13550], ['R$ 135,00', 13500],
    ['R$135,00', 13500], ['  135  ', 13500], ['1.350', 135000], ['135.5', 13550], ['1.350.50', 135050], ['999.999,99', 99999999], ['1.000.000,00', 100000000],
    // Vírgula no fim: a pessoa ainda está digitando os centavos.
    ['86,', 8600], ['1.350,', 135000]];
  for (const [text, cents] of ok) assert.equal(cashParseCents(text), cents, text);
  const bad = ['', '   ', '0', '0,00', 'abc', '13,555', '-5', '-5,00', '13.50,00', '1.3500,00', '1.350.5', '10,5,5', '1.000.000,01', '135.', '1.350.', ',50', ',', 'R$', '1e3'];
  for (const text of bad) assert.equal(cashParseCents(text), null, text);
});

test('cashInputText: reais com vírgula e milhar, sem R$', () => {
  assert.equal(cashInputText(13190), '131,90');
  assert.equal(cashInputText(123456), '1.234,56');
  assert.equal(cashInputText(700), '7,00');
  assert.equal(cashInputText(5), '0,05');
  assert.equal(cashParseCents(cashInputText(100000000)), 100000000);
});

const days = cashOpenDays(all);
const draft = (text: string, method: CashDraft['method'] = 'dinheiro', rest: CashDraft['rest'] = null): CashDraft => ({ text, method, rest });

test('cashDraftLines: sem rascunho vale o valor da entrega em dinheiro; na ordem dos dias; só as marcadas', () => {
  const lines = cashDraftLines(days, 'all', {});
  assert.deepEqual(lines.map(l => l.item.stopKey), ['d4', 'd1', 'd2']);
  assert.deepEqual(lines[0], { item: days[0].items[0], cents: 10990, method: 'dinheiro', rest: null, problem: null, tooHigh: false });
  assert.deepEqual(cashDraftLines(days, new Set(['d2', 'd3', 'd4']), {}).map(l => l.item.stopKey), ['d4', 'd2']);
});

test('cashDraftLines: a menos sem escolha é problema; com escolha vale; a mais não é problema; mais que o dobro avisa', () => {
  const lines = cashDraftLines(days, 'all', { d4: draft('100'), d1: draft('96,90'), d2: draft('140', 'pix') });
  assert.deepEqual(lines.map(l => [l.cents, l.problem, l.tooHigh, l.method]), [[10000, 'rest', false, 'dinheiro'], [9690, null, false, 'dinheiro'], [14000, null, true, 'pix']]);
  const chosen = cashDraftLines(days, 'all', { d4: draft('100', 'dinheiro', 'open') });
  assert.deepEqual([chosen[0].rest, chosen[0].problem], ['open', null]);
  assert.equal(cashDraftLines(days, 'all', { d2: draft('133,80') })[2].tooHigh, false);
  assert.equal(cashDraftLines(days, 'all', { d2: draft('133,81') })[2].tooHigh, true);
});

test('cashDraftLines: texto inválido não tem valor, nem aviso de valor alto; escolha antiga de resto some quando o valor sobe', () => {
  const bad = cashDraftLines(days, 'all', { d4: draft('abc', 'dinheiro', 'open'), d1: draft('') })[0];
  assert.deepEqual([bad.cents, bad.problem, bad.tooHigh], [null, 'invalid', false]);
  const stale = cashDraftLines(days, 'all', { d4: draft('109,90', 'dinheiro', 'waive'), d1: draft('200', 'pix', 'open') });
  assert.deepEqual([stale[0].rest, stale[0].problem, stale[1].rest, stale[1].problem], [null, null, null, null]);
});

test('cashDraftTotals: dinheiro, pix, total, diferenças e pronto', () => {
  const lines = cashDraftLines(days, 'all', { d4: draft('100', 'dinheiro', 'open'), d1: draft('99', 'pix'), d2: draft('60', 'dinheiro', 'waive') });
  assert.deepEqual(cashDraftTotals(lines), { dueCents: 27370, cashCents: 16000, pixCents: 9900, totalCents: 25900, extraCents: 210, openRestCents: 990, waivedCents: 690, ready: true });
  const pending = cashDraftTotals(cashDraftLines(days, 'all', { d4: draft('100') }));
  assert.equal(pending.ready, false);
  const invalid = cashDraftTotals(cashDraftLines(days, 'all', { d4: draft('x') }));
  assert.deepEqual([invalid.ready, invalid.totalCents, invalid.dueCents], [false, 16380, 27370]);
  assert.deepEqual(cashDraftTotals([]), { dueCents: 0, cashCents: 0, pixCents: 0, totalCents: 0, extraCents: 0, openRestCents: 0, waivedCents: 0, ready: false });
});

test('cashDraftItems: só linhas sem problema; rest só quando cents < dueCents', () => {
  const lines = cashDraftLines(days, 'all', { d4: draft('100', 'dinheiro', 'open'), d1: draft('100', 'pix'), d2: draft('abc') });
  assert.deepEqual(cashDraftItems(lines), [
    { stopKey: 'd4', dueCents: 10990, cents: 10000, method: 'dinheiro', rest: 'open' },
    { stopKey: 'd1', dueCents: 9690, cents: 10000, method: 'pix' },
  ]);
  const ok = cashDraftLines(days, 'all', { d4: draft('120', 'pix', 'waive') });
  assert.deepEqual(cashDraftItems(ok)[0], { stopKey: 'd4', dueCents: 10990, cents: 12000, method: 'pix' });
  assert.equal('rest' in cashDraftItems(ok)[0], false);
});

test('cashRemainingAfter: o que continua em aberto, com os dias em ordem crescente', () => {
  assert.deepEqual(cashRemainingAfter(days, new Set(['d1', 'd2'])), { count: 1, cents: 10990, days: ['2026-12-09'] });
  assert.deepEqual(cashRemainingAfter(days, 'all'), { count: 0, cents: 0, days: [] });
  assert.deepEqual(cashRemainingAfter(days, new Set()), { count: 3, cents: 27370, days: ['2026-12-08', '2026-12-09'] });
});

test('cashRemainingAfter: entrega recebida a menos com resto em aberto continua em aberto pelo resto', () => {
  const lines = cashDraftLines(days, new Set(['d4', 'd1', 'd2']), { d4: draft('100', 'dinheiro', 'open'), d1: draft('90', 'dinheiro', 'waive') });
  assert.deepEqual(cashRemainingAfter(days, new Set(['d4', 'd1', 'd2']), lines), { count: 1, cents: 990, days: ['2026-12-09'] });
  assert.deepEqual(cashRemainingAfter(days, new Set(['d1', 'd2', 'd4']), cashDraftLines(days, new Set(['d1', 'd2', 'd4']), { d1: draft('50', 'dinheiro', 'open') })),
    { count: 1, cents: 4690, days: ['2026-12-08'] });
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

test('cashPatchDraft: sem rascunho parte do padrão; método e resto mantêm o resto dos campos; o original não muda', () => {
  const [open] = cashOpenDays([d1]).flatMap(d => d.items);
  const none: Record<string, CashDraft> = {};
  const pix = cashPatchDraft(none, open, { method: 'pix' });
  assert.deepEqual({ ...pix.d1 }, { text: '96,90', method: 'pix', rest: null });
  assert.deepEqual(none, {});
  const waive = cashPatchDraft({ d1: { text: '86,90', method: 'pix', rest: null } }, open, { rest: 'waive' });
  assert.deepEqual({ ...waive.d1 }, { text: '86,90', method: 'pix', rest: 'waive' });
  const other = cashPatchDraft({ d2: { text: '1,00', method: 'dinheiro', rest: null } }, open, { method: 'pix' });
  assert.equal(other.d2.text, '1,00');
});

test('cashPatchDraft: valor que cobre a entrega ou inválido zera a escolha do resto, que não volta ao baixar de novo', () => {
  const [open] = cashOpenDays([d1]).flatMap(d => d.items);
  let drafts = cashPatchDraft({}, open, { text: '86,90' });
  drafts = cashPatchDraft(drafts, open, { rest: 'open' });
  assert.equal(drafts.d1.rest, 'open');
  drafts = cashPatchDraft(drafts, open, { text: '86,9' });
  assert.equal(drafts.d1.rest, 'open');
  drafts = cashPatchDraft(drafts, open, { text: '100,00' });
  assert.equal(drafts.d1.rest, null);
  drafts = cashPatchDraft(drafts, open, { text: '86,90' });
  assert.equal(drafts.d1.rest, null);
  // Texto inválido no meio da digitação mantém a escolha; só um valor que cobre a entrega a zera.
  drafts = cashPatchDraft(cashPatchDraft({}, open, { text: '80,00', rest: 'waive' }), open, { text: 'abc' });
  assert.equal(drafts.d1.rest, 'waive');
  drafts = cashPatchDraft(drafts, open, { text: '100,00' });
  assert.equal(drafts.d1.rest, null);
});
