import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { computeWeeklyStatement, weeklyFeeMode } from '../src/lib/earnings/weekly.ts';
import { WEEKLY_RULE_IN_FORCE_V1, WEEKLY_RULE_V1 } from '../src/lib/earnings/weekly-rule.ts';
import { activePayout, weeklyCommandSchema, weeklyPayoutVoidNote, type WeeklyContext, type WeeklyReviewRow } from '../src/lib/earnings/weekly-contract.ts';
import { applyWeeklyOverrides, routeDayOf, routePointFor, stopAddressLine, stopDetailsOf, weeklyRouteWindow, weeklySourceFromRoutes, type WeeklyRouteDoc } from '../src/lib/server/earnings/weekly-source.ts';
import { applyWeeklyCommand, MEASURE_BUDGET_MS, readDriverWallet, readDriverWeekly, readWeeklyWeek, traceWeeklyStop, type WeeklyDeps } from '../src/lib/server/earnings/weekly-closing.ts';
import { EarningsError } from '../src/lib/server/earnings/transport.ts';

const DRIVER_ID = '10000000-0000-4000-8000-000000000002';
// 2026-11-24 00:00 em São Paulo = 03:00Z
const tuesday = { seconds: Date.parse('2026-11-24T03:00:00.000Z') / 1000, nanoseconds: 0 };

const routes: WeeklyRouteDoc[] = [
  { id: 'route-a', data: {
    status: 'completed', driverId: 'uid-rafael', code: 'LNS-0428-A', plannedDate: tuesday, driverInfo: { name: 'Rafael Fernandes de Souza' },
    stops: [
      { id: 's1', orderNumber: 'P4973', cidade: 'Senador Canedo', bairro: 'Jardim Liberdade', rua: 'Rua 10', cep: '75250-000', deliveryStatus: 'completed' },
      { id: 's2', orderNumber: 'P4970', cidade: 'Goiânia', bairro: 'Goiânia 2', rua: 'Rua GO-2', numero: '15', cep: '74663-520', deliveryStatus: 'completed' },
      { id: 's3', orderNumber: 'P5004', cidade: 'Goiânia', bairro: 'Setor Bueno', rua: 'Rua T-30', cep: '74215-060', deliveryStatus: 'failed', failureReason: 'ausente', wentToLocation: true },
      { id: 's4', customerName: 'Embalagens Padrão', cidade: 'Goiânia', deliveryStatus: 'completed' },
      { id: 's5', orderNumber: 'P4999', cidade: 'Goiânia', rua: 'Rua 9', cep: '74000-000', deliveryStatus: 'pending', unlinkedAt: '2026-11-24T10:00:00Z' },
    ],
  } },
  { id: 'route-draft', data: { status: 'draft', driverId: 'uid-rafael', plannedDate: tuesday, stops: [{ id: 'x', orderNumber: 'P1', deliveryStatus: 'completed' }] } },
  { id: 'route-other-week', data: { status: 'completed', driverId: 'uid-rafael', plannedDate: '2026-11-30', stops: [{ id: 'y', orderNumber: 'P2', deliveryStatus: 'completed' }] } },
];

// A rota de Rafael com mais uma entrega paga por distância (Aparecida de Goiânia), para medir dois endereços.
const extraGoianiaRoutes: WeeklyRouteDoc[] = routes.map(route => route.id !== 'route-a' ? route : { ...route, data: { ...route.data,
  stops: [...(route.data.stops as Record<string, unknown>[]),
    { id: 's6', orderNumber: 'P4980', cidade: 'Aparecida de Goiânia', bairro: 'Centro', rua: 'Rua 5', cep: '74900-000', deliveryStatus: 'completed' }],
} });

function context(overrides: Partial<WeeklyContext> = {}): WeeklyContext {
  return {
    enabled: true, firstWeek: '2026-11-23',
    drivers: [{ sourceUid: 'uid-rafael', driverId: DRIVER_ID, name: 'Rafael Fernandes de Souza' }],
    marks: [], distances: [
      { addressKey: 'rua go-2|74663520', distanceMeters: 11400, status: 'measured', travelMode: 'TWO_WHEELER', cepDivergent: false, geocodedCep: '74663520', measuredAt: '2026-11-28T10:00:00Z' },
    ],
    advances: [{ id: '30000000-0000-4000-8000-000000000001', driverId: DRIVER_ID, paidOn: '2026-11-25', cents: 1000, note: null, voidedAt: null }],
    closings: [], paidBefore: [], ...overrides,
  };
}
function deps(ctx: WeeklyContext, calls: { name: string; body: Record<string, unknown> }[] = [], routeDocs: WeeklyRouteDoc[] = routes): WeeklyDeps {
  return {
    readRoutes: async () => routeDocs,
    rpc: async <T>(name: string, body: Record<string, unknown>) => {
      calls.push({ name, body });
      return (name === 'rota_earnings_weekly_context' ? ctx : { status: 'ok' }) as T;
    },
    measure: async () => ({ status: 'measured', distanceMeters: 2800, travelMode: 'TWO_WHEELER', geocodedCep: '74215060', cepDivergent: false, failure: null }),
  };
}

test('fonte: dia da rota em São Paulo, só rotas em operação da semana, sem parada desvinculada que não foi tentada', () => {
  assert.equal(routeDayOf(tuesday), '2026-11-24');
  assert.equal(routeDayOf({ seconds: Date.parse('2026-11-24T02:59:00.000Z') / 1000, nanoseconds: 0 }), '2026-11-23');
  assert.equal(routeDayOf('2026-11-25'), '2026-11-25');
  const [driver, ...rest] = weeklySourceFromRoutes(routes, '2026-11-23');
  assert.equal(rest.length, 0);
  assert.equal(driver.sourceUid, 'uid-rafael');
  assert.deepEqual(driver.stops.map(stop => stop.stopKey), ['route-a|id:s1', 'route-a|id:s2', 'route-a|id:s3', 'route-a|id:s4']);
  assert.equal(driver.stops[1].addressKey, 'rua go-2|74663520');
  assert.equal(driver.stops[2].wentToLocation, true);
  assert.equal(driver.stops[3].orderNumber, null);
});

test('falha tirada da rota depois da tentativa continua no fechamento (P4963 da LNS-0427-A, desvinculada para reentrega)', () => {
  const lucas: WeeklyRouteDoc = { id: 'route-0427', data: {
    status: 'completed', driverId: 'uid-lucas', code: 'LNS-0427-A', plannedDate: '2026-11-23', driverInfo: { name: 'Lucas Barreto' },
    stops: [
      { id: 'l1', orderNumber: 'P4957', cidade: 'Senador Canedo', deliveryStatus: 'completed' },
      { id: 'l2', orderNumber: 'P4963', cidade: 'Senador Canedo', deliveryStatus: 'failed', failureReason: 'recusou', wentToLocation: true,
        unlinkedAt: '2026-11-24T18:20:00Z', unlinkedBy: 'uid-admin' },
      { id: 'l3', orderNumber: 'P4966', cidade: 'Senador Canedo', deliveryStatus: 'failed', failureReason: 'ausente', wentToLocation: false,
        unlinkedAt: '2026-11-26T12:36:00Z' },
      { id: 'l4', orderNumber: 'P4970', cidade: 'Senador Canedo', deliveryStatus: 'pending', unlinkedAt: '2026-11-23T12:00:00Z' },
    ],
  } };
  const [driver] = weeklySourceFromRoutes([lucas], '2026-11-23');
  assert.deepEqual(driver.stops.map(stop => [stop.orderNumber, stop.status]), [['P4957', 'completed'], ['P4963', 'failed'], ['P4966', 'failed']]);
  const statement = computeWeeklyStatement({ weekStart: '2026-11-23', stops: applyWeeklyOverrides(driver.stops, [], []), advances: [], paidBefore: [] });
  const [delivered, visited, missed] = statement.days[0].stops;
  assert.equal(delivered.feeCents, 2200);
  assert.equal(visited.classification, 'visited_refused');
  assert.equal(visited.feeCents, 2200);
  assert.equal(missed.classification, 'failure');
  assert.equal(statement.totals.feesCents, 4400);
  // A falha com ida ao local (P4963) paga a taxa, mas conta como falha na meta: 1 realizada, 2 falhas, 2 com taxa.
  assert.equal(statement.totals.paid, 2);
  assert.equal(statement.totals.realized, 1);
  assert.equal(statement.totals.failures, 2);
});

test('cidade e UF seguem stopAddressFields: addressCity/addressState antes de cidade/uf e city/state', () => {
  // Parada editada pelo painel: addressCity guarda a cidade do endereço exibido; cidade e city podem
  // trazer outro município (src/lib/stop-address.ts:10 e src/lib/geocoded-municipality.ts:40-42 no origin/main).
  const edited: WeeklyRouteDoc = { id: 'route-edited', data: {
    status: 'completed', driverId: 'uid-lucas', code: 'LNS-0500-A', plannedDate: '2026-11-24', driverInfo: { name: 'Lucas Ferreira' },
    stops: [
      { id: 'e1', orderNumber: 'P7001', addressCity: 'Trindade', addressState: 'GO', cidade: 'Goiânia', city: 'Goiânia', uf: 'SP',
        rua: 'Rua 1', numero: '10', cep: '75380-000', deliveryStatus: 'completed' },
      { id: 'e2', orderNumber: 'P7002', cidade: '', city: 'Abadia de Goiás', state: 'GO', rua: 'Rua 2', number: '20', cep: '75345-000', deliveryStatus: 'completed' },
      { id: 'e3', orderNumber: 'P7003', addressCity: '', cidade: 'Goianira', city: 'Goianira', rua: 'Rua 3', cep: '75370-000', deliveryStatus: 'completed' },
    ],
  } };
  const [driver] = weeklySourceFromRoutes([edited], '2026-11-23');
  assert.deepEqual(driver.stops.map(stop => stop.city), ['Trindade', 'Abadia de Goiás', null]);
  assert.deepEqual(driver.stops.map(stop => stop.state), ['GO', 'GO', null]);
  assert.deepEqual(driver.stops.map(stop => stop.number), ['10', '20', null]);
  const statement = computeWeeklyStatement({ weekStart: '2026-11-23', stops: applyWeeklyOverrides(driver.stops, [], []), advances: [], paidBefore: [] });
  assert.deepEqual(statement.days[0].stops.map(stop => [stop.orderNumber, stop.feeCents, stop.feeReason]), [
    ['P7001', 2200, 'fixed_city'], ['P7002', 3000, 'fixed_city'], ['P7003', null, 'city_not_in_policy'],
  ]);
  assert.equal(statement.provisional, true);
});

test('marcações e distâncias sobrepõem a fonte', () => {
  const [driver] = weeklySourceFromRoutes(routes, '2026-11-23');
  const stops = applyWeeklyOverrides(driver.stops, [
    { stopKey: 'route-a|id:s3', driverId: DRIVER_ID, cancelled: false, notOrder: false, wentToLocation: false, reason: 'conferido', updatedAt: '2026-11-28T10:00:00Z' },
    { stopKey: 'route-a|id:s1', driverId: DRIVER_ID, cancelled: true, notOrder: false, wentToLocation: null, reason: 'culpa do vendedor', updatedAt: '2026-11-28T10:00:00Z' },
  ], context().distances);
  assert.equal(stops[0].cancelled, true);
  assert.equal(stops[1].distanceMeters, 11400);
  assert.equal(stops[2].wentToLocation, false);
  assert.equal(stops[2].distanceMeters, null);
});

test('leitura da semana calcula ao vivo e marca o extrato provisório quando falta distância', async () => {
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  const view = await readWeeklyWeek(deps(context(), calls), '2026-11-23');
  const source = weeklySourceFromRoutes(routes, '2026-11-23')[0].stops;
  const [first, second, credit, loose] = source.map(stop => stop.creditKey);
  const noVisit = source[2].noVisitCreditKey;
  assert.match(first, /^credit:completed:[a-f0-9]{64}$/);
  assert.notEqual(first, second);
  assert.match(credit, /^credit:failed:[a-f0-9]{64}$/);
  assert.match(noVisit!, /^credit:no_visit:[a-f0-9]{64}$/);
  assert.deepEqual(calls[0], { name: 'rota_earnings_weekly_context', body: {
    p_week_start: '2026-11-23', p_source_uids: ['uid-rafael'],
    p_stop_keys: ['route-a|id:s1', first, 'route-a|id:s2', second, 'route-a|id:s3', credit, noVisit, 'route-a|id:s4', loose],
    p_address_keys: ['rua 10|75250000', 'rua go-2|74663520', 'rua t-30|74215060'],
  } });
  const driver = view.drivers[0];
  assert.equal(driver.frozen, false);
  assert.equal(driver.statement.totals.feesCents, 2200 + 1200);
  assert.equal(driver.statement.totals.pendingFees, 1);
  assert.equal(driver.statement.provisional, true);
  assert.equal(driver.statement.totals.advancesCents, 1000);
  // Senador Canedo tem taxa fixa e P4970 já tem distância: só a parada de Goiânia sem distância espera o Maps.
  assert.equal(view.missingDistances, 1);
  assert.deepEqual(driver.addresses.map(row => [row.addressKey, row.status]), [['rua go-2|74663520', 'measured'], ['rua t-30|74215060', 'missing']]);
});

