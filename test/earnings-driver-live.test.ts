import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeWeeklyStatement } from '../src/lib/earnings/weekly.ts';
import { policyFromRule, WEEKLY_RULE_IN_FORCE_V1 } from '../src/lib/earnings/weekly-rule.ts';
import type { WeeklyDriverPage, WeeklyDriverWeek, WeeklyLiveContext } from '../src/lib/earnings/weekly-contract.ts';
import { applyWeeklyOverrides, weeklySourceFromRoutes, type WeeklyRouteDoc } from '../src/lib/server/earnings/weekly-source.ts';
import { liveDriverPage, liveStatementFor } from '../src/lib/server/earnings/driver-live.ts';

const WEEK = '2026-12-07';
const rule = WEEKLY_RULE_IN_FORCE_V1;
const emptyLive: WeeklyLiveContext = { firstWeek: '2026-11-23', marks: [], distances: [], advances: [], paidElsewhere: [] };

function stopsOf(docs: Record<string, unknown>[], date = '2026-12-08') {
  const route: WeeklyRouteDoc = { id: 'r1', data: { status: 'completed', driverId: 'uid-a', code: 'LNS-1', plannedDate: date, stops: docs } };
  return weeklySourceFromRoutes([route], WEEK)[0]?.stops ?? [];
}
const goiania = (id: string, order: string, rua: string, extra: Record<string, unknown> = {}) =>
  ({ id, orderNumber: order, cidade: 'Goiânia', bairro: 'Centro', rua, cep: '74000-000', deliveryStatus: 'completed', ...extra });
const dist = (rua: string, meters: number) => ({ addressKey: `${rua.toLowerCase()}|74000000`, distanceMeters: meters, status: 'measured' as const, travelMode: 'TWO_WHEELER' as const, cepDivergent: false });

test('prévia: endereço sem distância fica a confirmar e não soma', () => {
  const stops = stopsOf([goiania('a', 'P1', 'Rua A'), goiania('b', 'P2', 'Rua B'), goiania('c', 'P3', 'Rua C')]);
  const statement = liveStatementFor(WEEK, stops, { ...emptyLive, distances: [dist('Rua A', 3000), dist('Rua B', 5000)] }, rule);
  const results = statement.days.flatMap(day => day.stops);
  const missing = results.filter(stop => stop.feeReason === 'missing_distance');
  assert.equal(missing.length, 1);
  assert.equal(missing[0].feeCents, null);
  assert.equal(statement.totals.pendingFees, 1);
  const others = results.filter(stop => stop.feeCents !== null).reduce((sum, stop) => sum + (stop.feeCents ?? 0), 0);
  assert.ok(others > 0);
  assert.equal(statement.totals.feesCents, others);
});

test('prévia: marcação e distância do banco sobrepõem a fonte', () => {
  const stops = stopsOf([
    goiania('a', 'P1', 'Rua A'),
    goiania('f', 'P2', 'Rua F', { deliveryStatus: 'failed', failureReason: 'ausente', wentToLocation: false }),
  ]);
  const keyA = stops.find(stop => stop.orderNumber === 'P1')!.stopKey;
  const keyF = stops.find(stop => stop.orderNumber === 'P2')!.stopKey;
  const statement = liveStatementFor(WEEK, stops, {
    ...emptyLive,
    distances: [dist('Rua A', 3000), dist('Rua F', 3000)],
    marks: [
      { stopKey: keyA, cancelled: false, notOrder: false, wentToLocation: null, manualFeeCents: 2500 },
      { stopKey: keyF, cancelled: false, notOrder: false, wentToLocation: true, manualFeeCents: null },
    ],
  }, rule);
  const results = statement.days.flatMap(day => day.stops);
  const a = results.find(stop => stop.stopKey === keyA)!;
  assert.equal(a.feeCents, 2500);
  assert.equal(a.feeReason, 'manual');
  const f = results.find(stop => stop.stopKey === keyF)!;
  assert.equal(f.payable, true);
});

test('prévia: pedido de paidElsewhere sai como pago em outro fechamento', () => {
  const stops = stopsOf([goiania('a', 'P1', 'Rua A')]);
  const orderKey = liveStatementFor(WEEK, stops, { ...emptyLive, distances: [dist('Rua A', 3000)] }, rule).days[0].stops[0].orderKey!;
  const statement = liveStatementFor(WEEK, stops, { ...emptyLive, distances: [dist('Rua A', 3000)], paidElsewhere: [orderKey] }, rule);
  const stop = statement.days[0].stops[0];
  assert.equal(stop.classification, 'paid_elsewhere');
  // O cálculo existente deixa a taxa de parada não paga em 0 (como o fechamento); o que importa é não pagar.
  assert.equal(stop.payable, false);
  assert.equal(stop.feeCents ?? 0, 0);
  assert.equal(statement.totals.feesCents, 0);
});

