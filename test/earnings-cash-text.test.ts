import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  cashByDay, cashCardVisible, cashCreditChip, cashCreditLine, cashCreditNotice, cashDayLabel, cashDayReceivedHint, cashDaysLabel, cashErrorText,
  cashItemMarkLabel, cashRowLabel, cashListErrorText, cashListTexts, cashMessages, cashReceiptItemsText, cashReceiptUnlinkedText, cashRemainingText,
  cashSelectionText, collectionState, driverCashCreditLabel, driverCashErrorText, pendingSummary,
  cashDraftDiffText, cashExtraText, cashInvalidValueText, cashItemDiff, cashMethodLabel, cashMissingText, cashReceiptAdjustText, cashReceiptSplitText,
  cashReceivedTodayHint, cashRestHint, cashTooHighText,
} from '../src/lib/earnings/cash-text.ts';
import * as cashText from '../src/lib/earnings/cash-text.ts';
import { EarningsRequestError } from '../src/lib/earnings/session-request.ts';

// displayCents usa o espaço fixo do Intl entre "R$" e o número.
const plain = (text: string) => text.replace(/ /g, ' ');
const state = (c: { cents: number; coveredCents: number; settledOn: string | null; receivedVia?: 'dinheiro' | 'pix' | 'misto' | null }) => {
  const result = collectionState(c);
  return { ...result, label: plain(result.label) };
};

test('collectionState: coberta, parcial e nada coberto', () => {
  assert.deepEqual(state({ cents: 8990, coveredCents: 8990, settledOn: '2026-12-09' }), { label: 'Repassada em 09/12', tone: 'green' });
  assert.deepEqual(state({ cents: 700, coveredCents: 700, settledOn: null }), { label: 'Repassada', tone: 'green' });
  assert.deepEqual(state({ cents: 12060, coveredCents: 6010, settledOn: null }), { label: 'Falta R$ 60,50', tone: 'amber' });
  assert.deepEqual(state({ cents: 7200, coveredCents: 0, settledOn: null }), { label: 'A repassar', tone: 'gray' });
});

test('pendingSummary: plural e singular, com o dia da semana em minúsculas', () => {
  assert.equal(pendingSummary(6, '2026-12-08'), '6 entregas em dinheiro desde terça, 08/12');
  assert.equal(pendingSummary(1, '2026-12-05'), '1 entrega em dinheiro desde sábado, 05/12');
});

test('texto de crédito do app: sempre com o valor positivo', () => {
  assert.equal(plain(driverCashCreditLabel(-1200)), 'Você repassou R$ 12,00 a mais');
});

test('cashDayLabel: dia da semana e data curta', () => {
  assert.equal(cashDayLabel('2026-12-10'), 'Quinta, 10/12');
  assert.equal(cashDayLabel('2026-12-07'), 'Segunda, 07/12');
});