test('semana fechada devolve o extrato congelado; escopo desligado não lista entregadores', async () => {
  const frozen = { policyVersion: 1, weekStart: '2026-11-23', weekEnd: '2026-11-29', days: [], advances: [], paidOrders: [], provisional: false, issues: [],
    totals: { feesCents: 1, allowanceCents: 0, bonusCents: 0, grossCents: 1, advancesCents: 0, balanceCents: 1, realized: 0, failures: 0, cancelled: 0, open: 0, paidElsewhere: 0, notOrder: 0, pendingFees: 0, unknownVisits: 0, daysWorked: 0, bonusDays: 0, realizedBasisPoints: null, targetMet: false } };
  const closed = await readWeeklyWeek(deps(context({ closings: [{ id: '40000000-0000-4000-8000-000000000001', driverId: DRIVER_ID, status: 'closed', revision: 2, statement: frozen, closedAt: '2026-11-29T12:00:00Z', updatedAt: '2026-11-29T12:00:00Z' }] })), '2026-11-23');
  assert.equal(closed.drivers[0].frozen, true);
  assert.equal(closed.drivers[0].statement.totals.balanceCents, 1);
  assert.equal(closed.drivers[0].closing?.revision, 2);
  const disabled = await readWeeklyWeek(deps(context({ enabled: false })), '2026-11-23');
  assert.deepEqual(disabled.drivers, []);
  await assert.rejects(readWeeklyWeek(deps(context()), '2026-11-24'), /earnings_invalid_weekly_request/);
});

test('medir distâncias grava cada endereço pendente uma vez', async () => {
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  const command = weeklyCommandSchema.parse({ action: 'measure_distances', weekStart: '2026-11-23' });
  await applyWeeklyCommand(deps(context(), calls, extraGoianiaRoutes), 'gestor', command);
  const saved = calls.filter(call => call.name === 'rota_earnings_weekly_save_distance').map(call => call.body.p_address_key);
  assert.deepEqual(saved, ['rua t-30|74215060', 'rua 5|74900000']);
  assert.equal(calls.find(call => call.name === 'rota_earnings_weekly_save_distance')?.body.p_cep, '74215060');
});

test('fechar semana provisória é recusado; salvar prévia envia o extrato calculado; reabrir exige admin ou sócio', async () => {
  const close = weeklyCommandSchema.parse({ action: 'save', weekStart: '2026-11-23', sourceUid: 'uid-rafael', expectedRevision: 0, close: true });
  await assert.rejects(applyWeeklyCommand(deps(context()), 'admin', close), /earnings_invalid_weekly_provisional/);
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  const draft = weeklyCommandSchema.parse({ action: 'save', weekStart: '2026-11-23', sourceUid: 'uid-rafael', expectedRevision: 0, close: false });
  await applyWeeklyCommand(deps(context(), calls), 'gestor', draft);
  const save = calls.find(call => call.name === 'rota_earnings_weekly_save');
  assert.equal(save?.body.p_driver_id, DRIVER_ID);
  assert.equal(save?.body.p_close, false);
  assert.equal((save?.body.p_statement as { totals: { feesCents: number } }).totals.feesCents, 3400);
  const reopen = weeklyCommandSchema.parse({ action: 'reopen', weekStart: '2026-11-23', sourceUid: 'uid-rafael', expectedRevision: 2, reason: 'faltou adiantamento' });
  await assert.rejects(applyWeeklyCommand(deps(context()), 'gestor', reopen), /earnings_access_denied/);
});

test('marcação recusa parada de outro entregador e adiantamento fora da semana', async () => {
  const mark = weeklyCommandSchema.parse({ action: 'set_mark', weekStart: '2026-11-23', sourceUid: 'uid-rafael', stopKey: 'route-z|id:1', cancelled: true, notOrder: false, wentToLocation: null, reason: 'x' });
  await assert.rejects(applyWeeklyCommand(deps(context()), 'admin', mark), /earnings_invalid_weekly_request/);
  const advance = weeklyCommandSchema.parse({ action: 'add_advance', weekStart: '2026-11-23', sourceUid: 'uid-rafael', paidOn: '2026-11-30', cents: 100, note: null, requestId: '50000000-0000-4000-8000-000000000001' });
  await assert.rejects(applyWeeklyCommand(deps(context()), 'admin', advance), /earnings_invalid_weekly_request/);
  const unmapped = weeklyCommandSchema.parse({ action: 'save', weekStart: '2026-11-23', sourceUid: 'uid-rafael', expectedRevision: 0, close: false });
  await assert.rejects(applyWeeklyCommand(deps(context({ drivers: [] })), 'admin', unmapped), /earnings_weekly_driver_unmapped_conflict/);
});

test('extrato do entregador valida a semana e chama a RPC própria', async () => {
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  const rpc = async <T>(name: string, body: Record<string, unknown>) => { calls.push({ name, body }); return { weeks: [], closing: null } as T; };
  assert.deepEqual(await readDriverWeekly(rpc, null), { weeks: [], closing: null, rule: WEEKLY_RULE_IN_FORCE_V1, payout: null, adjustedVisits: [] });
  await readDriverWeekly(rpc, '2026-11-23');
  assert.deepEqual(calls.map(call => call.body), [{ p_week_start: null }, { p_week_start: '2026-11-23' }]);
  await assert.rejects(readDriverWeekly(rpc, '2026-11-25'), /earnings_invalid_weekly_request/);
});

// ---- Um pedido paga uma vez só entre os entregadores da mesma semana ----
const DRIVER_ANA = '10000000-0000-4000-8000-00000000000a';
const DRIVER_BRUNO = '10000000-0000-4000-8000-00000000000b';
type RawStop = Record<string, unknown>;
type Call = { name: string; body: Record<string, unknown> };

function driverRoute(id: string, uid: string, name: string, day: string, stops: RawStop[]): WeeklyRouteDoc {
  return { id, data: { status: 'completed', driverId: uid, code: id.toUpperCase(), plannedDate: day, driverInfo: { name }, stops } };
}
const sharedStop = (extra: RawStop): RawStop => ({ id: 'p100', orderNumber: 'P100', cidade: 'Senador Canedo', bairro: 'Centro', rua: 'Rua 1', cep: '75250-000', ...extra });
const visitedStop = sharedStop({ deliveryStatus: 'failed', failureReason: 'ausente', wentToLocation: true });
const deliveredStop = sharedStop({ deliveryStatus: 'completed' });
const anaRoute = (day: string, stop: RawStop) => driverRoute('route-ana', 'uid-ana', 'Ana Lima', day, [stop]);
const brunoRoute = (day: string, stop: RawStop) => driverRoute('route-bruno', 'uid-bruno', 'Bruno Costa', day, [stop]);

function pairContext(overrides: Partial<WeeklyContext> = {}): WeeklyContext {
  return {
    enabled: true, firstWeek: '2026-11-23',
    drivers: [
      { sourceUid: 'uid-ana', driverId: DRIVER_ANA, name: 'Ana Lima' },
      { sourceUid: 'uid-bruno', driverId: DRIVER_BRUNO, name: 'Bruno Costa' },
    ],
    marks: [], distances: [], advances: [], closings: [], paidBefore: [], ...overrides,
  };
}
function pairDeps(routeDocs: WeeklyRouteDoc[], ctx: WeeklyContext, calls: Call[] = []): WeeklyDeps {
  return { ...deps(ctx, calls), readRoutes: async () => routeDocs };
}
function pickStop(view: Awaited<ReturnType<typeof readWeeklyWeek>>, sourceUid: string, orderNumber = 'P100') {
  const driver = view.drivers.find(item => item.sourceUid === sourceUid)!;
  return { driver, stop: driver.statement.days.flatMap(day => day.stops).find(item => item.orderNumber === orderNumber)! };
}

test('visitada por um entregador na segunda e entregue por outro na quarta: só quem entregou recebe', async () => {
  const view = await readWeeklyWeek(pairDeps([anaRoute('2026-11-23', visitedStop), brunoRoute('2026-11-25', deliveredStop)], pairContext()), '2026-11-23');
  const ana = pickStop(view, 'uid-ana');
  const bruno = pickStop(view, 'uid-bruno');
  assert.equal(bruno.stop.classification, 'delivered');
  assert.equal(bruno.stop.feeCents, 2200);
  assert.deepEqual(bruno.driver.statement.paidOrders, ['P100']);
  assert.equal(ana.stop.classification, 'paid_elsewhere');
  assert.equal(ana.stop.feeCents, 0);
  assert.equal(ana.stop.paidElsewhereOn, '2026-11-25');
  assert.deepEqual(ana.driver.statement.paidOrders, []);
  assert.equal(ana.driver.statement.totals.feesCents, 0);
  assert.equal(ana.driver.statement.totals.allowanceCents, 0);
  assert.equal(ana.driver.statement.totals.realized, 0);
  assert.equal(ana.driver.statement.totals.paidElsewhere, 1);
  assert.equal(bruno.driver.statement.totals.feesCents, 2200);
});

test('entregue por um entregador na segunda e só visitado por outro na quarta: independe da ordem da fonte', async () => {
  const delivered = brunoRoute('2026-11-23', deliveredStop);
  const visited = anaRoute('2026-11-25', visitedStop);
  for (const docs of [[delivered, visited], [visited, delivered]]) {
    const view = await readWeeklyWeek(pairDeps(docs, pairContext()), '2026-11-23');
    const ana = pickStop(view, 'uid-ana');
    const bruno = pickStop(view, 'uid-bruno');
    assert.equal(bruno.stop.feeCents, 2200);
    assert.deepEqual(bruno.driver.statement.paidOrders, ['P100']);
    assert.equal(ana.stop.classification, 'paid_elsewhere');
    assert.equal(ana.stop.feeCents, 0);
    assert.equal(ana.stop.paidElsewhereOn, '2026-11-23');
    assert.equal(ana.driver.statement.totals.feesCents, 0);
    assert.equal(ana.driver.statement.totals.allowanceCents, 0);
    assert.deepEqual(ana.driver.statement.paidOrders, []);
  }
});

test('os dois entregaram o mesmo pedido: vence a rota mais antiga, depois a menor posição, depois o uid', async () => {
  const earlier = await readWeeklyWeek(pairDeps([anaRoute('2026-11-25', deliveredStop), brunoRoute('2026-11-24', deliveredStop)], pairContext()), '2026-11-23');
  assert.equal(pickStop(earlier, 'uid-bruno').stop.feeCents, 2200);
  assert.equal(pickStop(earlier, 'uid-ana').stop.classification, 'paid_elsewhere');
  const sequence = await readWeeklyWeek(pairDeps([
    anaRoute('2026-11-24', deliveredStop),
    driverRoute('route-bruno', 'uid-bruno', 'Bruno Costa', '2026-11-24', [{ id: 'x', orderNumber: 'P200', cidade: 'Trindade', deliveryStatus: 'completed' }, deliveredStop]),
  ], pairContext()), '2026-11-23');
  assert.equal(pickStop(sequence, 'uid-ana').stop.feeCents, 2200);
  assert.equal(pickStop(sequence, 'uid-bruno').stop.classification, 'paid_elsewhere');
  const tie = await readWeeklyWeek(pairDeps([brunoRoute('2026-11-24', deliveredStop), anaRoute('2026-11-24', deliveredStop)], pairContext()), '2026-11-23');
  assert.equal(pickStop(tie, 'uid-ana').stop.feeCents, 2200);
  assert.equal(pickStop(tie, 'uid-bruno').stop.classification, 'paid_elsewhere');
});

test('pedido pago no extrato fechado de um entregador não é pago de novo; o extrato congelado fica intacto', async () => {
  const frozen = computeWeeklyStatement({
    weekStart: '2026-11-23', advances: [], paidBefore: [],
    stops: applyWeeklyOverrides(weeklySourceFromRoutes([anaRoute('2026-11-23', deliveredStop)], '2026-11-23')[0].stops, [], []),
  });
  assert.deepEqual(frozen.paidOrders, ['P100']);
  const closings: WeeklyContext['closings'] = [{ id: '40000000-0000-4000-8000-0000000000aa', driverId: DRIVER_ANA, status: 'closed', revision: 3, statement: frozen, closedAt: '2026-11-29T12:00:00Z', updatedAt: '2026-11-29T12:00:00Z' }];
  const view = await readWeeklyWeek(pairDeps([anaRoute('2026-11-23', deliveredStop), brunoRoute('2026-11-25', deliveredStop)], pairContext({ closings })), '2026-11-23');
  const ana = view.drivers.find(item => item.sourceUid === 'uid-ana')!;
  assert.equal(ana.frozen, true);
  assert.deepEqual(ana.statement, frozen);
  const bruno = pickStop(view, 'uid-bruno');
  assert.equal(bruno.stop.classification, 'paid_elsewhere');
  assert.equal(bruno.stop.feeCents, 0);
  assert.equal(bruno.stop.paidElsewhereOn, '2026-11-23');
  assert.deepEqual(bruno.driver.statement.paidOrders, []);
  assert.equal(bruno.driver.statement.totals.feesCents, 0);
});

