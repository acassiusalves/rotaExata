import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bonusGoal, dayLongLabel, homeWeekState, plural, validWeekDay, driverEarningsMessage, dayShortLabel, driverGoalNote, driverStopFacts, feeExplanation, monthLabel, weekRangeLabel, weekStateChip, weekTitle, pendingFeesNote, liveUpdatedLabel, liveWeekNote, livePending,
} from '../src/lib/earnings/driver-earnings-text.ts';
import { currentWeekStart, driverWeekUrl, liveWeekOf, withLiveWeek } from '../src/lib/earnings/driver-live-week.ts';
import { liveWeekPage, page as savedPage } from './support/driver-earnings-fixtures.ts';
import { EarningsRequestError } from '../src/lib/earnings/session-request.ts';
import { computeWeeklyStatement, WEEKLY_POLICY_V1, type WeeklyStopInput, type WeeklyStopResult } from '../src/lib/earnings/weekly.ts';
import { WEEKLY_RULE_V1 } from '../src/lib/earnings/weekly-rule.ts';

function stopOf(partial: Partial<WeeklyStopInput>): WeeklyStopResult {
  const input: WeeklyStopInput = {
    stopKey: 's1', routeId: 'r1', routeCode: 'R1', routeDate: '2026-12-01', sequence: 1, orderNumber: '1001',
    city: 'Goiânia', neighborhood: 'Centro', status: 'completed', failureReason: null, wentToLocation: null,
    cancelled: false, notOrder: false, distanceMeters: 9100, distanceNeedsReview: false, ...partial,
  };
  const statement = computeWeeklyStatement({ weekStart: '2026-11-30', stops: [input], advances: [], paidBefore: [] }, WEEKLY_POLICY_V1);
  return statement.days.flatMap(day => day.stops)[0];
}

test('rótulos de semana, dia e mês', () => {
  assert.equal(weekRangeLabel('2026-11-30'), '30 nov – 6 dez');
  assert.equal(weekTitle('2026-11-30'), 'Semana de 30/11 a 06/12');
  assert.equal(dayLongLabel('2026-12-03'), 'Quinta, 3 de dezembro');
  assert.equal(dayShortLabel('2026-12-03'), 'qui, 3 de dez');
  assert.equal(monthLabel('2026-12', '2026-12-09'), 'Dezembro');
  assert.equal(monthLabel('2025-12', '2026-12-09'), 'Dezembro de 2025');
});

test('etiqueta da situação da semana', () => {
  assert.deepEqual(weekStateChip({ status: 'draft', balanceCents: 100, payout: null }), { label: 'Em conferência', tone: 'gray' });
  assert.deepEqual(weekStateChip({ status: 'closed', balanceCents: 100, payout: null }), { label: 'Fechada · aguardando pagamento', tone: 'amber' });
  assert.deepEqual(weekStateChip({ status: 'closed', balanceCents: 100, payout: null }, true), { label: 'Aguardando pagamento', tone: 'amber' });
  const payout = { paidOn: '2026-12-02', method: 'pix' as const, cents: 100 };
  assert.deepEqual(weekStateChip({ status: 'closed', balanceCents: 100, payout }), { label: 'Paga em 02/12 · Pix', tone: 'green' });
  assert.deepEqual(weekStateChip({ status: 'closed', balanceCents: 100, payout }, true), { label: 'Pago', tone: 'green' });
  assert.deepEqual(weekStateChip({ status: 'closed', balanceCents: 0, payout: null }), { label: 'Fechada · nada a receber', tone: 'gray' });
  assert.deepEqual(weekStateChip({ status: 'closed', balanceCents: 0, payout: null }, true), { label: 'Nada a receber', tone: 'gray' });
  assert.deepEqual(weekStateChip({ status: 'closed', balanceCents: -2000, payout: null }), { label: 'Saldo negativo de R$\u00a020,00', tone: 'red' });
  assert.deepEqual(weekStateChip({ status: 'closed', balanceCents: -2000, payout: null }, true), { label: 'Saldo negativo', tone: 'red' });
});

