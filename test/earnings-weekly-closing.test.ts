import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeWeeklyStatement } from '../src/lib/earnings/weekly.ts';
import { weeklyCommandSchema, type WeeklyContext } from '../src/lib/earnings/weekly-contract.ts';
import { applyWeeklyOverrides, routeDayOf, weeklySourceFromRoutes, type WeeklyRouteDoc } from '../src/lib/server/earnings/weekly-source.ts';
import { applyWeeklyCommand, readDriverWeekly, readWeeklyWeek, type WeeklyDeps } from '../src/lib/server/earnings/weekly-closing.ts';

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
      { id: 's5', orderNumber: 'P4999', cidade: 'Goiânia', rua: 'Rua 9', cep: '74000-000', deliveryStatus: 'completed', unlinkedAt: '2026-11-24T10:00:00Z' },
    ],
  } },
  { id: 'route-draft', data: { status: 'draft', driverId: 'uid-rafael', plannedDate: tuesday, stops: [{ id: 'x', orderNumber: 'P1', deliveryStatus: 'completed' }] } },
  { id: 'route-other-week', data: { status: 'completed', driverId: 'uid-rafael', plannedDate: '2026-11-30', stops: [{ id: 'y', orderNumber: 'P2', deliveryStatus: 'completed' }] } },
];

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
function deps(ctx: WeeklyContext, calls: { name: string; body: Record<string, unknown> }[] = []): WeeklyDeps {
  return {
    readRoutes: async () => routes,
    rpc: async <T>(name: string, body: Record<string, unknown>) => {
      calls.push({ name, body });
      return (name === 'rota_earnings_weekly_context' ? ctx : { status: 'ok' }) as T;
    },
    measure: async () => ({ status: 'measured', distanceMeters: 2800, travelMode: 'TWO_WHEELER', geocodedCep: '74215060', cepDivergent: false, failure: null }),
  };
}

test('fonte: dia da rota em São Paulo, só rotas em operação da semana, sem paradas desvinculadas', () => {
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
  assert.deepEqual(calls[0], { name: 'rota_earnings_weekly_context', body: {
    p_week_start: '2026-11-23', p_source_uids: ['uid-rafael'],
    p_stop_keys: ['route-a|id:s1', 'route-a|id:s2', 'route-a|id:s3', 'route-a|id:s4'],
    p_address_keys: ['rua 10|75250000', 'rua go-2|74663520', 'rua t-30|74215060'],
  } });
  const driver = view.drivers[0];
  assert.equal(driver.frozen, false);
  assert.equal(driver.statement.totals.feesCents, 2200 + 1200);
  assert.equal(driver.statement.totals.pendingFees, 1);
  assert.equal(driver.statement.provisional, true);
  assert.equal(driver.statement.totals.advancesCents, 1000);
  assert.equal(view.missingDistances, 2);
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
  await applyWeeklyCommand(deps(context(), calls), 'gestor', command);
  const saved = calls.filter(call => call.name === 'rota_earnings_weekly_save_distance').map(call => call.body.p_address_key);
  assert.deepEqual(saved, ['rua 10|75250000', 'rua t-30|74215060']);
  assert.equal(calls.find(call => call.name === 'rota_earnings_weekly_save_distance')?.body.p_cep, '75250000');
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
  assert.deepEqual(await readDriverWeekly(rpc, null), { weeks: [], closing: null });
  await readDriverWeekly(rpc, '2026-11-23');
  assert.deepEqual(calls.map(call => call.body), [{ p_week_start: null }, { p_week_start: '2026-11-23' }]);
  await assert.rejects(readDriverWeekly(rpc, '2026-11-25'), /earnings_invalid_weekly_request/);
});