test('semana reaberta depois de fechar continua dona dos pedidos: outro entregador não os recebe enquanto isso', async () => {
  const routes = [anaRoute('2026-11-23', visitedStop), brunoRoute('2026-11-25', deliveredStop)];
  const paid = computeWeeklyStatement({
    weekStart: '2026-11-23', advances: [], paidBefore: [],
    stops: applyWeeklyOverrides(weeklySourceFromRoutes([routes[0]], '2026-11-23')[0].stops, [], []),
  });
  assert.deepEqual(paid.paidOrders, ['P100']);
  const reopened = (closedBefore: boolean): WeeklyContext['closings'] => [{
    id: '40000000-0000-4000-8000-0000000000ab', driverId: DRIVER_ANA, status: 'draft', revision: 3, statement: paid,
    closedAt: null, updatedAt: '2026-11-30T12:00:00Z', closedBefore,
  }];

  // Prévia que nunca fechou não segura o pedido: quem entregou (Bruno) vence quem só foi ao local (Ana).
  const draft = await readWeeklyWeek(pairDeps(routes, pairContext({ closings: reopened(false) })), '2026-11-23');
  assert.equal(pickStop(draft, 'uid-bruno').stop.payable, true);
  assert.equal(pickStop(draft, 'uid-ana').stop.classification, 'paid_elsewhere');

  const view = await readWeeklyWeek(pairDeps(routes, pairContext({ closings: reopened(true) })), '2026-11-23');
  const ana = pickStop(view, 'uid-ana');
  assert.equal(ana.driver.frozen, false);
  assert.equal(ana.stop.payable, true);
  assert.deepEqual(ana.driver.statement.paidOrders, ['P100']);
  const bruno = pickStop(view, 'uid-bruno');
  assert.equal(bruno.stop.classification, 'paid_elsewhere');
  assert.equal(bruno.stop.paidElsewhereOn, '2026-11-23');
  assert.equal(bruno.driver.statement.totals.feesCents, 0);

  const calls: Call[] = [];
  const close = (sourceUid: string) => weeklyCommandSchema.parse({ action: 'save', weekStart: '2026-11-23', sourceUid, expectedRevision: 0, close: true });
  const brunoContext = pairContext({ closings: reopened(true) });
  await applyWeeklyCommand(pairDeps(routes, { ...brunoContext, reviews: await confirmedReviews(routes, brunoContext, 'uid-bruno') }, calls), 'admin', close('uid-bruno'));
  assert.deepEqual((calls.find(call => call.name === 'rota_earnings_weekly_save')?.body.p_statement as { paidOrders: string[] }).paidOrders, []);

  // Dois donos (não deveria acontecer): o fechamento fechado de Bruno vence a semana reaberta de Ana, em qualquer ordem.
  const brunoPaid = computeWeeklyStatement({
    weekStart: '2026-11-23', advances: [], paidBefore: [],
    stops: applyWeeklyOverrides(weeklySourceFromRoutes([routes[1]], '2026-11-23')[0].stops, [], []),
  });
  const brunoClosed: WeeklyContext['closings'][number] = {
    id: '40000000-0000-4000-8000-0000000000ac', driverId: DRIVER_BRUNO, status: 'closed', revision: 2, statement: brunoPaid,
    closedAt: '2026-11-29T12:00:00Z', updatedAt: '2026-11-29T12:00:00Z',
  };
  for (const closings of [[...reopened(true), brunoClosed], [brunoClosed, ...reopened(true)]]) {
    const both = await readWeeklyWeek(pairDeps(routes, pairContext({ closings })), '2026-11-23');
    assert.equal(pickStop(both, 'uid-ana').stop.classification, 'paid_elsewhere');
    assert.equal(pickStop(both, 'uid-bruno').driver.frozen, true);
  }
});

test('entregador que não perdeu nenhum pedido mantém o cálculo de antes; salvar usa o mesmo vencedor', async () => {
  const solo = await readWeeklyWeek(pairDeps([anaRoute('2026-11-23', deliveredStop), brunoRoute('2026-11-25', sharedStop({ id: 'p300', orderNumber: 'P300', deliveryStatus: 'completed' }))], pairContext()), '2026-11-23');
  assert.equal(pickStop(solo, 'uid-ana').stop.feeCents, 2200);
  assert.equal(pickStop(solo, 'uid-bruno', 'P300').stop.feeCents, 2200);
  const docs = [anaRoute('2026-11-23', visitedStop), brunoRoute('2026-11-25', deliveredStop)];
  const calls: Call[] = [];
  const save = (sourceUid: string) => weeklyCommandSchema.parse({ action: 'save', weekStart: '2026-11-23', sourceUid, expectedRevision: 0, close: false });
  await applyWeeklyCommand(pairDeps(docs, pairContext(), calls), 'gestor', save('uid-ana'));
  await applyWeeklyCommand(pairDeps(docs, pairContext(), calls), 'gestor', save('uid-bruno'));
  const saved = calls.filter(call => call.name === 'rota_earnings_weekly_save');
  const statementOf = (driverId: string) => saved.find(call => call.body.p_driver_id === driverId)!.body.p_statement as { paidOrders: string[]; totals: { feesCents: number } };
  assert.deepEqual(statementOf(DRIVER_ANA).paidOrders, []);
  assert.equal(statementOf(DRIVER_ANA).totals.feesCents, 0);
  assert.deepEqual(statementOf(DRIVER_BRUNO).paidOrders, ['P100']);
  assert.equal(statementOf(DRIVER_BRUNO).totals.feesCents, 2200);
});

// ---- Erro temporário do Maps não vira falha permanente ----
const savedDistances = (calls: Call[]) => calls.filter(call => call.name === 'rota_earnings_weekly_save_distance');
const measureCommand = () => weeklyCommandSchema.parse({ action: 'measure_distances', weekStart: '2026-11-23' });
const measuredOk = { status: 'measured', distanceMeters: 2800, travelMode: 'TWO_WHEELER', geocodedCep: '74215060', cepDivergent: false, failure: null } as const;
const mapsDown = { status: 'failed', distanceMeters: null, travelMode: 'TWO_WHEELER', geocodedCep: null, cepDivergent: false, failure: 'maps_unavailable' } as const;
const notFound = { status: 'failed', distanceMeters: null, travelMode: 'TWO_WHEELER', geocodedCep: null, cepDivergent: false, failure: 'geocode_not_found' } as const;

test('medir com o Maps fora do ar no primeiro endereço não grava nada e avisa que a medição está pausada', async () => {
  const calls: Call[] = [];
  let attempts = 0;
  const down = { ...deps(context(), calls), measure: async () => { attempts++; return mapsDown; } };
  await assert.rejects(applyWeeklyCommand(down, 'gestor', measureCommand()), (error: unknown) =>
    (error as { code?: string; status?: number }).code === 'earnings_weekly_maps_paused' && (error as { status?: number }).status === 503);
  assert.equal(savedDistances(calls).length, 0);
  assert.equal(attempts, 1);
});

test('medir com o Maps caindo no meio grava os já medidos, para o laço e devolve a semana com o resto pendente', async () => {
  const calls: Call[] = [];
  let attempts = 0;
  const flaky = { ...deps(context(), calls, extraGoianiaRoutes), measure: async () => (++attempts === 1 ? measuredOk : mapsDown) };
  const view = await applyWeeklyCommand(flaky, 'gestor', measureCommand());
  const saved = savedDistances(calls);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].body.p_address_key, 'rua t-30|74215060');
  assert.equal(saved[0].body.p_status, 'measured');
  assert.equal(attempts, 2);
  assert.equal(view.weekStart, '2026-11-23');
  assert.equal(calls.at(-1)?.name, 'rota_earnings_weekly_context');
});

test('endereço que o Maps não encontra é gravado como falha permanente', async () => {
  const calls: Call[] = [];
  const unknown = { ...deps(context(), calls, extraGoianiaRoutes), measure: async () => notFound };
  await applyWeeklyCommand(unknown, 'gestor', measureCommand());
  const saved = savedDistances(calls);
  assert.deepEqual(saved.map(call => call.body.p_address_key), ['rua t-30|74215060', 'rua 5|74900000']);
  assert.ok(saved.every(call => call.body.p_status === 'failed' && call.body.p_failure === 'geocode_not_found'));
});

// ---- Taxa manual por parada ----
const markCommand = (extra: Record<string, unknown> = {}) => weeklyCommandSchema.parse({
  action: 'set_mark', weekStart: '2026-11-23', sourceUid: 'uid-rafael', stopKey: 'route-a|id:s2',
  cancelled: false, notOrder: false, wentToLocation: null, reason: 'Maps nao acha a rua', ...extra,
});

test('marcação envia a taxa manual à RPC; o contrato aceita comando sem ela (nula) e recusa valor fora de 0 a 100000 ou quebrado', async () => {
  const calls: Call[] = [];
  await applyWeeklyCommand(deps(context(), calls), 'gestor', markCommand({ manualFeeCents: 1700 }));
  const sent = calls.find(call => call.name === 'rota_earnings_weekly_set_mark');
  assert.deepEqual(sent?.body, {
    p_driver_id: DRIVER_ID, p_week_start: '2026-11-23', p_stop_key: 'route-a|id:s2', p_cancelled: false, p_not_order: false,
    p_went_to_location: null, p_manual_fee_cents: 1700, p_reason: 'Maps nao acha a rua',
  });
  const cleared: Call[] = [];
  await applyWeeklyCommand(deps(context(), cleared), 'gestor', markCommand({ manualFeeCents: null }));
  assert.equal(cleared.find(call => call.name === 'rota_earnings_weekly_set_mark')?.body.p_manual_fee_cents, null);

  const legacy = markCommand();
  assert.equal(legacy.action === 'set_mark' && legacy.manualFeeCents, null);
  const old: Call[] = [];
  await applyWeeklyCommand(deps(context(), old), 'gestor', legacy);
  const oldBody = old.find(call => call.name === 'rota_earnings_weekly_set_mark')?.body;
  assert.ok(oldBody && 'p_manual_fee_cents' in oldBody);
  assert.equal(oldBody.p_manual_fee_cents, null);

  for (const manualFeeCents of [0, 100000]) assert.equal(weeklyCommandSchema.safeParse({ ...markCommand(), manualFeeCents }).success, true, String(manualFeeCents));
  for (const manualFeeCents of [-1, 100001, 1.5, '17,00']) assert.equal(weeklyCommandSchema.safeParse({ ...markCommand(), manualFeeCents }).success, false, String(manualFeeCents));
});

const manualRoute = (stop: RawStop) => driverRoute('route-man', 'uid-ana', 'Ana Lima', '2026-11-24', [stop]);
const manualMark = (stopKey: string, extra: Partial<WeeklyContext['marks'][number]> = {}): WeeklyContext['marks'][number] => ({
  stopKey, driverId: DRIVER_ANA, cancelled: false, notOrder: false, wentToLocation: null, manualFeeCents: 1700,
  reason: 'Maps nao acha a rua', updatedAt: '2026-11-28T10:00:00Z', ...extra,
});
const goianiaStop: RawStop = { id: 'g1', orderNumber: 'P900', cidade: 'Goiânia', bairro: 'Setor Bueno', rua: 'Rua T-30', cep: '74215-060', deliveryStatus: 'completed' };
const keylessStop: RawStop = { id: 'g2', orderNumber: 'P901', cidade: 'Goiânia', bairro: 'Setor Bueno', deliveryStatus: 'completed' };

test('taxa manual na marcação paga a parada de Goiânia sem distância medida e tira o extrato de provisório', async () => {
  const before = await readWeeklyWeek(pairDeps([manualRoute(goianiaStop)], pairContext()), '2026-11-23');
  assert.equal(pickStop(before, 'uid-ana', 'P900').stop.feeCents, null);
  assert.equal(pickStop(before, 'uid-ana', 'P900').driver.statement.provisional, true);

  const marks = [manualMark('route-man|id:g1')];
  const view = await readWeeklyWeek(pairDeps([manualRoute(goianiaStop)], pairContext({ marks })), '2026-11-23');
  const { driver, stop } = pickStop(view, 'uid-ana', 'P900');
  assert.equal(stop.feeCents, 1700);
  assert.equal(stop.feeReason, 'manual');
  assert.equal(driver.statement.totals.feesCents, 1700);
  assert.equal(driver.statement.totals.pendingFees, 0);
  assert.equal(driver.statement.provisional, false);
  assert.equal(driver.marks[0].manualFeeCents, 1700);
  // Com taxa manual a parada não depende de distância: o Maps não é chamado para ela.
  assert.equal(before.missingDistances, 1);
  assert.equal(view.missingDistances, 0);
  assert.deepEqual(driver.addresses, []);
});

test('endereço sem CEP com taxa manual fecha a semana; sem ela o fechamento é recusado como provisório', async () => {
  const close = weeklyCommandSchema.parse({ action: 'save', weekStart: '2026-11-23', sourceUid: 'uid-ana', expectedRevision: 0, close: true });
  await assert.rejects(applyWeeklyCommand(pairDeps([manualRoute(keylessStop)], pairContext()), 'admin', close), /earnings_invalid_weekly_provisional/);

  const calls: Call[] = [];
  const marks = [manualMark('route-man|id:g2')];
  const markedContext = pairContext({ marks });
  await applyWeeklyCommand(pairDeps([manualRoute(keylessStop)], { ...markedContext, reviews: await confirmedReviews([manualRoute(keylessStop)], markedContext, 'uid-ana') }, calls), 'admin', close);
  const saved = calls.find(call => call.name === 'rota_earnings_weekly_save');
  assert.equal(saved?.body.p_close, true);
  assert.equal(saved?.body.p_driver_id, DRIVER_ANA);
  const statement = saved?.body.p_statement as { provisional: boolean; totals: { feesCents: number; pendingFees: number } };
  assert.equal(statement.provisional, false);
  assert.equal(statement.totals.feesCents, 1700);
  assert.equal(statement.totals.pendingFees, 0);
});