test('fatos da parada escritos para o entregador', () => {
  const failure = stopOf({ status: 'failed', failureReason: 'ausente', wentToLocation: false });
  const facts = driverStopFacts(failure, false);
  assert.equal(facts.fee.note, 'Sem taxa: você não foi até o local');
  assert.equal(facts.visit?.source, 'Informado por você no app');
  assert.equal(driverStopFacts(failure, true).visit?.source, 'Ajustado pelo financeiro');
  const unknown = stopOf({ status: 'failed', failureReason: 'ausente', wentToLocation: null });
  assert.equal(driverStopFacts(unknown, false).visit?.source, 'Você não informou no app');
  const manual: WeeklyStopResult = { ...stopOf({}), feeReason: 'manual', feeCents: 1000 };
  assert.equal(driverStopFacts(manual, false).fee.note, 'Taxa definida pelo financeiro');
});

test('nota da meta do bônus', () => {
  assert.equal(driverGoalNote(stopOf({})), 'Conta como realizada na meta do bônus.');
  assert.equal(driverGoalNote(stopOf({ status: 'failed', failureReason: 'ausente', wentToLocation: true })), 'Falha com ida ao local: a taxa é paga, mas conta como falha na meta do bônus.');
  assert.equal(driverGoalNote(stopOf({ status: 'failed', failureReason: 'recusou', wentToLocation: true })), 'Falha com ida ao local: a taxa é paga, mas conta como falha na meta do bônus.');
  assert.equal(driverGoalNote(stopOf({ status: 'failed', wentToLocation: false })), 'Conta como falha na meta do bônus.');
  assert.equal(driverGoalNote(stopOf({ status: 'failed', wentToLocation: null })), 'Conta como falha na meta do bônus.');
  assert.equal(driverGoalNote(stopOf({ status: 'failed', wentToLocation: false, manualCreditCents: 900 })), 'Conta como falha na meta do bônus.');
  assert.equal(driverGoalNote(stopOf({ orderNumber: null, manualCreditCents: 900 })), 'Não conta na meta do bônus.');
  assert.equal(driverGoalNote(stopOf({ status: 'open' })), 'Não conta na meta do bônus.');
  assert.equal(driverGoalNote({ ...stopOf({}), classification: 'paid_elsewhere' }), 'Não conta de novo na meta: o pedido já conta na outra parada.');
  assert.equal(driverGoalNote({ ...stopOf({ status: 'failed', failureReason: 'ausente', wentToLocation: true }), classification: 'paid_elsewhere' }), 'Conta como falha na meta do bônus.');
});

test('explicação da taxa', () => {
  assert.deepEqual(feeExplanation(stopOf({ distanceMeters: 9100 }), WEEKLY_RULE_V1),
    { title: 'Faixa de 7 a 15 km', hint: 'Goiânia e Aparecida de Goiânia pagam pela distância da loja' });
  assert.equal(feeExplanation(stopOf({ distanceMeters: 3000 }), WEEKLY_RULE_V1).title, 'Faixa até 7 km');
  assert.equal(feeExplanation(stopOf({ distanceMeters: 20000 }), WEEKLY_RULE_V1).title, 'Faixa acima de 15 km');
  assert.deepEqual(feeExplanation(stopOf({ city: 'Trindade', distanceMeters: null }), WEEKLY_RULE_V1), { title: 'Taxa fixa de Trindade', hint: null });
  assert.deepEqual(feeExplanation({ ...stopOf({}), feeReason: 'manual', feeCents: 900 }, WEEKLY_RULE_V1), { title: 'Taxa definida pelo financeiro', hint: null });
  assert.deepEqual(feeExplanation(stopOf({ distanceMeters: null }), WEEKLY_RULE_V1), { title: 'Taxa a confirmar', hint: 'A distância da loja ainda vai ser medida.' });
  assert.deepEqual(feeExplanation(stopOf({ city: 'Inhumas' }), WEEKLY_RULE_V1), { title: 'Taxa a confirmar', hint: 'A cidade não está na tabela. O financeiro define a taxa.' });
  const unpaid = stopOf({ status: 'failed', wentToLocation: false });
  assert.deepEqual(feeExplanation(unpaid, WEEKLY_RULE_V1), { title: 'Sem taxa: você não foi até o local', hint: null });
});

