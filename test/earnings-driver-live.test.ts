import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeWeeklyStatement, orderKeyOf } from '../src/lib/earnings/weekly.ts';
import { policyFromRule, WEEKLY_RULE_IN_FORCE_V1 } from '../src/lib/earnings/weekly-rule.ts';
import type { WeeklyDriverPage, WeeklyDriverWeek, WeeklyLiveContext } from '../src/lib/earnings/weekly-contract.ts';
import { applyWeeklyOverrides, weeklySourceFromRoutes, type WeeklyRouteDoc } from '../src/lib/server/earnings/weekly-source.ts';
import { clearDriverLiveCache, DRIVER_LIVE_TTL_MS, liveDriverPage, liveStatementFor, readDriverLiveWeek, type DriverLiveDeps } from '../src/lib/server/earnings/driver-live.ts';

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

test('prévia da reentrega conserva a entrega, mas credita só o adicional e não duplica o frete anterior', () => {
  const stops = stopsOf([goiania('a', 'P1', 'Rua A')]);
  const mark = { stopKey: stops[0].creditKey!, cancelled: false, notOrder: false, wentToLocation: null, manualFeeCents: 1500 };
  const live = { ...emptyLive, paidElsewhere: ['P1'], marks: [mark], distances: [dist('Rua A', 16359)] };
  const statement = liveStatementFor(WEEK, stops, live, rule);
  const stop = statement.days[0].stops[0];
  assert.equal(stop.status, 'completed');
  assert.equal(stop.classification, 'manual_redelivery');
  assert.equal(statement.totals.balanceCents, 1500);
  assert.equal(statement.totals.daysWorked + statement.totals.realized + statement.totals.failures, 0);
  assert.deepEqual(statement.paidOrders, []);
  const failed = stopsOf([goiania('a', 'P1', 'Rua A', { deliveryStatus: 'failed', wentToLocation: true })]);
  assert.equal(liveStatementFor(WEEK, failed, live, rule).totals.balanceCents, 0);
});

test('prévia do entregador aplica créditos de tentativa e sem baixa sem diária, sem mudar resultados nem criar outro frete principal', () => {
  const stops = stopsOf([
    goiania('a', 'P1', 'Rua A', { deliveryStatus: 'failed', wentToLocation: true }),
    goiania('b', 'P2', 'Rua B', { deliveryStatus: 'pending' }),
  ]);
  const marks = stops.map((stop, index) => ({
    stopKey: stop.creditKey!, cancelled: false, notOrder: false, wentToLocation: null,
    manualFeeCents: index === 0 ? 1200 : 750,
  }));
  const statement = liveStatementFor(WEEK, stops, { ...emptyLive, marks }, rule);
  assert.deepEqual(statement.days[0].stops.map(stop => [stop.status, stop.classification, stop.feeCents]),
    [['failed', 'manual_attempt', 1200], ['open', 'manual_open', 750]]);
  assert.equal(statement.totals.balanceCents, 1950);
  assert.equal(statement.totals.failures, 1);
  assert.equal(statement.totals.realized, 0);
  assert.deepEqual(statement.paidOrders, ['P2']);
  assert.ok(!JSON.stringify(statement).includes('credit:'));
  const claimed = liveStatementFor(WEEK, stops, { ...emptyLive, marks, paidElsewhere: ['P1', 'P2'] }, rule);
  assert.equal(claimed.totals.balanceCents, 1200);
  assert.deepEqual(claimed.paidOrders, []);
});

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

// ---- leitura ao vivo (servidor) ----
const WED = Date.parse('2026-12-09T15:00:00Z');
type Call = { name: string; body: Record<string, unknown> };
function liveRig(options: { enabled?: boolean; routes?: Record<string, WeeklyRouteDoc[]>; routesError?: boolean; live?: Record<string, unknown>; page?: Record<string, unknown> } = {}) {
  const state = { now: WED, calls: [] as Call[], reads: [] as string[], logs: [] as string[] };
  const rpc = async <T,>(name: string, body: Record<string, unknown>) => {
    state.calls.push({ name, body });
    if (name.endsWith('_live')) {
      return { weeks: [], closing: null, rule, payout: null, adjustedVisits: [], live: { ...emptyLive, ...(options.live ?? {}) }, ...(options.page ?? {}) } as T;
    }
    return { weeks: [], closing: null } as T;
  };
  const deps: DriverLiveDeps = {
    liveEnabled: () => options.enabled ?? true,
    readDriverRoutes: async (uid, week) => {
      state.reads.push(uid + '|' + week);
      if (options.routesError) throw new Error('firestore fora');
      return options.routes?.[uid] ?? [];
    },
    now: () => state.now,
    log: message => { state.logs.push(message); },
  };
  return { state, rpc, deps };
}
const routeOf = (uid: string, stops: Record<string, unknown>[], id = 'r-' + uid): WeeklyRouteDoc =>
  ({ id, data: { status: 'completed', driverId: uid, code: 'LNS-' + id, plannedDate: '2026-12-08', stops } });