// Ajustes de frete. Usa as mesmas leituras por chave e substituição da marcação que a RPC.
function feeRig(docs: WeeklyRouteDoc[], ctx = pairContext(), readFeeSources?: WeeklyDeps['readFeeSources']) {
  const calls: Call[] = [];
  const rig = pairDeps(docs, ctx, calls);
  rig.readFeeSources = readFeeSources;
  rig.rpc = async <T>(name: string, body: Record<string, unknown>) => {
    calls.push({ name, body });
    if (name === 'rota_earnings_weekly_context') {
      return { ...ctx, marks: ctx.marks.filter(row => (body.p_stop_keys as string[]).includes(row.stopKey)) } as T;
    }
    assert.equal(name, 'rota_earnings_weekly_set_mark');
    assert.equal(body.p_driver_id, DRIVER_ANA);
    const key = String(body.p_stop_key);
    ctx.marks = ctx.marks.filter(mark => mark.stopKey !== key);
    if (body.p_manual_fee_cents !== null || body.p_went_to_location !== null) {
      ctx.marks.push(manualMark(key, {
        manualFeeCents: body.p_manual_fee_cents as number | null, wentToLocation: body.p_went_to_location as boolean | null,
        reason: String(body.p_reason), updatedAt: new Date(calls.length * 1000).toISOString(),
      }));
    }
    return { status: 'ok' } as T;
  };
  return { ctx, calls, read: () => readWeeklyWeek(rig, '2026-11-23'),
    send: (changes: Record<string, unknown> = {}) => applyWeeklyCommand(rig, 'gestor', weeklyCommandSchema.parse({
      action: 'set_fee', weekStart: '2026-11-23', sourceUid: 'uid-ana', stopKey: 'route-ana|id:p100',
      cents: 1200, reason: 'Viagem conferida', mode: 'attempt', expectedOrder: 'P100', expectedFee: 0, expectedUpdatedAt: null,
      ...changes,
    })),
  };
}

test('reentrega com frete na semana anterior permite incluir, revisar e retirar só o adicional', async () => {
  const old = { orderKey: 'P100', stopKey: 'old|id:p100', routeDate: '2026-11-21', driverName: 'Bruno Costa',
    routeCode: 'ANTERIOR', feeCents: 1500, extra: false };
  const docs = [anaRoute('2026-11-23', deliveredStop)];
  const rig = feeRig(docs, pairContext({ paidBefore: ['P100'], reviews: [{
    driverId: DRIVER_ANA, stopKey: 'route-ana|id:p100', status: 'confirmed', classification: 'paid_elsewhere', feeCents: 0,
    note: null, actorName: null, updatedAt: '2026-11-23T08:00:00Z',
  }] }), async (week, orders) => {
    assert.equal(week, '2026-11-23');
    assert.deepEqual(orders, ['P100']);
    return [old];
  });
  const { driver, stop } = pickStop(await rig.read(), 'uid-ana');
  assert.equal(weeklyFeeMode(stop), 'redelivery');
  assert.equal(stop.feeCents, 0);
  const related = driver.relatedFees![stop.stopKey];
  assert.deepEqual(related.items, [{ routeDate: old.routeDate, driverName: old.driverName, routeCode: old.routeCode, feeCents: 1500, extra: false }]);
  const command = { mode: 'redelivery', expectedRelated: related.version, cents: 1500 };
  for (const changes of [{ reason: '   ' }, { cents: 0 }, { expectedRelated: undefined }]) {
    assert.throws(() => rig.send({ ...command, ...changes }));
  }
  old.feeCents = 1200;
  await assert.rejects(rig.send(command), /earnings_weekly_fee_conflict/);
  old.feeCents = 1500;
  await assert.rejects(rig.send({ mode: 'replace' }), /earnings_weekly_fee_conflict/);
  const adjusted = pickStop(await rig.send(command), 'uid-ana');
  const { totals, paidOrders } = adjusted.driver.statement;
  assert.equal(adjusted.stop.status, 'completed');
  assert.equal(adjusted.stop.classification, 'manual_redelivery');
  assert.equal(weeklyFeeMode(adjusted.stop), 'redelivery');
  assert.equal(totals.feesCents, 1500);
  assert.equal(totals.balanceCents, 1500);
  assert.equal(totals.realized + totals.failures + totals.allowanceCents + totals.bonusCents, 0);
  assert.deepEqual(paidOrders, []);
  assert.equal(adjusted.driver.reviews[stop.stopKey].status, 'pending');
  assert.equal(adjusted.driver.credits![stop.stopKey].reason, 'Viagem conferida');
  assert.doesNotMatch(JSON.stringify(adjusted.driver.statement), /Bruno Costa|ANTERIOR|Viagem conferida/);
  await assert.rejects(rig.send(command), /earnings_weekly_fee_conflict/);
  const edited = (await rig.send({ ...command, expectedFee: 1500,
    expectedUpdatedAt: adjusted.driver.credits![stop.stopKey].updatedAt, cents: 1200 })).drivers[0];
  assert.equal(edited.statement.totals.balanceCents, 1200);
  assert.equal(rig.ctx.marks.length, 1);
  const restored = await rig.send({ ...command, expectedFee: 1200,
    expectedUpdatedAt: edited.credits![stop.stopKey].updatedAt, cents: null });
  assert.deepEqual(restored.drivers[0].statement, driver.statement);
});

test('sem histórico a semana permanece visível, mas a reentrega exige a origem e a permissão continua obrigatória', async () => {
  const docs = [anaRoute('2026-11-23', deliveredStop)];
  const rig = feeRig(docs, pairContext({ paidBefore: ['P100'] }), async () => {
    throw new EarningsError(503, 'earnings_unavailable');
  });
  const view = await rig.read();
  assert.equal(view.feeHistoryUnavailable, true);
  assert.equal(pickStop(view, 'uid-ana').stop.feeCents, 0);
  await assert.rejects(rig.send({ mode: 'redelivery', expectedRelated: '0'.repeat(64) }), /earnings_unavailable/);
  assert.equal(rig.ctx.marks.length, 0);
  const denied = feeRig(docs, pairContext(), async () => { throw new EarningsError(403, 'earnings_access_denied'); });
  await assert.rejects(denied.read(), /earnings_access_denied/);
});

test('entregas de dois entregadores mantêm a principal com o primeiro e o adicional separado', async () => {
  const rig = feeRig([anaRoute('2026-11-24', deliveredStop), brunoRoute('2026-11-23', deliveredStop)]);
  const { driver, stop } = pickStop(await rig.read(), 'uid-ana');
  const related = driver.relatedFees![stop.stopKey];
  assert.equal(related.items[0].driverName, 'Bruno Costa');
  assert.equal(related.items[0].feeCents, 2200);
  const view = await rig.send({ mode: 'redelivery', expectedRelated: related.version });
  assert.deepEqual(pickStop(view, 'uid-ana').driver.statement.paidOrders, []);
  const bruno = pickStop(view, 'uid-bruno');
  assert.deepEqual(bruno.driver.statement.paidOrders, ['P100']);
  assert.equal(bruno.stop.feeCents, 2200);
  assert.equal(bruno.driver.relatedFees![bruno.stop.stopKey].items[0].extra, true);
});

test('cancelamento financeiro bloqueia a edição e conserva o frete da outra tentativa', async () => {
  const cancelled = manualMark('route-ana|id:p100', { cancelled: true, manualFeeCents: null });
  const docs = [anaRoute('2026-11-23', visitedStop), driverRoute('other', 'uid-ana', 'Ana', '2026-11-24', [visitedStop])];
  const rig = feeRig(docs, pairContext({ marks: [cancelled] }));
  const { driver, stop } = pickStop(await rig.read(), 'uid-ana');
  assert.equal(weeklyFeeMode(stop), null);
  assert.equal(stop.classification, 'cancelled');
  assert.equal(stop.feeCents, 0);
  assert.equal(driver.relatedFees![stop.stopKey].items[0].routeDate, '2026-11-24');
  assert.equal(driver.statement.totals.feesCents, 2200);
  await assert.rejects(rig.send(), /earnings_weekly_fee_conflict/);
  await assert.rejects(rig.send({ mode: 'redelivery', expectedRelated: driver.relatedFees![stop.stopKey].version }), /earnings_weekly_fee_conflict/);
});

test('frete de uma tentativa com reentrega soma uma vez e a remoção restaura o extrato inicial', async () => {
  const attempt = anaRoute('2026-11-23', { ...visitedStop, unlinkedAt: '2026-11-23T19:00:00Z' });
  const delivered = driverRoute('next', 'uid-ana', 'Ana', '2026-11-24', [deliveredStop]);
  const rig = feeRig([attempt, delivered]);
  const before = (await rig.read()).drivers[0].statement;
  const driver = (await rig.send()).drivers[0];
  const adjusted = driver.statement;
  assert.equal(adjusted.days[0].stops[0].classification, 'manual_attempt');
  assert.equal(adjusted.days[0].stops[0].status, 'failed');
  assert.equal(adjusted.days[0].stops[0].paidElsewhereOn, '2026-11-24');
  assert.deepEqual(adjusted.days[1], before.days[1]);
  assert.equal(adjusted.totals.feesCents, before.totals.feesCents + 1200);
  assert.equal(adjusted.totals.balanceCents, before.totals.balanceCents + 1200);
  assert.equal(adjusted.totals.failures, 1);
  assert.equal(adjusted.totals.realized, 1);
  assert.deepEqual(adjusted.paidOrders, ['P100']);
  assert.ok(!JSON.stringify(adjusted).includes('Viagem conferida'));
  const mark = driver.credits!['route-ana|id:p100'];
  assert.equal(mark.reason, 'Viagem conferida');
  await assert.rejects(rig.send(), /earnings_weekly_fee_conflict/);
  const revised = (await rig.send({ expectedFee: 1200, expectedUpdatedAt: mark.updatedAt, cents: 750 })).drivers[0];
  assert.equal(revised.statement.totals.feesCents, before.totals.feesCents + 750);
  assert.equal(rig.ctx.marks.length, 1);
  const cleared = await rig.send({ expectedFee: 750, expectedUpdatedAt: revised.credits!['route-ana|id:p100'].updatedAt, cents: null });
  assert.deepEqual(cleared.drivers[0].statement, before);
});

test('tentativa extra de um entregador mantém a taxa principal do outro e não disputa o pedido no banco', async () => {
  const docs = [anaRoute('2026-11-23', visitedStop), brunoRoute('2026-11-24', deliveredStop)];
  const rig = feeRig(docs);
  const view = await rig.send();
  const ana = pickStop(view, 'uid-ana');
  assert.equal(ana.stop.feeCents, 1200);
  assert.equal(ana.stop.paidElsewhereOn, '2026-11-24');
  assert.deepEqual(ana.driver.statement.paidOrders, []);
  assert.equal(ana.driver.statement.totals.allowanceCents, 0);
  assert.equal(ana.driver.statement.totals.failures, 1);
  assert.deepEqual(pickStop(view, 'uid-bruno').driver.statement.paidOrders, ['P100']);
  assert.equal(pickStop(view, 'uid-bruno').stop.feeCents, 2200);
});

test('sem baixa remunera só o frete e não duplica se chegar a confirmação ou houver troca de entregador', async () => {
  const docs = [anaRoute('2026-11-23', sharedStop({}))];
  const rig = feeRig(docs);
  const driver = (await rig.send({ mode: 'unconfirmed', cents: 750 })).drivers[0];
  const { totals, days, paidOrders } = driver.statement;
  assert.equal(days[0].stops[0].classification, 'manual_open');
  assert.equal(days[0].stops[0].status, 'open');
  assert.equal(totals.open, 1);
  assert.equal(totals.realized + totals.failures + totals.allowanceCents + totals.bonusCents, 0);
  assert.equal(totals.balanceCents, 750);
  assert.deepEqual(paidOrders, ['P100']);
  docs[0] = anaRoute('2026-11-23', deliveredStop);
  const late = (await rig.read()).drivers[0];
  assert.equal(late.statement.totals.feesCents, 2200);
  assert.equal(late.statement.totals.paid, 1);
  assert.equal(late.statement.totals.realized, 1);
  assert.deepEqual(late.credits, {});
  docs[0] = driverRoute('route-ana', 'uid-bruno', 'Bruno', '2026-11-23', [sharedStop({})]);
  assert.equal((await rig.read()).drivers[0].statement.totals.feesCents, 0);
});

test('sem baixa não toma o frete de outra parada, entregador ou semana', async () => {
  const open = anaRoute('2026-11-23', sharedStop({}));
  for (const rig of [
    feeRig([open, brunoRoute('2026-11-24', deliveredStop)]),
    feeRig([open, driverRoute('b', 'uid-ana', 'Ana', '2026-11-24', [visitedStop])]),
    feeRig([open], pairContext({ paidBefore: ['P100'] })),
  ]) {
    await assert.rejects(rig.send({ mode: 'unconfirmed' }), /earnings_weekly_paid_order_conflict/);
    assert.equal(rig.ctx.marks.length, 0);
  }
});