test('meta do bônus', () => {
  const empty = computeWeeklyStatement({ weekStart: '2026-11-30', stops: [], advances: [], paidBefore: [] }, WEEKLY_POLICY_V1);
  assert.deepEqual(bonusGoal(empty, 'draft'), { percentLabel: '–', targetLabel: '95%', widthPercent: 0, met: false, message: 'Sem pedidos nesta semana' });
  const stops: WeeklyStopInput[] = [1, 2, 3, 4, 5].map(n => ({
    stopKey: 's' + n, routeId: 'r' + n, routeCode: 'R' + n, routeDate: '2026-12-0' + n, sequence: 1, orderNumber: String(1000 + n),
    city: 'Trindade', neighborhood: null, status: 'completed', failureReason: null, wentToLocation: null,
    cancelled: false, notOrder: false, distanceMeters: null, distanceNeedsReview: false,
  }));
  const met = computeWeeklyStatement({ weekStart: '2026-11-30', stops, advances: [], paidBefore: [] }, WEEKLY_POLICY_V1);
  const closed = bonusGoal(met, 'closed');
  assert.equal(closed.met, true);
  assert.equal(closed.widthPercent, 100);
  assert.equal(closed.message, 'Meta batida: bônus de R$\u00a0150,00');
  assert.equal(bonusGoal(met, 'draft').message, 'Meta batida até agora: o bônus entra no fechamento');
  const missed = computeWeeklyStatement({ weekStart: '2026-11-30', stops: [stops[0], { ...stops[1], status: 'failed', wentToLocation: false }], advances: [], paidBefore: [] }, WEEKLY_POLICY_V1);
  const result = bonusGoal(missed, 'closed');
  assert.equal(result.met, false);
  assert.equal(result.message, 'Meta não batida: o bônus pede 95% de realizados');
  assert.equal(result.widthPercent, 50);
  assert.equal(bonusGoal(missed, 'draft', true).message, 'Meta ainda não batida: o bônus pede 95% de realizados');
  assert.equal(bonusGoal(met, 'draft', true).message, 'Meta batida até agora: o bônus entra no fechamento');
});

test('mensagens de erro das telas do entregador', () => {
  const fallback = () => 'reserva';
  assert.equal(driverEarningsMessage(new Error('x'), false, fallback), 'Sem conexão. Confira a internet e tente de novo.');
  assert.equal(driverEarningsMessage(new EarningsRequestError(404, 'assist_expired'), true, fallback), 'Acesso encerrado. Abra de novo pelo painel.');
  assert.equal(driverEarningsMessage(new EarningsRequestError(404, 'assist_not_found'), true, fallback), 'Acesso encerrado. Abra de novo pelo painel.');
  assert.equal(driverEarningsMessage(new EarningsRequestError(404, 'earnings_weekly_not_found'), true, fallback), 'Os ganhos por semana ainda não estão disponíveis.');
  assert.equal(driverEarningsMessage(new EarningsRequestError(500, 'outro'), true, fallback), 'reserva');
});

test('plural usa a forma singular só para 1', () => {
  assert.equal(plural(1, 'pedido', 'pedidos'), '1 pedido');
  assert.equal(plural(0, 'pedido', 'pedidos'), '0 pedidos');
  assert.equal(plural(2, 'falha', 'falhas'), '2 falhas');
  assert.equal(plural(1, 'pedido realizado', 'pedidos realizados'), '1 pedido realizado');
});

test('validWeekDay: semana é segunda-feira e o dia está dentro dela', () => {
  assert.deepEqual(validWeekDay('2026-11-30', '2026-12-06'), { week: '2026-11-30', day: '2026-12-06' });
  assert.deepEqual(validWeekDay('2026-11-30', '2026-11-30'), { week: '2026-11-30', day: '2026-11-30' });
  assert.equal(validWeekDay('2026-12-01', '2026-12-02'), null); // terça
  assert.equal(validWeekDay('2026-11-30', '2026-13-45'), null);
  assert.equal(validWeekDay('2026-11-30', 'abc'), null);
  assert.equal(validWeekDay('2026-11-30', '2026-12-07'), null); // próxima semana
  assert.equal(validWeekDay('2026-11-30', '2026-11-29'), null);
  assert.equal(validWeekDay(undefined, undefined), null);
  assert.equal(validWeekDay(['2026-11-30'], '2026-12-01'), null);
});