test('mensagens de erro do caixa, com o texto combinado', () => {
  assert.equal(cashMessages.earnings_cash_pending_changed, 'As entregas em aberto mudaram. Feche a janela e confira de novo.');
  assert.equal(cashMessages.earnings_invalid_cash_request, 'Confira as entregas marcadas, a data e a observação.');
  assert.equal(cashMessages.earnings_cash_amount_too_high, undefined);
  assert.equal(cashMessages.earnings_cash_period_too_long, undefined);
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
  assert.equal(cashListErrorText(invalid, fallback), 'Confira a busca e tente de novo.');
  assert.equal(cashErrorText(invalid, fallback), 'Confira as entregas marcadas, a data e a observação.');
  // Os demais códigos seguem as mensagens do caixa e a mensagem geral.
  assert.equal(cashListErrorText(new EarningsRequestError(404, 'earnings_cash_paused'), fallback), 'O fechamento de caixa ainda não está disponível.');
  assert.equal(cashListErrorText(new EarningsRequestError(503, 'earnings_unavailable'), fallback), 'outro');
  assert.equal(cashListErrorText(null, fallback), 'outro');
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

test('cashByDay: dia mais novo primeiro e a ordem do banco dentro do dia', () => {
  const item = (stopKey: string, routeDay: string) => ({ stopKey, routeDay, routeCode: null, orderNumber: null, customerName: null, deliveredAt: null, cents: 100, coveredCents: 0, settledOn: null, receivedVia: null });
  const days = cashByDay([item('a', '2026-12-08'), item('b', '2026-12-10'), item('c', '2026-12-08'), item('d', '2026-12-10')]);
  assert.deepEqual(days.map(d => d.day), ['2026-12-10', '2026-12-08']);
  assert.deepEqual(days.map(d => d.items.map(i => i.stopKey)), [['b', 'd'], ['a', 'c']]);
});

test('cashCardVisible (R7): pendente diferente de zero ou movimento nos 60 dias', () => {
  const base = { pendingCents: 0, collectedCents: 0, receivedCents: 0, openCents: 0, creditCents: 0, collections: [], receipts: [] };
  assert.equal(cashCardVisible(base), false);
  assert.equal(cashCardVisible({ ...base, pendingCents: 500 }), true);
  assert.equal(cashCardVisible({ ...base, pendingCents: -500 }), true);
  assert.equal(cashCardVisible({ ...base, openCents: 500 }), true);
  assert.equal(cashCardVisible({ ...base, creditCents: 500 }), true);
  assert.equal(cashCardVisible({ ...base, receipts: [{ receivedOn: '2026-12-09', cents: 100 }] }), true);
  assert.equal(cashCardVisible({ ...base, collections: [{ stopKey: 'a', routeDay: '2026-12-09', routeCode: null, orderNumber: null, customerName: null, deliveredAt: null, cents: 100, coveredCents: 100, settledOn: '2026-12-09', receivedVia: null }] }), true);
});

test('cashDaysLabel: sem repetir e em ordem crescente', () => {
  assert.equal(cashDaysLabel([]), '');
  assert.equal(cashDaysLabel(['2026-12-08', '2026-12-08']), 'Terça, 08/12');
  assert.equal(cashDaysLabel(['2026-12-09', '2026-12-08']), '08/12 e 09/12');
  assert.equal(cashDaysLabel(['2026-12-10', '2026-12-08', '2026-12-09']), '08/12 a 10/12');
});

test('cashReceiptItemsText e cashSelectionText', () => {
  assert.equal(cashReceiptItemsText([{ routeDay: '2026-12-08' }, { routeDay: '2026-12-08' }]), 'Terça, 08/12 · 2 entregas');
  assert.equal(cashReceiptItemsText([]), 'Sem entregas ligadas');
  assert.equal(plain(cashSelectionText(1, 700)), '1 entrega marcada · R$ 7,00');
  assert.equal(plain(cashSelectionText(2, 16380)), '2 entregas marcadas · R$ 163,80');
});

test('cashDayReceivedHint e cashRemainingText', () => {
  assert.equal(plain(cashDayReceivedHint({ count: 1, cents: 700, pix: false })), '1 entrega deste dia já recebida (R$ 7,00)');
  assert.equal(plain(cashDayReceivedHint({ count: 2, cents: 16380, pix: false })), '2 entregas deste dia já recebidas (R$ 163,80)');
  assert.equal(plain(cashDayReceivedHint({ count: 1, cents: 700, pix: true })), '1 entrega deste dia já recebida (R$ 7,00 por Pix)');
  assert.equal(plain(cashRemainingText({ count: 2, cents: 11690, days: ['2026-12-09'] })),
    'Depois deste recebimento fica em aberto: Quarta, 09/12 · 2 entregas · R$ 116,90');
  assert.equal(cashRemainingText({ count: 0, cents: 0, days: [] }), 'Depois deste recebimento não fica nada em aberto.');
});

test('crédito a conferir: selo, aviso e linha', () => {
  assert.equal(plain(cashCreditChip(700)), 'R$ 7,00 a conferir');
  assert.equal(plain(cashCreditNotice(700)),
    'R$ 7,00 foram recebidos de entregas que mudaram depois do recebimento. Se o dinheiro voltou para o entregador, desfaça o recebimento em Recebidas.');
  const credit = { stopKey: 'd3', routeDay: '2026-12-09', orderNumber: 'P5197', customerName: null, receivedOn: '2026-12-11', cents: 700 };
  assert.equal(plain(cashCreditLine(credit)), 'Pedido P5197 · recebido em 11/12 · R$ 7,00');
  assert.equal(plain(cashCreditLine({ ...credit, orderNumber: null, cents: 500 })), 'Recebimento sem entrega · recebido em 11/12 · R$ 5,00');
});

test('textos das listas: sem recebimentos', () => {
  assert.equal(cashListTexts.noReceipts, 'Nenhum recebimento ainda.');
  assert.equal(cashListTexts.noReceiptsFound, 'Nenhum recebimento desse entregador.');
  // Textos do modelo antigo (abas Entregas e Recebimentos, carimbo do recebimento) saíram.
  assert.equal((cashListTexts as Record<string, unknown>).noDeliveries, undefined);
  assert.equal((cashText as Record<string, unknown>).cashReceiptStamp, undefined);
  assert.equal((cashText as Record<string, unknown>).cashFullDay, undefined);
});

test('cashItemMarkLabel: o pedido; sem pedido, o cliente e o horário diferenciam as entregas', () => {
  const item = { orderNumber: 'P5197', customerName: 'Helena Prado', deliveredAt: '2026-12-09T17:10:00Z' };
  assert.equal(cashItemMarkLabel(item), 'Marcar a entrega P5197');
  assert.equal(cashItemMarkLabel({ ...item, orderNumber: null }), 'Marcar a entrega sem pedido de Helena Prado às 14:10');
  assert.equal(cashItemMarkLabel({ ...item, orderNumber: null, deliveredAt: '2026-12-09T19:45:00Z' }), 'Marcar a entrega sem pedido de Helena Prado às 16:45');
  assert.equal(cashItemMarkLabel({ ...item, orderNumber: null, customerName: '  ' }), 'Marcar a entrega sem pedido às 14:10');
  assert.equal(cashItemMarkLabel({ orderNumber: null, customerName: 'Simone Rocha', deliveredAt: null }), 'Marcar a entrega sem pedido de Simone Rocha');
});

test('cashRowLabel: o pedido; sem pedido, cliente e horário para as linhas não repetirem o nome', () => {
  const item = { orderNumber: 'P5197', customerName: 'Helena Prado', deliveredAt: '2026-12-09T17:10:00Z' };
  assert.equal(cashRowLabel('Recebido', item), 'Recebido de P5197');
  assert.equal(cashRowLabel('Recebido', { ...item, orderNumber: null }), 'Recebido da entrega sem pedido de Helena Prado às 14:10');
  assert.equal(cashRowLabel('Forma', { ...item, orderNumber: null, deliveredAt: '2026-12-09T19:45:00Z' }), 'Forma da entrega sem pedido de Helena Prado às 16:45');
  assert.equal(cashRowLabel('O que fazer com o que falta', { ...item, orderNumber: null, customerName: ' ' }), 'O que fazer com o que falta da entrega sem pedido às 14:10');
  assert.equal(cashRowLabel('Recebido', { orderNumber: null, customerName: 'Simone Rocha', deliveredAt: null }), 'Recebido da entrega sem pedido de Simone Rocha');
});

test('cashReceiptUnlinkedText: a parte do recebimento sem entrega', () => {
  assert.equal(plain(cashReceiptUnlinkedText(500)), 'R$ 5,00 sem entrega ligada');
});

test('collectionState: repassada por Pix leva a forma; misto e dinheiro ficam como antes', () => {
  assert.deepEqual(state({ cents: 700, coveredCents: 700, settledOn: '2026-12-11', receivedVia: 'pix' }), { label: 'Repassada por Pix em 11/12', tone: 'green' });
  assert.deepEqual(state({ cents: 700, coveredCents: 700, settledOn: null, receivedVia: 'pix' }), { label: 'Repassada por Pix', tone: 'green' });
  assert.deepEqual(state({ cents: 700, coveredCents: 700, settledOn: '2026-12-11', receivedVia: 'misto' }), { label: 'Repassada em 11/12', tone: 'green' });
  assert.deepEqual(state({ cents: 700, coveredCents: 700, settledOn: '2026-12-11', receivedVia: 'dinheiro' }), { label: 'Repassada em 11/12', tone: 'green' });
  assert.deepEqual(state({ cents: 700, coveredCents: 300, settledOn: null, receivedVia: 'pix' }), { label: 'Falta R$ 4,00', tone: 'amber' });
});

test('textos da janela de recebimento (decisão 6)', () => {
  assert.deepEqual(cashMethodLabel, { dinheiro: 'Dinheiro', pix: 'Pix' });
  assert.equal(plain(cashExtraText(310)), '+ R$ 3,10 a mais que o valor da entrega');
  assert.equal(cashTooHighText, 'Confira o valor: é mais que o dobro do valor da entrega.');
  assert.equal(cashInvalidValueText, 'Valor inválido.');
  assert.equal(plain(cashMissingText(990)), 'Faltam R$ 9,90 desta entrega.');
  assert.equal(cashRestHint(null, 990, 10000), 'Escolha o que fazer com o que falta para poder confirmar.');
  assert.equal(plain(cashRestHint('open', 990, 10000)), 'Os R$ 9,90 continuam com o entregador, em aberto.');
  assert.equal(plain(cashRestHint('waive', 990, 10000)), 'A entrega fecha com R$ 100,00; os R$ 9,90 não são cobrados.');
});

test('cashDraftDiffText: partes presentes, nesta ordem, juntas por espaço', () => {
  const zero = { dueCents: 0, cashCents: 0, pixCents: 0, totalCents: 0, extraCents: 0, openRestCents: 0, waivedCents: 0, ready: true };
  assert.equal(cashDraftDiffText(zero), '');
  assert.equal(plain(cashDraftDiffText({ ...zero, extraCents: 310, openRestCents: 990, waivedCents: 190 })),
    'R$ 3,10 a mais que o valor das entregas. R$ 9,90 ficam em aberto. R$ 1,90 não cobrados.');
  assert.equal(plain(cashDraftDiffText({ ...zero, waivedCents: 190 })), 'R$ 1,90 não cobrados.');
  assert.equal(plain(cashDraftDiffText({ ...zero, extraCents: 310, waivedCents: 190 })), 'R$ 3,10 a mais que o valor das entregas. R$ 1,90 não cobrados.');
});

const rItem = (cents: number, dueCents: number, method: 'dinheiro' | 'pix', rest: 'open' | 'waive' | null = null) =>
  ({ stopKey: 'k', routeDay: '2026-12-09', routeCode: null, orderNumber: 'P1', customerName: null, cents, dueCents, method, rest });

test('cashReceiptSplitText: dinheiro, pix ou os dois (sem item conta como dinheiro)', () => {
  assert.equal(cashReceiptSplitText({ cents: 700, items: [rItem(700, 700, 'dinheiro')] }), 'Dinheiro');
  assert.equal(cashReceiptSplitText({ cents: 700, items: [rItem(700, 700, 'pix')] }), 'Pix');
  assert.equal(plain(cashReceiptSplitText({ cents: 27080, items: [rItem(700, 700, 'pix'), rItem(26380, 26380, 'dinheiro')] })), 'R$ 263,80 dinheiro · R$ 7,00 Pix');
  assert.equal(plain(cashReceiptSplitText({ cents: 1200, items: [rItem(700, 700, 'pix')] })), 'R$ 5,00 dinheiro · R$ 7,00 Pix');
  assert.equal(cashReceiptSplitText({ cents: 1200, items: [] }), 'Dinheiro');
});

test('cashReceiptAdjustText e cashItemDiff', () => {
  assert.equal(cashReceiptAdjustText([rItem(700, 700, 'pix')]), '');
  assert.equal(plain(cashReceiptAdjustText([rItem(1010, 700, 'pix'), rItem(10000, 10990, 'dinheiro', 'open'), rItem(9500, 9690, 'dinheiro', 'waive')])),
    'R$ 3,10 a mais que as entregas · R$ 9,90 ficou em aberto · R$ 1,90 não cobrado');
  assert.equal(plain(cashReceiptAdjustText([rItem(9500, 9690, 'dinheiro', 'waive')])), 'R$ 1,90 não cobrado');
  assert.deepEqual(cashItemDiff(rItem(700, 700, 'pix')), null);
  assert.deepEqual({ ...cashItemDiff(rItem(1010, 700, 'pix'))!, text: plain(cashItemDiff(rItem(1010, 700, 'pix'))!.text) }, { text: '+ R$ 3,10', tone: 'green' });
  const open = cashItemDiff(rItem(10000, 10990, 'dinheiro', 'open'))!;
  assert.deepEqual({ text: plain(open.text), tone: open.tone }, { text: 'R$ 9,90 ficou em aberto', tone: 'amber' });
  const waive = cashItemDiff(rItem(9500, 9690, 'dinheiro', 'waive'))!;
  assert.deepEqual({ text: plain(waive.text), tone: waive.tone }, { text: 'R$ 1,90 não cobrado', tone: 'gray' });
});

test('cashReceivedTodayHint (decisão 8)', () => {
  assert.equal(cashReceivedTodayHint({ receivedTodayCents: 0, receivedTodayPixCents: 0, receivedTodayCount: 0 }), 'Nenhum recebimento hoje');
  assert.equal(cashReceivedTodayHint({ receivedTodayCents: 700, receivedTodayPixCents: 0, receivedTodayCount: 1 }), 'Tudo em dinheiro · 1 recebimento confirmado');
  assert.equal(cashReceivedTodayHint({ receivedTodayCents: 700, receivedTodayPixCents: 0, receivedTodayCount: 3 }), 'Tudo em dinheiro · 3 recebimentos confirmados');
  assert.equal(plain(cashReceivedTodayHint({ receivedTodayCents: 40580, receivedTodayPixCents: 700, receivedTodayCount: 2 })), 'R$ 398,80 em dinheiro · R$ 7,00 em Pix');
});