test('substituir valor preserva a visita, exige reconferência e não vira um adicional se surgir reentrega', async () => {
  const docs = [anaRoute('2026-11-23', { ...visitedStop, wentToLocation: false })];
  const saved = manualMark('route-ana|id:p100', { manualFeeCents: null, wentToLocation: true });
  const rig = feeRig(docs, pairContext({ marks: [saved], reviews: [{
    stopKey: saved.stopKey, driverId: DRIVER_ANA, status: 'confirmed', classification: 'visited_absent', feeCents: 2200,
    actorName: 'Operador', note: null, updatedAt: saved.updatedAt,
  }] }));
  const driver = (await rig.send({ mode: 'replace', expectedFee: 2200, expectedUpdatedAt: saved.updatedAt, cents: 1500 })).drivers[0];
  assert.equal(driver.statement.totals.feesCents, 1500);
  assert.equal(driver.marks[0].wentToLocation, true);
  assert.equal(driver.reviews[saved.stopKey].status, 'pending');
  docs.push(brunoRoute('2026-11-24', deliveredStop));
  const later = await rig.read();
  assert.equal(pickStop(later, 'uid-ana').stop.feeCents, 0);
  assert.equal(pickStop(later, 'uid-bruno').stop.feeCents, 2200);
});

test('frete recusa marcação incompatível, dados desatualizados, semana fechada e valores inválidos', async () => {
  const docs = [anaRoute('2026-11-23', deliveredStop)];
  const rig = feeRig(docs);
  for (const command of [{ mode: 'attempt' }, { mode: 'unconfirmed' }, { expectedOrder: 'P12' }, { expectedFee: 1500 }, { expectedUpdatedAt: 'anterior' }]) {
    await assert.rejects(rig.send({ mode: 'replace', expectedFee: 2200, ...command }), /earnings_weekly_fee_conflict/);
  }
  for (const change of [{ reason: '   ' }, { cents: -1 }, { cents: 0 }, { cents: 1.5 }, { cents: 100001 }]) {
    assert.throws(() => rig.send(change));
  }
  const statement = (await rig.read()).drivers[0].statement;
  rig.ctx.closings.push({ id: 'closed', status: 'closed', revision: 1, driverId: DRIVER_ANA, statement, updatedAt: '', closedAt: '' });
  await assert.rejects(rig.send({ mode: 'replace', expectedFee: 2200 }), /earnings_weekly_closed_conflict/);
  assert.equal(rig.calls.filter(call => call.name === 'rota_earnings_weekly_set_mark').length, 0);
});

// ---- Frete avulso: falha sem ida ao local e parada sem número de pedido ----
const missedRaw = sharedStop({ deliveryStatus: 'failed', failureReason: 'recusou', wentToLocation: false });
const looseRaw: RawStop = { id: 'av1', customerName: 'Loja Exemplo', cidade: 'Goiânia', deliveryStatus: 'completed' };
const looseCommand = { mode: 'no_order', stopKey: 'route-ana|id:av1', expectedOrder: null, reason: 'Coleta na loja' };
const firstStop = (view: Awaited<ReturnType<typeof readWeeklyWeek>>) => ({ driver: view.drivers[0], stop: view.drivers[0].statement.days[0].stops[0] });

test('falha sem ida ao local: inclui, corrige e retira o frete sem mexer na resposta do entregador', async () => {
  const rig = feeRig([anaRoute('2026-11-23', missedRaw)]);
  const before = firstStop(await rig.read()).driver.statement;
  const added = firstStop(await rig.send({ mode: 'no_visit' }));
  assert.equal(added.stop.classification, 'manual_failure');
  assert.equal(added.stop.wentToLocation, false);
  assert.equal(added.driver.statement.totals.balanceCents, 1200);
  assert.equal(added.driver.statement.totals.failures, 1);
  assert.deepEqual(added.driver.statement.paidOrders, []);
  const body = rig.calls.find(call => call.name === 'rota_earnings_weekly_set_mark')!.body;
  assert.equal(body.p_went_to_location, null);
  assert.match(String(body.p_stop_key), /^credit:/);
  const credit = added.driver.credits!['route-ana|id:p100'];
  assert.equal(credit.reason, 'Viagem conferida');
  await assert.rejects(rig.send({ mode: 'no_visit' }), /earnings_weekly_fee_conflict/);
  const edited = firstStop(await rig.send({ mode: 'no_visit', cents: 800, expectedFee: 1200, expectedUpdatedAt: credit.updatedAt }));
  assert.equal(edited.stop.feeCents, 800);
  assert.equal(rig.ctx.marks.length, 1);
  const cleared = await rig.send({ mode: 'no_visit', cents: null, expectedFee: 800,
    expectedUpdatedAt: edited.driver.credits!['route-ana|id:p100'].updatedAt });
  assert.deepEqual(firstStop(cleared).driver.statement, before);
});

test('autorização com ida e sem ida ao local são separadas: corrigir a visita não paga a outra', async () => {
  const visit = (wentToLocation: boolean) => manualMark('route-ana|id:p100', { manualFeeCents: null, wentToLocation });
  // Frete avulso sem ida; depois o financeiro confirma a ida: vale a tabela, não o avulso.
  const missed = feeRig([anaRoute('2026-11-23', missedRaw)]);
  await missed.send({ mode: 'no_visit' });
  missed.ctx.marks.push(visit(true));
  const confirmed = firstStop(await missed.read());
  assert.equal(confirmed.stop.classification, 'visited_refused');
  assert.equal(confirmed.stop.feeCents, 2200);
  assert.deepEqual(confirmed.driver.credits, {});
  // Frete da tentativa com ida; depois o financeiro corrige para "não foi": volta a zero.
  const visited = feeRig([anaRoute('2026-11-23', visitedStop), brunoRoute('2026-11-24', deliveredStop)]);
  await visited.send();
  visited.ctx.marks.push(visit(false));
  const corrected = pickStop(await visited.read(), 'uid-ana');
  assert.equal(corrected.stop.classification, 'failure');
  assert.equal(corrected.stop.feeCents, 0);
  assert.deepEqual(corrected.driver.credits, {});
});

test('parada sem número: inclui, corrige e retira o frete, mesmo marcada como não é pedido', async () => {
  for (const marks of [[], [manualMark('route-ana|id:av1', { notOrder: true, manualFeeCents: null, reason: 'ajuste' })]]) {
    const rig = feeRig([anaRoute('2026-11-23', looseRaw)], pairContext({ marks }));
    const before = firstStop(await rig.read()).driver.statement;
    const added = firstStop(await rig.send(looseCommand));
    assert.equal(added.stop.classification, 'manual_service');
    assert.equal(added.stop.feeCents, 1200);
    assert.equal(added.driver.statement.totals.balanceCents, 1200);
    assert.equal(added.driver.reviews['route-ana|id:av1'].status, 'pending');
    assert.equal(rig.ctx.marks.length, marks.length + 1);
    const credit = added.driver.credits!['route-ana|id:av1'];
    const cleared = await rig.send({ ...looseCommand, cents: null, expectedFee: 1200, expectedUpdatedAt: credit.updatedAt });
    assert.deepEqual(firstStop(cleared).driver.statement, before);
  }
});

test('frete da parada sem número não passa para outra parada que ocupar a mesma posição', async () => {
  const { id: _id, ...noId } = looseRaw;
  const docs = [anaRoute('2026-11-23', noId)];
  const rig = feeRig(docs);
  const command = { ...looseCommand, stopKey: 'route-ana|index:0' };
  assert.equal(firstStop(await rig.send(command)).stop.feeCents, 1200);
  docs[0] = anaRoute('2026-11-23', { ...noId, customerName: 'Outro cliente' });
  assert.equal(firstStop(await rig.read()).stop.feeCents, 0);
  docs[0] = anaRoute('2026-11-23', { ...noId, orderNumber: 'P77' });
  assert.equal(firstStop(await rig.read()).stop.classification, 'delivered');
});

test('frete avulso recusa modo trocado, valor zero, pedido incoerente e parada cancelada', async () => {
  const missed = feeRig([anaRoute('2026-11-23', missedRaw)]);
  for (const mode of ['replace', 'attempt', 'unconfirmed']) await assert.rejects(missed.send({ mode }), /earnings_weekly_fee_conflict/);
  const loose = feeRig([anaRoute('2026-11-23', looseRaw)]);
  await assert.rejects(loose.send({ ...looseCommand, expectedRelated: '0'.repeat(64) }), /earnings_weekly_fee_conflict/);
  for (const change of [{ cents: 0 }, { expectedOrder: 'P1' }, { mode: 'no_visit' }]) assert.throws(() => loose.send({ ...looseCommand, ...change }));
  const cancelled = feeRig([anaRoute('2026-11-23', looseRaw)], pairContext({
    marks: [manualMark('route-ana|id:av1', { cancelled: true, manualFeeCents: null })],
  }));
  await assert.rejects(cancelled.send(looseCommand), /earnings_weekly_fee_conflict/);
  for (const rig of [missed, loose, cancelled]) {
    assert.equal(rig.calls.filter(call => call.name === 'rota_earnings_weekly_set_mark').length, 0);
  }
});

test('a chave dos fretes já gravados em produção não muda', () => {
  const [stop] = weeklySourceFromRoutes([anaRoute('2026-11-23', visitedStop)], '2026-11-23')[0].stops;
  assert.equal(stop.creditKey, 'credit:failed:' + createHash('sha256')
    .update(JSON.stringify(['uid-ana', '2026-11-23', 'route-ana|id:p100', 'P100'])).digest('hex'));
});

// ---- Maps só onde a taxa depende da distância, dentro do tempo da rota ----
test('medir só chama o Maps para parada paga em Goiânia ou Aparecida sem taxa manual', async () => {
  const stops: RawStop[] = [
    { id: 'm1', orderNumber: 'P801', cidade: 'Senador Canedo', rua: 'Rua A', cep: '75250-001', deliveryStatus: 'completed' },
    { id: 'm2', orderNumber: 'P802', cidade: 'Anápolis', rua: 'Rua B', cep: '75000-002', deliveryStatus: 'completed' },
    { id: 'm3', orderNumber: 'P803', cidade: 'Goiânia', rua: 'Rua C', cep: '74000-003', deliveryStatus: 'failed', failureReason: 'ausente', wentToLocation: false },
    { id: 'm4', orderNumber: 'P804', cidade: 'Goiânia', rua: 'Rua D', cep: '74000-004', deliveryStatus: 'open' },
    { id: 'm5', orderNumber: 'P805', cidade: 'Goiânia', rua: 'Rua E', cep: '74000-005', deliveryStatus: 'completed' },
    { id: 'm6', orderNumber: 'P806', cidade: 'Aparecida de Goiânia', rua: 'Rua F', cep: '74900-006', deliveryStatus: 'completed' },
    { id: 'm7', cidade: 'Goiânia', rua: 'Rua G', cep: '74000-007', deliveryStatus: 'completed' },
  ];
  const marks = [manualMark('route-maps|id:m6')];
  const routeDocs = [driverRoute('route-maps', 'uid-ana', 'Ana Lima', '2026-11-24', stops)];
  const view = await readWeeklyWeek(pairDeps(routeDocs, pairContext({ marks })), '2026-11-23');
  assert.equal(view.missingDistances, 1);
  assert.deepEqual(view.drivers[0].addresses.map(row => row.addressKey), ['rua e|74000005']);

  const calls: Call[] = [];
  const measured: string[] = [];
  const counting = { ...pairDeps(routeDocs, pairContext({ marks }), calls), measure: async (address: { street: string }) => { measured.push(address.street); return measuredOk; } };
  await applyWeeklyCommand(counting, 'gestor', measureCommand());
  assert.deepEqual(measured, ['Rua E']);
  assert.deepEqual(savedDistances(calls).map(call => call.body.p_address_key), ['rua e|74000005']);
  const manual = weeklyCommandSchema.parse({ action: 'set_distance', weekStart: '2026-11-23', addressKey: 'rua a|75250001', distanceMeters: 1000, reason: 'x' });
  await assert.rejects(applyWeeklyCommand(pairDeps(routeDocs, pairContext({ marks })), 'gestor', manual), /earnings_invalid_weekly_request/);
});

test('semana fechada do entregador não mede nem lista endereços', async () => {
  const routeDocs = [driverRoute('route-maps', 'uid-ana', 'Ana Lima', '2026-11-24', [goianiaStop])];
  const frozen = computeWeeklyStatement({ weekStart: '2026-11-23', stops: [], advances: [], paidBefore: [] });
  const closings = [{ id: '40000000-0000-4000-8000-0000000000aa', driverId: DRIVER_ANA, status: 'closed' as const, revision: 1, statement: frozen, closedAt: '2026-11-29T12:00:00Z', updatedAt: '2026-11-29T12:00:00Z' }];
  const view = await readWeeklyWeek(pairDeps(routeDocs, pairContext({ closings })), '2026-11-23');
  assert.equal(view.missingDistances, 0);
  assert.deepEqual(view.drivers[0].addresses, []);
  let attempts = 0;
  const counting = { ...pairDeps(routeDocs, pairContext({ closings })), measure: async () => { attempts++; return measuredOk; } };
  await applyWeeklyCommand(counting, 'gestor', measureCommand());
  assert.equal(attempts, 0);
});