test('prévia: bônus fica fora do total mesmo com a meta batida', () => {
  const dates = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'];
  const stops = dates.flatMap((date, index) => stopsOf([goiania(`s${index}`, `P${index}`, 'Rua A')], date).map(stop => ({ ...stop, routeId: `r${index}`, stopKey: `r${index}|${stop.stopKey}` })));
  const statement = liveStatementFor(WEEK, stops, { ...emptyLive, distances: [dist('Rua A', 3000)] }, rule);
  const raw = computeWeeklyStatement({
    weekStart: WEEK, stops: applyWeeklyOverrides(stops, [], [dist('Rua A', 3000)]), advances: [], paidBefore: [],
  }, policyFromRule(rule.version, rule.definition));
  assert.ok(raw.totals.bonusCents > 0, 'controle: o cálculo cru paga bônus neste cenário');
  assert.equal(statement.totals.grossCents, raw.totals.grossCents - raw.totals.bonusCents);
  assert.equal(statement.totals.balanceCents, raw.totals.balanceCents - raw.totals.bonusCents);
  assert.equal(statement.totals.targetMet, true);
  assert.equal(statement.totals.bonusCents, 0);
  assert.equal(statement.totals.grossCents, statement.totals.feesCents + statement.totals.allowanceCents);
  assert.equal(statement.totals.balanceCents, statement.totals.grossCents - statement.totals.advancesCents);
});

test('prévia: adiantamento do banco desconta do saldo, sem nota', () => {
  const stops = stopsOf([goiania('a', 'P1', 'Rua A')]);
  const statement = liveStatementFor(WEEK, stops, {
    ...emptyLive, distances: [dist('Rua A', 3000)],
    advances: [{ id: '30000000-0000-4000-8000-000000000001', paidOn: '2026-12-09', cents: 5000 }],
  }, rule);
  assert.equal(statement.advances[0].note, null);
  assert.equal(statement.totals.balanceCents, statement.totals.grossCents - 5000);
});

function savedPage(weeks: Partial<WeeklyDriverWeek>[]): WeeklyDriverPage {
  return {
    weeks: weeks.map(week => ({ status: 'closed', provisional: false, revision: 1, grossCents: 1000, balanceCents: 1000, closedAt: '2026-12-01T00:00:00Z', payout: null, ...week }) as WeeklyDriverWeek),
    closing: null, rule, payout: { paidOn: '2026-12-02', method: 'pix', cents: 1 }, adjustedVisits: ['old'],
  };
}

test('página da prévia: semana ao vivo no topo, marcada como prévia, sem pagamento', () => {
  const stops = stopsOf([goiania('a', 'P1', 'Rua A')]);
  const statement = liveStatementFor(WEEK, stops, { ...emptyLive, distances: [dist('Rua A', 3000)] }, rule);
  const page = liveDriverPage(savedPage([{ weekStart: '2026-11-23' }, { weekStart: '2026-11-30' }]), WEEK, statement, emptyLive, '2026-12-10T12:00:00.000Z');
  assert.deepEqual(page.weeks.map(week => week.weekStart), ['2026-12-07', '2026-11-30', '2026-11-23']);
  assert.equal(page.weeks[0].live, true);
  assert.equal(page.weeks[0].status, 'draft');
  assert.equal(page.closing?.status, 'draft');
  assert.equal(page.payout, null);
  assert.equal(page.live?.computedAt, '2026-12-10T12:00:00.000Z');
});

test('página da prévia: rascunho salvo da semana é substituído pela prévia e mantém a revisão', () => {
  const statement = liveStatementFor(WEEK, [], emptyLive, rule);
  const page = liveDriverPage(savedPage([{ weekStart: WEEK, status: 'draft', revision: 3, closedAt: null }, { weekStart: '2026-11-30' }]), WEEK, statement, emptyLive, '2026-12-10T12:00:00.000Z');
  assert.equal(page.weeks.filter(week => week.weekStart === WEEK).length, 1);
  assert.equal(page.closing?.revision, 3);
});

test('página da prévia: visitas ajustadas vêm das marcações com ida ao local', () => {
  const statement = liveStatementFor(WEEK, [], emptyLive, rule);
  const live: WeeklyLiveContext = { ...emptyLive, marks: [
    { stopKey: 'k1', cancelled: false, notOrder: false, wentToLocation: true, manualFeeCents: null },
    { stopKey: 'k2', cancelled: false, notOrder: false, wentToLocation: false, manualFeeCents: null },
    { stopKey: 'k3', cancelled: true, notOrder: false, wentToLocation: null, manualFeeCents: null },
  ] };
  const page = liveDriverPage(savedPage([]), WEEK, statement, live, '2026-12-10T12:00:00.000Z');
  assert.deepEqual(page.adjustedVisits, ['k1', 'k2']);
});

test('semana sem nenhuma rota: totais zerados, nenhum dia, nenhum NaN', () => {
  const statement = liveStatementFor(WEEK, [], emptyLive, rule);
  assert.equal(statement.days.length, 0);
  assert.equal(statement.totals.grossCents, 0);
  assert.equal(statement.totals.balanceCents, 0);
  assert.equal(statement.totals.feesCents, 0);
  assert.equal(statement.totals.realizedBasisPoints, null);
  assert.equal(statement.totals.bonusDays, 0);
  const bad: string[] = [];
  const walk = (value: unknown, path: string) => {
    if (typeof value === 'number' && !Number.isFinite(value)) bad.push(path);
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) walk(item, `${path}.${key}`);
  };
  walk(statement, 'statement');
  walk(liveDriverPage(savedPage([]), WEEK, statement, emptyLive, '2026-12-10T12:00:00.000Z'), 'page');
  assert.deepEqual(bad, []);
});