test('chave da prévia desligada: lê a página salva sem semana e não lê o Firestore', async () => {
  clearDriverLiveCache();
  const { state, rpc, deps } = liveRig({ enabled: false });
  const page = await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.deepEqual(state.calls, [{ name: 'rota_earnings_weekly_driver_read', body: { p_week_start: null } }]);
  assert.deepEqual(state.reads, []);
  assert.equal(page.live, undefined);
});

test('entregador sem sourceUid: página salva, sem Firestore', async () => {
  clearDriverLiveCache();
  const { state, rpc, deps } = liveRig();
  await readDriverLiveWeek(rpc, deps, { sourceUid: null, assist: false });
  assert.deepEqual(state.calls.map(call => call.name), ['rota_earnings_weekly_driver_read']);
  assert.deepEqual(state.reads, []);
});

test('conta do entregador: lê as rotas dele e chama a RPC própria com as chaves sem repetir', async () => {
  clearDriverLiveCache();
  const routes = { 'uid-a': [routeOf('uid-a', [goiania('a', 'P1', 'Rua A'), goiania('b', 'P2', 'Rua A'), goiania('c', '', 'Rua C')])] };
  const { state, rpc, deps } = liveRig({ routes });
  await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.deepEqual(state.reads, ['uid-a|' + WEEK]);
  assert.equal(state.calls.length, 1);
  const call = state.calls[0];
  assert.equal(call.name, 'rota_earnings_weekly_driver_live');
  assert.equal(call.body.p_week_start, WEEK);
  const keys = call.body.p_stop_keys as string[];
  // Três paradas e uma chave de frete avulso para cada uma, inclusive a sem número de pedido.
  assert.equal(new Set(keys).size, 6);
  assert.equal(keys.filter(key => key.startsWith('credit:completed:')).length, 3);
  assert.deepEqual(call.body.p_address_keys, ['rua a|74000000', 'rua c|74000000']);
  assert.deepEqual(call.body.p_order_keys, [orderKeyOf('P1'), orderKeyOf('P2')]);
  assert.equal((call.body.p_order_keys as string[]).length, 2);
  assert.ok(!('p_source_uid' in call.body));
});

test('RPC sem contexto da prévia: registra o log e devolve a leitura salva', async () => {
  clearDriverLiveCache();
  const { state, rpc, deps } = liveRig({ page: { live: undefined } });
  const page = await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.deepEqual(state.logs, ['earnings_driver_live_context_missing']);
  assert.deepEqual(state.calls.map(call => call.name), ['rota_earnings_weekly_driver_live', 'rota_earnings_weekly_driver_read']);
  assert.equal(page.live, undefined);
});

test('rota de outro driverId que chegue na leitura fica de fora', async () => {
  clearDriverLiveCache();
  const routes = { 'uid-a': [routeOf('uid-a', [goiania('a', 'P1', 'Rua A')]), routeOf('uid-b', [goiania('x', 'P9', 'Rua X')], 'r-b')] };
  const { state, rpc, deps } = liveRig({ routes });
  await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  const body = state.calls[0].body;
  assert.equal((body.p_stop_keys as string[]).length, 2);
  assert.deepEqual(body.p_address_keys, ['rua a|74000000']);
});

test('operador: chama a RPC do operador com o p_source_uid do acesso', async () => {
  clearDriverLiveCache();
  const { state, rpc, deps } = liveRig();
  await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: true });
  assert.equal(state.calls[0].name, 'rota_earnings_weekly_assist_live');
  assert.equal(state.calls[0].body.p_source_uid, 'uid-a');
  clearDriverLiveCache();
  const off = liveRig({ enabled: false });
  await readDriverLiveWeek(off.rpc, off.deps, { sourceUid: 'uid-a', assist: true });
  assert.deepEqual(off.state.calls, [{ name: 'rota_earnings_weekly_assist_read', body: { p_source_uid: 'uid-a', p_week_start: null } }]);
});