test('medição para de começar endereços depois do orçamento de tempo e deixa o resto pendente', async () => {
  const stops: RawStop[] = [1, 2, 3, 4, 5].map(n => ({ id: 't' + n, orderNumber: 'P70' + n, cidade: 'Goiânia', rua: 'Rua T' + n, cep: '7400000' + n, deliveryStatus: 'completed' }));
  const routeDocs = [driverRoute('route-time', 'uid-ana', 'Ana Lima', '2026-11-24', stops)];
  const calls: Call[] = [];
  let clock = 0;
  const slow = { ...pairDeps(routeDocs, pairContext(), calls), now: () => clock, measure: async () => { clock += 10_000; return measuredOk; } };
  await applyWeeklyCommand(slow, 'gestor', measureCommand());
  // 0 s, 10 s e 20 s começam; aos 30 s o orçamento de 25 s acabou.
  assert.equal(MEASURE_BUDGET_MS, 25_000);
  assert.equal(savedDistances(calls).length, 3);

  const stuck: Call[] = [];
  let late = 0;
  const lateStart = { ...pairDeps(routeDocs, pairContext(), stuck), now: () => late, readRoutes: async () => { late = 40_000; return routeDocs; }, measure: async () => measuredOk };
  await applyWeeklyCommand(lateStart, 'gestor', measureCommand());
  assert.equal(savedDistances(stuck).length, 1, 'mede pelo menos um endereço por clique');
});

test('parada sem id usa o pedido único da rota como chave; pedido repetido ou ausente cai para a posição', () => {
  const stops = (order: RawStop[]) => weeklySourceFromRoutes([driverRoute('route-k', 'uid-ana', 'Ana Lima', '2026-11-24', order)], '2026-11-23')[0].stops;
  const a: RawStop = { orderNumber: 'p 501', cidade: 'Goiânia', deliveryStatus: 'completed' };
  const b: RawStop = { orderNumber: 'P502', cidade: 'Goiânia', deliveryStatus: 'completed' };
  const c: RawStop = { cidade: 'Goiânia', deliveryStatus: 'completed' };
  const d1: RawStop = { orderNumber: 'P503', cidade: 'Goiânia', deliveryStatus: 'failed' };
  const d2: RawStop = { orderNumber: 'P503', cidade: 'Goiânia', deliveryStatus: 'completed' };
  assert.deepEqual(stops([a, b, c, d1, d2]).map(stop => stop.stopKey),
    ['route-k|order:P501', 'route-k|order:P502', 'route-k|index:2', 'route-k|index:3', 'route-k|index:4']);
  const reordered = stops([b, a]);
  assert.deepEqual(reordered.map(stop => [stop.orderNumber, stop.stopKey]), [['P502', 'route-k|order:P502'], ['p 501', 'route-k|order:P501']]);
});

// ---- Cada entrega conta no dia planejado da rota, mesmo concluída em outro dia ----
const instant = (iso: string) => ({ seconds: Date.parse(iso) / 1000, nanoseconds: 0 });

test('janela de leitura pega só a semana, com um dia de folga em cada ponta', () => {
  assert.deepEqual(weeklyRouteWindow('2026-11-23'), {
    fromMs: Date.parse('2026-11-22T00:00:00.000Z'), toMs: Date.parse('2026-12-01T00:00:00.000Z'),
    fromDay: '2026-11-22', toDay: '2026-12-01',
  });
});

// Semana real do Lucas (Firestore, 23 a 27/11/2026): rotas montadas num dia e entregues no seguinte.
function doneStop(order: string, completedAt: string, deliveryStatus = 'completed'): RawStop {
  return { id: order.toLowerCase(), orderNumber: order, cidade: 'Senador Canedo', rua: 'Rua ' + order, cep: '75250-000', deliveryStatus, completedAt: instant(completedAt) };
}
const lucasRoutes: WeeklyRouteDoc[] = [
  driverRoute('lns-0427-a', 'uid-lucas', 'Lucas Barreto', '2026-11-23', [doneStop('P4957', '2026-11-24T13:07:00.000Z'), doneStop('P4953', '2026-11-24T13:20:00.000Z', 'failed')]),
  driverRoute('lns-0428-b', 'uid-lucas', 'Lucas Barreto', '2026-11-24', [doneStop('P4968', '2026-11-24T20:52:00.000Z')]),
  driverRoute('lns-0429-a', 'uid-lucas', 'Lucas Barreto', '2026-11-25', [doneStop('P4981', '2026-11-26T16:18:00.000Z')]),
  driverRoute('lns-0430-b', 'uid-lucas', 'Lucas Barreto', '2026-11-26', [doneStop('P4991', '2026-11-27T17:48:00.000Z')]),
  driverRoute('lns-0431-b', 'uid-lucas', 'Lucas Barreto', '2026-11-27', [doneStop('P5001', '2026-11-30T14:05:00.000Z'), { id: 'p5002', orderNumber: 'P5002', cidade: 'Senador Canedo', deliveryStatus: 'open' }]),
  // Rota de outro entregador planejada na semana anterior, com parada concluída nesta semana: fica na semana dela.
  driverRoute('lns-0400-a', 'uid-ana', 'Ana Lima', '2026-11-22', [doneStop('P4000', '2026-11-23T14:00:00.000Z')]),
];

test('cada entrega conta no dia planejado da rota, mesmo concluída em outro dia', () => {
  const drivers = weeklySourceFromRoutes(lucasRoutes, '2026-11-23');
  assert.deepEqual(drivers.map(driver => driver.sourceUid), ['uid-lucas']);
  assert.deepEqual(drivers[0].stops.map(stop => [stop.orderNumber, stop.routeDate]), [
    ['P4957', '2026-11-23'], ['P4953', '2026-11-23'], ['P4968', '2026-11-24'], ['P4981', '2026-11-25'],
    ['P4991', '2026-11-26'], ['P5001', '2026-11-27'], ['P5002', '2026-11-27'],
  ]);
  const statement = computeWeeklyStatement({ weekStart: '2026-11-23', stops: applyWeeklyOverrides(drivers[0].stops, [], []), advances: [], paidBefore: [] });
  // Ajuda de custo nos dias planejados com entrega paga: 23 a 27/11.
  assert.deepEqual(statement.days.map(day => [day.date, day.allowanceCents, day.routeCodes]), [
    ['2026-11-23', 3000, ['LNS-0427-A']],
    ['2026-11-24', 3000, ['LNS-0428-B']],
    ['2026-11-25', 3000, ['LNS-0429-A']],
    ['2026-11-26', 3000, ['LNS-0430-B']],
    ['2026-11-27', 3000, ['LNS-0431-B']],
  ]);
  assert.equal(statement.totals.allowanceCents, 15000);
  assert.equal(statement.totals.daysWorked, 5);
});

test('rota montada na sexta e entregue na segunda fica na semana da sexta', () => {
  assert.deepEqual(weeklySourceFromRoutes(lucasRoutes, '2026-11-30'), []);
  const [ana, ...rest] = weeklySourceFromRoutes(lucasRoutes, '2026-11-16');
  assert.equal(rest.length, 0);
  assert.deepEqual(ana.stops.map(stop => [stop.orderNumber, stop.routeDate]), [['P4000', '2026-11-22']]);
});

test('data planejada gravada como instante ou texto com hora vale o dia em São Paulo', () => {
  // 30/11 02:30Z = 29/11 23:30 em São Paulo (domingo, ainda na semana de 23/11).
  const late = [{ id: 'r-late', data: { ...driverRoute('r-late', 'uid-ana', 'Ana Lima', '', [doneStop('P7', '2026-12-01T12:00:00.000Z')]).data, plannedDate: '2026-11-30T02:30:00.000Z' } }];
  assert.deepEqual(weeklySourceFromRoutes(late, '2026-11-23')[0].stops.map(stop => stop.routeDate), ['2026-11-29']);
  assert.deepEqual(weeklySourceFromRoutes(late, '2026-11-30'), []);
  const stamped = [{ id: 'r-ts', data: { ...late[0].data, plannedDate: instant('2026-11-23T03:00:00.000Z') } }];
  assert.deepEqual(weeklySourceFromRoutes(stamped, '2026-11-23')[0].stops.map(stop => stop.routeDate), ['2026-11-23']);
  assert.deepEqual(weeklySourceFromRoutes(stamped, '2026-11-16'), []);
});

// ---- Card do financeiro: cliente, endereço completo e observação do entregador, fora do extrato gravado ----
const cardStops: RawStop[] = [
  { id: 'c1', orderNumber: 'P5004', customerName: 'Maria Souza', rua: 'Rua T-30', numero: '1250', complemento: 'apto 402', bairro: 'Setor Bueno',
    cidade: 'Goiânia', uf: 'GO', cep: '74215060', deliveryStatus: 'completed', notes: 'ATÉ AS 09H', driverNotes: 'Deixei com o porteiro',
    completedAt: instant('2026-11-24T13:05:00.000Z'), photoUrl: 'https://firebasestorage.googleapis.com/v0/b/x/o/entrega-c1.jpg?token=t1' },
  { id: 'c2', orderNumber: 'P5005', cidade: 'Senador Canedo', rua: 'Rua 1', cep: '75250-000', deliveryStatus: 'completed', notes: 'TROCA',
    photoUrl: 'http://inseguro.example/foto.jpg' },
  { id: 'c3', orderNumber: 'P5006', cidade: 'Senador Canedo', rua: 'Rua 2', cep: '75250-000', deliveryStatus: 'failed', failureReason: 'ausente',
    wentToLocation: true, completedAt: '2026-11-24T14:00:00.000Z', attemptPhotoUrl: 'https://firebasestorage.googleapis.com/v0/b/x/o/tentativa-c3.jpg?token=t3',
    photoUrl: 'https://firebasestorage.googleapis.com/v0/b/x/o/sobra.jpg', unlinkedAt: instant('2026-11-24T18:20:00.000Z') },
];

test('endereço completo da parada numa linha', () => {
  const base = { street: 'Rua T-30', number: '1250', complement: 'apto 402', neighborhood: 'Setor Bueno', city: 'Goiânia', state: 'GO', cep: '74215-060' };
  assert.equal(stopAddressLine(base), 'Rua T-30, 1250, apto 402 · Setor Bueno · Goiânia - GO · CEP 74215-060');
  assert.equal(stopAddressLine({ ...base, street: null, number: null }), 'apto 402 · Setor Bueno · Goiânia - GO · CEP 74215-060');
  assert.equal(stopAddressLine({ ...base, complement: null, state: null, cep: '742' }), 'Rua T-30, 1250 · Setor Bueno · Goiânia');
  assert.equal(stopAddressLine({ street: null, number: null, complement: null, neighborhood: null, city: null, state: null, cep: null }), null);
});

test('card do financeiro mostra cliente, endereço e só a observação que o entregador digitou', async () => {
  const routeDocs = [driverRoute('route-card', 'uid-ana', 'Ana Lima', '2026-11-24', cardStops)];
  const [driver] = weeklySourceFromRoutes(routeDocs, '2026-11-23');
  const expected = {
    'route-card|id:c1': { customerName: 'Maria Souza', address: 'Rua T-30, 1250, apto 402 · Setor Bueno · Goiânia - GO · CEP 74215-060', driverNotes: 'Deixei com o porteiro',
      recordedAt: '2026-11-24T13:05:00.000Z', deliveryPhotoUrl: 'https://firebasestorage.googleapis.com/v0/b/x/o/entrega-c1.jpg?token=t1', attemptPhotoUrl: null, removedFromRouteAt: null },
    // Foto sem https não é exibida.
    'route-card|id:c2': { customerName: null, address: 'Rua 1 · Senador Canedo · CEP 75250-000', driverNotes: null,
      recordedAt: null, deliveryPhotoUrl: null, attemptPhotoUrl: null, removedFromRouteAt: null },
    // Falha tirada da rota: hora da tentativa, foto da tentativa (a de entrega não vale para falha) e quando saiu da rota.
    'route-card|id:c3': { customerName: null, address: 'Rua 2 · Senador Canedo · CEP 75250-000', driverNotes: null,
      recordedAt: '2026-11-24T14:00:00.000Z', deliveryPhotoUrl: null, attemptPhotoUrl: 'https://firebasestorage.googleapis.com/v0/b/x/o/tentativa-c3.jpg?token=t3',
      removedFromRouteAt: '2026-11-24T18:20:00.000Z' },
  };
  assert.deepEqual(stopDetailsOf(driver.stops), expected);
  const view = await readWeeklyWeek(pairDeps(routeDocs, pairContext()), '2026-11-23');
  assert.deepEqual(view.drivers[0].stopDetails, expected);
});

test('nome, endereço e observação não entram no extrato que o fechamento grava', async () => {
  const routeDocs = [driverRoute('route-card', 'uid-ana', 'Ana Lima', '2026-11-24', cardStops)];
  const [driver] = weeklySourceFromRoutes(routeDocs, '2026-11-23');
  const leaked = (value: unknown) => ['Maria', 'porteiro', 'apto 402', 'ATÉ AS 09H', 'firebasestorage', 'recordedAt', 'removedFromRouteAt']
    .filter(word => JSON.stringify(value).includes(word));
  assert.deepEqual(leaked(applyWeeklyOverrides(driver.stops, [], [])), []);
  const calls: Call[] = [];
  await applyWeeklyCommand(pairDeps(routeDocs, pairContext(), calls), 'admin',
    weeklyCommandSchema.parse({ action: 'save', weekStart: '2026-11-23', sourceUid: 'uid-ana', expectedRevision: 0, close: false }));
  const save = calls.find(call => call.name === 'rota_earnings_weekly_save');
  assert.ok(save);
  assert.deepEqual(leaked(save.body.p_statement), []);
});