test('homeWeekState: sem semanas, semana pedida inexistente e semana mostrada', () => {
  const closing = { weekStart: '2026-11-30' } as never;
  const weeks = [{ weekStart: '2026-11-30' }] as never;
  assert.equal(homeWeekState({ weeks: [], closing: null }), 'none');
  assert.equal(homeWeekState({ weeks, closing: null }), 'missing');
  assert.equal(homeWeekState({ weeks: [{ weekStart: '2026-11-23' }] as never, closing }), 'missing');
  assert.equal(homeWeekState({ weeks, closing }), 'shown');
});

// ---- prévia da semana atual (etapa 4, tarefa 5) ----
test('currentWeekStart usa o dia de São Paulo', () => {
  assert.equal(currentWeekStart(Date.parse('2026-12-07T02:30:00Z')), '2026-11-30');
  assert.equal(currentWeekStart(Date.parse('2026-12-07T03:30:00Z')), '2026-12-07');
});

test('driverWeekUrl: semana atual ou nenhuma vai para a prévia', () => {
  assert.equal(driverWeekUrl(null, '2026-12-07'), '/api/driver/earnings/semana-atual');
  assert.equal(driverWeekUrl('2026-12-07', '2026-12-07'), '/api/driver/earnings/semana-atual');
  assert.equal(driverWeekUrl('2026-11-30', '2026-12-07'), '/api/driver/earnings/semanal?week=2026-11-30');
});

test('withLiveWeek põe a semana ao vivo na lista e não mexe no fechamento', () => {
  const past = { ...savedPage, weeks: savedPage.weeks.filter(item => item.weekStart !== '2026-12-07') };
  const merged = withLiveWeek(past, liveWeekPage);
  assert.equal(merged.weeks[0].weekStart, '2026-12-07');
  assert.equal(merged.weeks[0].live, true);
  assert.equal(merged.weeks.length, past.weeks.length + 1);
  assert.equal(merged.closing!.weekStart, '2026-11-30');
  const replaced = withLiveWeek(savedPage, liveWeekPage);
  assert.equal(replaced.weeks.filter(item => item.weekStart === '2026-12-07').length, 1);
  assert.equal(replaced.weeks[0].live, true);
  assert.deepEqual(withLiveWeek(past, { ...liveWeekPage, weeks: liveWeekPage.weeks.map(item => ({ ...item, live: undefined })) }).weeks, past.weeks);
  assert.equal(withLiveWeek(past, undefined).weeks, past.weeks);
  assert.equal(liveWeekOf(liveWeekPage)!.weekStart, '2026-12-07');
  assert.equal(liveWeekOf(savedPage), null);
  assert.equal(liveWeekOf(undefined), null);
});

test('textos da prévia', () => {
  const live = { status: 'draft' as const, balanceCents: 100, payout: null, live: true as const };
  assert.deepEqual(weekStateChip(live), { label: 'Prévia · semana em andamento', tone: 'gray' });
  assert.deepEqual(weekStateChip(live, true), { label: 'Prévia', tone: 'gray' });
  assert.equal(pendingFeesNote(0), null);
  assert.equal(pendingFeesNote(1), '+ 1 pedido a confirmar');
  assert.equal(pendingFeesNote(2), '+ 2 pedidos a confirmar');
  assert.equal(liveUpdatedLabel('2026-12-09T17:32:00.000Z'), 'Prévia atualizada às 14:32');
  assert.equal(liveWeekNote, 'Prévia da semana em andamento: os valores mudam com as entregas e só valem depois do fechamento.');
});

test('livePending: só parada aberta que ainda pode pagar, na prévia', () => {
  const open = stopOf({ status: 'open' });
  assert.equal(open.classification, 'open');
  assert.equal(livePending(open, true), true);
  assert.equal(livePending(open, false), false);
  const notOrder = stopOf({ status: 'open', orderNumber: null });
  assert.equal(notOrder.classification, 'not_order');
  assert.equal(livePending(notOrder, true), false);
  assert.equal(livePending({ ...open, cancelled: true }, true), false);
});