test('a resposta não leva o contexto do banco', async () => {
  clearDriverLiveCache();
  const routes = { 'uid-a': [routeOf('uid-a', [goiania('a', 'P1', 'Rua A')])] };
  const { state, rpc, deps } = liveRig({
    routes, live: { paidElsewhere: ['P7'], marks: [{ stopKey: 'order:p1', cancelled: false, notOrder: false, wentToLocation: null, manualFeeCents: null }], distances: [dist('Rua A', 3000)] },
  });
  const page = await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  const json = JSON.stringify(page);
  // O extrato tem a contagem totals.paidElsewhere; o que não pode vazar é o contexto do banco (chaves e pedidos).
  for (const word of ['"marks"', '"distances"', '"firstWeek"', '"P7"', '"reason"']) assert.ok(!json.includes(word), word);
  assert.deepEqual(Object.keys(page).sort(), ['adjustedVisits', 'closing', 'live', 'payout', 'rule', 'weeks']);
  assert.deepEqual(Object.keys(page.live!), ['computedAt']);
  assert.deepEqual(page.live, { computedAt: new Date(state.now).toISOString() });
  assert.equal(page.weeks[0].live, true);
});

test('semana atual já fechada: devolve o fechamento salvo, sem prévia', async () => {
  clearDriverLiveCache();
  const closedStatement = liveStatementFor(WEEK, [], emptyLive, rule);
  const closing = { weekStart: WEEK, status: 'closed', revision: 3, statement: closedStatement, updatedAt: '2026-12-09T10:00:00Z', closedAt: '2026-12-09T10:00:00Z' };
  const { rpc, deps } = liveRig({ page: { closing } });
  const page = await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.equal(page.live, null);
  assert.equal(page.closing?.status, 'closed');
  assert.equal(page.closing?.revision, 3);
});

test('semana antes da primeira semana do fechamento: página salva sem semana', async () => {
  clearDriverLiveCache();
  const { state, rpc, deps } = liveRig({ live: { firstWeek: '2026-12-14' } });
  const page = await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.deepEqual(state.calls.map(call => call.name), ['rota_earnings_weekly_driver_live', 'rota_earnings_weekly_driver_read']);
  assert.deepEqual(state.calls[1].body, { p_week_start: null });
  assert.equal(page.live, undefined);
  await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.equal(state.reads.length, 2, 'não guarda no cache');
});

test('Firestore falha: registra no log e devolve a página salva, sem chamar a RPC nova', async () => {
  clearDriverLiveCache();
  const { state, rpc, deps } = liveRig({ routesError: true });
  const page = await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.deepEqual(state.logs, ['earnings_driver_live_routes_failed']);
  assert.deepEqual(state.calls.map(call => call.name), ['rota_earnings_weekly_driver_read']);
  assert.equal(page.live, undefined);
});

test('segunda leitura em menos de 1 minuto vem do cache; depois de 1 minuto lê de novo', async () => {
  clearDriverLiveCache();
  const { state, rpc, deps } = liveRig();
  const first = await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  state.now += 59_000;
  const second = await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.equal(state.reads.length, 1);
  assert.deepEqual(second, first);
  state.now += 2_000;
  assert.ok(59_000 + 2_000 > DRIVER_LIVE_TTL_MS);
  await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.equal(state.reads.length, 2);
});

test('cache separado por entregador', async () => {
  clearDriverLiveCache();
  const routes = { 'uid-a': [routeOf('uid-a', [goiania('a', 'P1', 'Rua A')])], 'uid-b': [routeOf('uid-b', [goiania('b', 'P2', 'Rua B'), goiania('c', 'P3', 'Rua C')])] };
  const { state, rpc, deps } = liveRig({ routes });
  await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-a', assist: false });
  await readDriverLiveWeek(rpc, deps, { sourceUid: 'uid-b', assist: false });
  assert.deepEqual(state.reads, ['uid-a|' + WEEK, 'uid-b|' + WEEK]);
  assert.equal((state.calls[0].body.p_stop_keys as string[]).length, 2);
  assert.equal((state.calls[1].body.p_stop_keys as string[]).length, 4);
});