// ---- Distância medida a partir do ponto que a rota usou ----
test('ponto da rota por endereço: primeiro pino válido; conferir com alerta da rota ou pinos divergentes', () => {
  const pin = (id: string, lat: unknown, lng: unknown, extra: RawStop = {}): RawStop =>
    ({ id, orderNumber: 'P' + id, cidade: 'Goiânia', rua: 'Rua 9', cep: '74000-000', deliveryStatus: 'completed', lat, lng, ...extra });
  const source = (stops: RawStop[]) => weeklySourceFromRoutes([driverRoute('route-pin', 'uid-ana', 'Ana Lima', '2026-11-24', stops)], '2026-11-23')[0].stops;
  assert.deepEqual(routePointFor(source([pin('1', 0, 0), pin('2', -16.7301, -49.2489), pin('3', -16.7302, -49.2490)]), 'rua 9|74000000'),
    { point: { lat: -16.7301, lng: -49.2489 }, review: false });
  // A 1 km de distância entre si: um dos pinos pode estar errado.
  assert.equal(routePointFor(source([pin('1', -16.7301, -49.2489), pin('2', -16.7391, -49.2489)]), 'rua 9|74000000').review, true);
  assert.equal(routePointFor(source([pin('1', -16.7301, -49.2489, { addressSeverity: 'grave' })]), 'rua 9|74000000').review, true);
  assert.equal(routePointFor(source([pin('1', -16.7301, -49.2489, { hasValidationIssues: true })]), 'rua 9|74000000').review, true);
  assert.deepEqual(routePointFor(source([pin('1', 'x', null)]), 'rua 9|74000000'), { point: null, review: false });
});

test('medir usa o ponto da rota e marca para conferir quando a rota tinha alerta no endereço', async () => {
  const stops: RawStop[] = [
    { id: 'g1', orderNumber: 'P901', cidade: 'Goiânia', rua: 'Rua 9', cep: '74000-000', deliveryStatus: 'completed', lat: -16.7301, lng: -49.2489 },
    { id: 'g2', orderNumber: 'P902', cidade: 'Goiânia', rua: 'Rua 10', cep: '74000-010', deliveryStatus: 'completed', lat: -16.74, lng: -49.26, addressSeverity: 'conferir' },
  ];
  const calls: Call[] = [];
  const measured: unknown[] = [];
  const base = pairDeps([driverRoute('route-pin', 'uid-ana', 'Ana Lima', '2026-11-24', stops)], pairContext(), calls);
  await applyWeeklyCommand({ ...base, measure: async address => { measured.push(address.point); return base.measure(address); } }, 'admin',
    weeklyCommandSchema.parse({ action: 'measure_distances', weekStart: '2026-11-23', limit: 25 }));
  assert.deepEqual(measured, [{ lat: -16.7301, lng: -49.2489 }, { lat: -16.74, lng: -49.26 }]);
  const saves = calls.filter(call => call.name === 'rota_earnings_weekly_save_distance').map(call => [call.body.p_address_key, call.body.p_cep_divergent]);
  assert.deepEqual(saves, [['rua 9|74000000', false], ['rua 10|74000010', true]]);
});

// ---- "Ver no mapa": trajeto até a parada com o mesmo destino da medição ----
test('trajeto da parada usa o ponto da rota, aponta a mais curta e mostra a distância gravada', async () => {
  const stops: RawStop[] = [{ id: 't1', orderNumber: 'P4994', cidade: 'Goiânia', rua: 'Avenida Mangabeiras', complemento: 'Qd.03 Lt.25', bairro: 'Residencial Forteville',
    cep: '74370-723', deliveryStatus: 'completed', lat: -16.737835, lng: -49.3706847 }];
  const ctx = pairContext({ distances: [{ addressKey: 'avenida mangabeiras|74370723', distanceMeters: 14800, status: 'measured', travelMode: 'TWO_WHEELER', cepDivergent: false, geocodedCep: null, measuredAt: '2026-12-08T22:30:00Z' }] });
  const traced: unknown[] = [];
  const deps = { ...pairDeps([driverRoute('lns-0431-b', 'uid-ana', 'Ana Lima', '2026-11-24', stops)], ctx),
    trace: async (address: { point?: unknown }) => { traced.push(address.point); return { status: 'traced' as const, travelMode: 'TWO_WHEELER' as const,
      destination: { lat: -16.737835, lng: -49.3706847 }, destinationSource: 'route_point' as const, failure: null,
      routes: [{ distanceMeters: 15300, durationSeconds: 1560, encodedPolyline: 'abc' }, { distanceMeters: 14800, durationSeconds: 1710, encodedPolyline: 'def' }] }; } };
  const trace = await traceWeeklyStop(deps, '2026-11-23', 'lns-0431-b|id:t1');
  assert.deepEqual(traced, [{ lat: -16.737835, lng: -49.3706847 }]);
  assert.equal(trace.shortestIndex, 1);
  assert.equal(trace.orderNumber, 'P4994');
  assert.equal(trace.address, 'Avenida Mangabeiras, Qd.03 Lt.25 · Residencial Forteville · Goiânia · CEP 74370-723');
  assert.deepEqual(trace.measured, { distanceMeters: 14800, status: 'measured', travelMode: 'TWO_WHEELER' });
  await assert.rejects(traceWeeklyStop(deps, '2026-11-23', 'outra|id:x'), /earnings_weekly_stop_not_found/);
  const down = { ...deps, trace: async () => ({ status: 'failed' as const, travelMode: 'TWO_WHEELER' as const, destination: null, destinationSource: 'route_point' as const, routes: [], failure: 'maps_unavailable' }) };
  await assert.rejects(traceWeeklyStop(down, '2026-11-23', 'lns-0431-b|id:t1'), /earnings_weekly_maps_paused/);
});

// ---- Conferência pedido a pedido com o entregador ----
// Conferência de todos os pedidos do entregador como a tela os mostra agora.
async function confirmedReviews(routeDocs: WeeklyRouteDoc[], ctx: WeeklyContext, sourceUid: string): Promise<WeeklyReviewRow[]> {
  const view = await readWeeklyWeek(pairDeps(routeDocs, ctx), '2026-11-23');
  const driver = view.drivers.find(item => item.sourceUid === sourceUid)!;
  return driver.statement.days.flatMap(day => day.stops).map(stop => ({
    driverId: driver.driverId!, stopKey: stop.stopKey, status: 'confirmed' as const, feeCents: stop.feeCents,
    classification: stop.classification, note: null, actorName: 'Ana Financeiro', updatedAt: '2026-11-30T12:00:00Z',
  }));
}
const reviewStops: RawStop[] = [
  { id: 'r1', orderNumber: 'P701', cidade: 'Senador Canedo', rua: 'Rua 1', cep: '75250-000', deliveryStatus: 'completed' },
  { id: 'r2', orderNumber: 'P702', cidade: 'Trindade', rua: 'Rua 2', cep: '75380-000', deliveryStatus: 'completed' },
  { id: 'r3', orderNumber: 'P703', cidade: 'Goianira', rua: 'Rua 3', cep: '75370-000', deliveryStatus: 'failed', failureReason: 'ausente', wentToLocation: false },
];
const reviewRoutes = [driverRoute('route-rv', 'uid-ana', 'Ana Lima', '2026-11-24', reviewStops)];

test('status da conferência: conferido vale enquanto taxa e situação não mudam; divergência e a conferir', async () => {
  const all = await confirmedReviews(reviewRoutes, pairContext(), 'uid-ana');
  const reviews: WeeklyReviewRow[] = [
    all[0],
    { ...all[1], feeCents: 1000 },
    { ...all[2], status: 'disputed', note: 'Fui ao local duas vezes' },
  ];
  const view = await readWeeklyWeek(pairDeps(reviewRoutes, pairContext({ reviews })), '2026-11-23');
  const driver = view.drivers.find(item => item.sourceUid === 'uid-ana')!;
  assert.deepEqual(driver.reviews['route-rv|id:r1'], { status: 'confirmed', changed: false, actorName: 'Ana Financeiro', updatedAt: '2026-11-30T12:00:00Z', note: null });
  // Conferido com R$ 10,00, mas a taxa agora é R$ 22,00: volta a "a conferir".
  assert.equal(driver.reviews['route-rv|id:r2'].status, 'pending');
  assert.equal(driver.reviews['route-rv|id:r2'].changed, true);
  assert.equal(driver.reviews['route-rv|id:r3'].status, 'disputed');
  assert.equal(driver.reviews['route-rv|id:r3'].note, 'Fui ao local duas vezes');
  assert.deepEqual(driver.reviewSummary, { total: 3, confirmed: 1, pending: 1, disputed: 1 });
  // Sem nenhuma conferência, tudo está "a conferir".
  const empty = await readWeeklyWeek(pairDeps(reviewRoutes, pairContext()), '2026-11-23');
  assert.deepEqual(empty.drivers[0].reviewSummary, { total: 3, confirmed: 0, pending: 3, disputed: 0 });
});

test('conferir em lote grava a taxa e a situação vistas; parada de fora e divergência sem motivo são recusadas', async () => {
  const calls: Call[] = [];
  const command = weeklyCommandSchema.parse({ action: 'set_reviews', weekStart: '2026-11-23', sourceUid: 'uid-ana',
    stopKeys: ['route-rv|id:r1', 'route-rv|id:r3', 'route-rv|id:r1'], status: 'confirmed' });
  await applyWeeklyCommand(pairDeps(reviewRoutes, pairContext(), calls), 'gestor', command);
  const call = calls.find(item => item.name === 'rota_earnings_weekly_set_reviews');
  assert.deepEqual(call?.body, {
    p_driver_id: DRIVER_ANA, p_week_start: '2026-11-23', p_status: 'confirmed', p_note: null,
    p_items: [{ stopKey: 'route-rv|id:r1', feeCents: 2200, classification: 'delivered' }, { stopKey: 'route-rv|id:r3', feeCents: 0, classification: 'failure' }],
  });
  const outside = weeklyCommandSchema.parse({ action: 'set_reviews', weekStart: '2026-11-23', sourceUid: 'uid-ana', stopKeys: ['outra|id:x'], status: 'confirmed' });
  await assert.rejects(applyWeeklyCommand(pairDeps(reviewRoutes, pairContext()), 'gestor', outside), /earnings_invalid_weekly_request/);
  assert.equal(weeklyCommandSchema.safeParse({ action: 'set_reviews', weekStart: '2026-11-23', sourceUid: 'uid-ana', stopKeys: ['route-rv|id:r3'], status: 'disputed' }).success, false);
  assert.equal(weeklyCommandSchema.safeParse({ action: 'set_reviews', weekStart: '2026-11-23', sourceUid: 'uid-ana', stopKeys: ['route-rv|id:r3'], status: 'disputed', note: 'Fui ao local' }).success, true);
  assert.equal(weeklyCommandSchema.safeParse({ action: 'set_reviews', weekStart: '2026-11-23', sourceUid: 'uid-ana', stopKeys: [], status: 'confirmed' }).success, false);
});

test('fechar a semana exige todos os pedidos conferidos, sem divergência nem valor mudado', async () => {
  const close = weeklyCommandSchema.parse({ action: 'save', weekStart: '2026-11-23', sourceUid: 'uid-ana', expectedRevision: 0, close: true });
  const all = await confirmedReviews(reviewRoutes, pairContext(), 'uid-ana');
  for (const reviews of [[], all.slice(0, 2), [...all.slice(0, 2), { ...all[2], status: 'disputed' as const, note: 'x' }], [{ ...all[0], feeCents: 999 }, ...all.slice(1)]]) {
    const calls: Call[] = [];
    await assert.rejects(applyWeeklyCommand(pairDeps(reviewRoutes, pairContext({ reviews }), calls), 'admin', close), /earnings_weekly_review_incomplete/);
    assert.equal(calls.some(call => call.name === 'rota_earnings_weekly_save'), false);
  }
  const calls: Call[] = [];
  await applyWeeklyCommand(pairDeps(reviewRoutes, pairContext({ reviews: all }), calls), 'admin', close);
  assert.equal(calls.find(call => call.name === 'rota_earnings_weekly_save')?.body.p_close, true);
  // Salvar prévia não depende da conferência.
  const draft = weeklyCommandSchema.parse({ action: 'save', weekStart: '2026-11-23', sourceUid: 'uid-ana', expectedRevision: 0, close: false });
  await applyWeeklyCommand(pairDeps(reviewRoutes, pairContext()), 'admin', draft);
});

// ---- "Endereços a revisar" diz o motivo de cada endereço ----
test('cada endereço a revisar traz o motivo e os avisos da rota; distância digitada resolve', async () => {
  const g = (id: string, rua: string, cep: string, extra: RawStop = {}): RawStop =>
    ({ id, orderNumber: 'P' + id, cidade: 'Goiânia', rua, cep, deliveryStatus: 'completed', ...extra });
  const stops: RawStop[] = [
    g('1', 'Rua A', '74000-001', { addressSeverity: 'grave', hasValidationIssues: true, validationIssues: ['Número não informado', 'Quadra e lote sem rua'] }),
    g('2', 'Rua B', '74000-002'),
    g('3', 'Rua C', '74000-003'),
    g('4', 'Rua D', '74000-004', { addressSeverity: 'conferir', hasValidationIssues: true }),
    g('5', 'Rua E', '74000-005'),
    g('6', 'Rua F', '74000-006', { lat: -16.7301, lng: -49.2489 }),
    g('7', 'Rua F', '74000-006', { lat: -16.7391, lng: -49.2489 }),
    g('8', 'Rua G', '74000-007'),
  ];
  const measured = (key: string, extra: Partial<WeeklyContext['distances'][number]> = {}) => ({
    addressKey: key, distanceMeters: 5000, status: 'measured' as const, travelMode: 'TWO_WHEELER' as const, cepDivergent: false,
    geocodedCep: null, measuredAt: '2026-12-08T22:30:00Z', ...extra,
  });
  const distances = [
    measured('rua b|74000002', { cepDivergent: true }),
    measured('rua c|74000003', { travelMode: 'DRIVE' }),
    measured('rua d|74000004', { status: 'manual', travelMode: 'MANUAL' }),
    measured('rua e|74000005'),
    measured('rua g|74000007', { status: 'failed', distanceMeters: null }),
  ];
  const view = await readWeeklyWeek(pairDeps([driverRoute('route-ad', 'uid-ana', 'Ana Lima', '2026-11-24', stops)], pairContext({ distances })), '2026-11-23');
  const rows = Object.fromEntries(view.drivers[0].addresses.map(row => [row.addressKey, row]));
  assert.deepEqual(rows['rua a|74000001'].reasons, ['not_measured', 'route_alert']);
  assert.equal(rows['rua a|74000001'].routeAlert, 'grave');
  assert.deepEqual(rows['rua a|74000001'].routeIssues, ['Número não informado', 'Quadra e lote sem rua']);
  assert.deepEqual(rows['rua b|74000002'].reasons, ['cep_divergent']);
  assert.deepEqual(rows['rua c|74000003'].reasons, ['measured_by_car']);
  // Distância digitada pelo financeiro resolve, mesmo com aviso da rota.
  assert.deepEqual(rows['rua d|74000004'].reasons, []);
  assert.equal(rows['rua d|74000004'].routeAlert, 'conferir');
  assert.deepEqual(rows['rua e|74000005'].reasons, []);
  assert.deepEqual(rows['rua f|74000006'].reasons, ['not_measured', 'pins_apart']);
  assert.deepEqual(rows['rua g|74000007'].reasons, ['maps_failed']);
});

// ---- Regra da semana publicada na página Regras de ganhos ----
test('a semana calcula com a regra publicada para ela; sem regra, vale a versão 1; regra quebrada não calcula', async () => {
  const stops: RawStop[] = [
    { id: 'n1', orderNumber: 'P801', cidade: 'Nerópolis', rua: 'Rua A', cep: '75460-000', deliveryStatus: 'completed' },
    { id: 'c1', orderNumber: 'P802', cidade: 'Senador Canedo', rua: 'Rua B', cep: '75250-000', deliveryStatus: 'completed' },
  ];
  const route = [driverRoute('route-rule', 'uid-ana', 'Ana Lima', '2026-11-24', stops)];
  const definition = structuredClone(WEEKLY_RULE_V1);
  definition.fixedCityFees[0].cents = 2500;
  definition.fixedCityFees[0].cities.push({ code: '5214507', name: 'Nerópolis', uf: 'GO' });
  definition.allowancePerDayCents = 4000;

  const published = await readWeeklyWeek(pairDeps(route, pairContext({ rule: { version: 3, effectiveWeek: '2026-11-23', definition } })), '2026-11-23');
  const ana = published.drivers.find(driver => driver.sourceUid === 'uid-ana')!;
  assert.equal(published.rule.version, 3);
  assert.equal(ana.statement.policyVersion, 3);
  assert.deepEqual(ana.statement.days.flatMap(day => day.stops).map(stop => [stop.orderNumber, stop.feeCents]), [['P801', 2500], ['P802', 2500]]);
  assert.equal(ana.statement.totals.allowanceCents, 4000);
  assert.equal(ana.statement.rules?.allowancePerDayCents, 4000);

  const initial = await readWeeklyWeek(pairDeps(route, pairContext({ rule: null })), '2026-11-23');
  const anaInitial = initial.drivers.find(driver => driver.sourceUid === 'uid-ana')!;
  assert.equal(initial.rule.version, 1);
  assert.deepEqual(initial.rule.definition, WEEKLY_RULE_V1);
  assert.deepEqual(anaInitial.statement.days.flatMap(day => day.stops).map(stop => [stop.orderNumber, stop.feeCents, stop.feeReason]),
    [['P801', null, 'city_not_in_policy'], ['P802', 2200, 'fixed_city']]);

  await assert.rejects(readWeeklyWeek(pairDeps(route, pairContext({ rule: { version: 2, effectiveWeek: '2026-11-23', definition: { distanceBands: [] } } })), '2026-11-23'),
    (error: unknown) => (error as { status?: number; code?: string }).status === 503 && (error as { code?: string }).code === 'earnings_weekly_rule_invalid');
});

test('extrato do entregador no formato antigo do banco ganha os campos novos vazios', async () => {
  const old = { weeks: [{ weekStart: '2026-11-23', status: 'closed', provisional: false, revision: 1, balanceCents: 500 }], closing: null };
  const page = await readDriverWeekly(async <T,>() => old as T, null);
  assert.equal(page.payout, null);
  assert.deepEqual(page.adjustedVisits, []);
  assert.equal(page.weeks[0].grossCents, null);
  assert.equal(page.weeks[0].closedAt, null);
  assert.equal(page.weeks[0].payout, null);
});

test('o entregador nunca recebe a nota do adiantamento, mesmo que o banco ainda a mande', async () => {
  const statement = { advances: [{ id: 'a1', paidOn: '2026-11-25', cents: 5000, note: 'vale combustível' }], advancesCents: 5000 };
  const closing = { weekStart: '2026-11-23', status: 'closed', revision: 1, statement, updatedAt: '2026-11-30T10:00:00Z', closedAt: '2026-11-30T10:00:00Z' };
  const page = await readDriverWeekly(async <T,>() => ({ weeks: [], closing }) as T, '2026-11-23');
  assert.deepEqual(page.closing?.statement.advances, [{ id: 'a1', paidOn: '2026-11-25', cents: 5000 }]);
  assert.equal(page.closing?.statement.advancesCents, 5000);
  assert.equal(JSON.stringify(page).includes('vale combustível'), false);
});

test('leitura no modo operador chama a RPC do operador com o entregador do acesso', async () => {
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  const rpc = async <T,>(name: string, body: Record<string, unknown>) => { calls.push({ name, body }); return { weeks: [], closing: null } as T; };
  await readDriverWeekly(rpc, null, 'uid-rafael');
  assert.deepEqual(calls, [{ name: 'rota_earnings_weekly_assist_read', body: { p_source_uid: 'uid-rafael', p_week_start: null } }]);
});

test('carteira do entregador: RPC própria ou do operador, e campos ausentes viram vazios', async () => {
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  const rpc = async <T,>(name: string, body: Record<string, unknown>) => { calls.push({ name, body }); return { today: '2026-12-09' } as T; };
  const wallet = await readDriverWallet(rpc);
  assert.deepEqual(wallet, { today: '2026-12-09', weeks: [], advances: [] });
  await readDriverWallet(rpc, 'uid-rafael');
  assert.deepEqual(calls, [
    { name: 'rota_earnings_weekly_driver_wallet', body: {} },
    { name: 'rota_earnings_weekly_assist_wallet', body: { p_source_uid: 'uid-rafael' } },
  ]);
});

test('o entregador recebe a regra da semana do extrato junto com ele', async () => {
  const definition = structuredClone(WEEKLY_RULE_V1);
  definition.weeklyBonusCents = 20000;
  const page = await readDriverWeekly(async <T,>() => ({ weeks: [], closing: null, rule: { version: 2, effectiveWeek: '2026-11-23', definition } }) as T, '2026-11-23');
  assert.equal(page.rule.version, 2);
  assert.equal(page.rule.definition.weeklyBonusCents, 20000);
  const old = await readDriverWeekly(async <T,>() => ({ weeks: [], closing: null }) as T, null);
  assert.equal(old.rule.version, 1);
});

test('contrato: pagar semana exige forma conhecida, data na semana ou depois e identificação curta; desfazer exige motivo', () => {
  const pay = { action: 'pay_week', weekStart: '2026-11-23', sourceUid: 'uid-rafael', expectedRevision: 2, method: 'pix',
    paidOn: '2026-11-30', reference: ' E123 ', requestId: '50000000-0000-4000-8000-000000000009' };
  assert.equal((weeklyCommandSchema.parse(pay) as { reference: string }).reference, 'E123');
  assert.equal(weeklyCommandSchema.safeParse({ ...pay, method: 'boleto' }).success, false);
  assert.equal(weeklyCommandSchema.safeParse({ ...pay, paidOn: '2026-11-22' }).success, false);
  assert.equal(weeklyCommandSchema.safeParse({ ...pay, reference: 'x'.repeat(201) }).success, false);
  assert.equal(weeklyCommandSchema.safeParse({ ...pay, cents: 100 }).success, false); // o valor nunca vem do cliente
  assert.equal(weeklyCommandSchema.safeParse({ action: 'void_payout', weekStart: '2026-11-23', payoutId: pay.requestId, reason: ' ' }).success, false);
  const closing = { id: 'c2', status: 'closed' as const, revision: 2, closedAt: null, updatedAt: '' };
  const row = (id: string, closingId: string, voidedAt: string | null) => ({ id, driverId: DRIVER_ID, closingId, closingRevision: 2, cents: 100,
    method: 'pix' as const, reference: null, paidOn: '2026-11-30', actorName: null, createdAt: '', voidedAt, voidReason: voidedAt ? 'x' : null });
  assert.equal(activePayout({ closing, payouts: [row('p1', 'c2', '2026-12-01'), row('p2', 'c2', null)] })?.id, 'p2');
  assert.equal(activePayout({ closing, payouts: [row('p3', 'c1', null)] }), null);
  assert.equal(activePayout({ closing: null, payouts: [] }), null);
});

test('pagamento: comando vai para a RPC sem valor; desfazer exige admin ou sócio; a semana mostra os pagamentos do entregador', async () => {
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  const pay = weeklyCommandSchema.parse({ action: 'pay_week', weekStart: '2026-11-23', sourceUid: 'uid-rafael', expectedRevision: 2,
    method: 'pix', paidOn: '2026-11-30', reference: null, requestId: '50000000-0000-4000-8000-000000000009' });
  await applyWeeklyCommand(deps(context(), calls), 'gestor', pay);
  assert.deepEqual(calls.find(call => call.name === 'rota_earnings_weekly_pay')?.body, {
    p_driver_id: DRIVER_ID, p_week_start: '2026-11-23', p_expected_revision: 2, p_method: 'pix', p_paid_on: '2026-11-30',
    p_reference: null, p_request_id: '50000000-0000-4000-8000-000000000009' });
  const undo = weeklyCommandSchema.parse({ action: 'void_payout', weekStart: '2026-11-23', payoutId: '60000000-0000-4000-8000-000000000001', reason: 'Pix devolvido' });
  await assert.rejects(applyWeeklyCommand(deps(context()), 'gestor', undo), /earnings_access_denied/);
  const undone: typeof calls = [];
  await applyWeeklyCommand(deps(context(), undone), 'socio', undo);
  assert.deepEqual(undone.find(call => call.name === 'rota_earnings_weekly_void_payout')?.body, { p_payout_id: '60000000-0000-4000-8000-000000000001', p_reason: 'Pix devolvido' });
  const other = '10000000-0000-4000-8000-000000000099';
  const row = { id: 'p1', closingId: 'c1', closingRevision: 2, cents: 4400, method: 'pix' as const, reference: null, paidOn: '2026-11-30',
    actorName: 'Operador', createdAt: '2026-11-30T12:00:00Z', voidedAt: null, voidReason: null };
  const view = await readWeeklyWeek(deps(context({ payouts: [{ ...row, driverId: DRIVER_ID }, { ...row, id: 'p2', driverId: other }] })), '2026-11-23');
  assert.deepEqual(view.drivers[0].payouts.map(p => p.id), ['p1']);
  assert.deepEqual((await readWeeklyWeek(deps(context()), '2026-11-23')).drivers[0].payouts, []); // banco anterior ao SQL 11
});

test('histórico do pagamento desfeito mostra quem desfez, quando o banco informa', () => {
  assert.equal(weeklyPayoutVoidNote({ voidedByName: 'Ana', voidReason: 'valor errado' }), 'desfeito por Ana: “valor errado”');
  assert.equal(weeklyPayoutVoidNote({ voidedByName: null, voidReason: 'valor errado' }), 'desfeito: “valor errado”');
  assert.equal(weeklyPayoutVoidNote({ voidReason: 'valor errado' }), 'desfeito: “valor errado”');
  assert.equal(weeklyPayoutVoidNote({ voidedByName: '', voidReason: 'valor errado' }), 'desfeito: “valor errado”');
});
