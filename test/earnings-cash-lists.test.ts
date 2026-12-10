import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CASH_LIST_MAX_DAYS, CASH_LIST_PAGE_SIZE, cashListQuerySchema, type CashListQuery,
} from '../src/lib/earnings/cash-contract.ts';
import { addDays } from '../src/lib/earnings/weekly.ts';
import {
  CASH_LIST_MAX_WEEKS, CASH_SYNC_TTL_MS, cashListWeeks, clearCashSyncCache, readCashDeliveries, readCashReceipts, type CashRpc,
  type CashStaffDeps,
} from '../src/lib/server/earnings/cash-closing.ts';
import { cashStaffGet, type CashStaffHttp } from '../src/lib/server/earnings/cash-http.ts';
import type { WeeklyRouteDoc } from '../src/lib/server/earnings/weekly-source.ts';
import { EarningsError } from '../src/lib/server/earnings/transport.ts';

const BASE = 'https://rota.test';
const SCOPE = '30000000-0000-4000-8000-000000000001';
const DRIVER_ID = '10000000-0000-4000-8000-000000000002';
const RECEIPT_ID = '40000000-0000-4000-8000-000000000003';
const T0 = Date.parse('2026-12-10T15:00:00Z');
const START_DAY = '2026-12-07';
const TODAY = '2026-12-10';

// Uma entrega em dinheiro de Rafael (com conta) na terça de cada semana lida.
function routesFor(week: string): WeeklyRouteDoc[] {
  const tuesday = addDays(week, 1);
  return [{ id: 'RA-' + week, data: {
    status: 'completed', driverId: 'uid-a', driverInfo: { name: 'Rafael' }, plannedDate: tuesday, code: 'LNS-1',
    stops: [{ id: 's1', orderNumber: 'P-100', customerName: 'Ana Cliente', cidade: 'Goiânia', deliveryStatus: 'completed',
      completedAt: tuesday + 'T15:00:00.000Z', payments: [{ method: 'dinheiro', value: 45 }] }],
  } }];
}

// Retornos no formato das RPCs da Task 1 (Lunna).
const collections = {
  total: 3, counts: { open: 2, settled: 1, all: 3, partial: 1 }, openCents: 10550, settledCents: 8990, collectedCents: 25550, deliveries: 3, drivers: 1,
  rows: [
    { stopKey: 'RA|id:s3', driverId: DRIVER_ID, driverName: 'Rafael', routeDay: '2026-12-09', routeCode: 'LNS-1', orderNumber: 'P-103',
      customerName: 'Ana Cliente', deliveredAt: '2026-12-09T15:00:00+00:00', cents: 4500, coveredCents: 0, settledOn: null },
    { stopKey: 'RA|id:s2', driverId: DRIVER_ID, driverName: 'Rafael', routeDay: '2026-12-08', routeCode: 'LNS-1', orderNumber: 'P-102',
      customerName: 'Caio Cliente', deliveredAt: null, cents: 12060, coveredCents: 6010, settledOn: null },
    { stopKey: 'RA|id:s1', driverId: DRIVER_ID, driverName: 'Rafael', routeDay: '2026-12-07', routeCode: 'LNS-1', orderNumber: 'P-101',
      customerName: 'Bruna Cliente', deliveredAt: '2026-12-07T13:00:00+00:00', cents: 8990, coveredCents: 8990, settledOn: '2026-12-09' },
  ],
};
const receipts = {
  total: 2, activeCount: 1, activeCents: 15000, voidedCount: 1,
  rows: [
    { id: RECEIPT_ID, driverId: DRIVER_ID, driverName: 'Rafael', receivedOn: '2026-12-09', cents: 15000, note: 'balcão',
      createdByName: 'Gestora', createdAt: '2026-12-09T18:00:00+00:00', voidedAt: null, voidedByName: null, voidReason: null },
    { id: '40000000-0000-4000-8000-000000000004', driverId: DRIVER_ID, driverName: 'Rafael', receivedOn: '2026-12-08', cents: 500,
      note: null, createdByName: 'Gestora', createdAt: '2026-12-08T18:00:00+00:00', voidedAt: '2026-12-08T19:00:00+00:00',
      voidedByName: 'Sócia', voidReason: 'lançado em dobro' },
  ],
};

type Call = [string, Record<string, unknown>];
function fakeRpc(options: { startDay?: string; today?: string; errors?: Record<string, string> } = {}) {
  const calls: Call[] = [];
  const rpc: CashRpc = async <T>(name: string, body: Record<string, unknown>) => {
    calls.push([name, body]);
    const error = options.errors?.[name];
    if (error) return { errorCode: error } as T;
    if (name === 'rota_earnings_cash_overview') {
      return {
        enabled: true, startDay: options.startDay ?? START_DAY, today: options.today ?? TODAY, missingWeeks: [], recheckWeeks: [],
        receivedTodayCents: 0, receivedTodayCount: 0, drivers: [{ driverId: DRIVER_ID, name: 'Rafael' }],
      } as T;
    }
    if (name === 'rota_earnings_cash_sync') {
      const rows = body.p_rows as unknown[];
      return { status: 'ok', saved: rows.length, removed: 0, unlinked: [] } as T;
    }
    if (name === 'rota_earnings_cash_collections_list') return structuredClone(collections) as T;
    if (name === 'rota_earnings_cash_receipts_list') return structuredClone(receipts) as T;
    return { status: 'ok' } as T;
  };
  return {
    rpc, calls,
    names: () => calls.map(call => call[0]),
    syncs: () => calls.filter(call => call[0] === 'rota_earnings_cash_sync').map(call => call[1].p_week_start as string),
    list: (name: string) => calls.find(call => call[0] === name)?.[1],
  };
}

function staffDeps(clock: { t: number }, options: { fail?: () => boolean } = {}) {
  const reads: string[] = [];
  const logs: unknown[][] = [];
  const deps: CashStaffDeps = {
    scopeId: SCOPE,
    readRoutes: async week => {
      reads.push(week);
      if (options.fail?.()) throw new Error('firestore unavailable');
      return routesFor(week);
    },
    now: () => clock.t,
    log: (...args) => { logs.push(args); },
  };
  return { deps, reads, logs };
}

const query = (overrides: Partial<CashListQuery> = {}): CashListQuery => ({
  lista: 'entregas', de: START_DAY, ate: TODAY, situacao: 'todas', pagina: 1, ...overrides,
});

test('o contrato: 50 linhas por página, até 93 dias, e os padrões de situação e página', () => {
  assert.equal(CASH_LIST_PAGE_SIZE, 50);
  assert.equal(CASH_LIST_MAX_DAYS, 93);
  assert.equal(CASH_LIST_MAX_WEEKS, 14);
  const parsed = cashListQuerySchema.parse({ lista: 'recebimentos', de: '2026-12-07', ate: '2026-12-10' });
  assert.deepEqual(parsed, { lista: 'recebimentos', de: '2026-12-07', ate: '2026-12-10', situacao: 'todas', pagina: 1 });
  const full = cashListQuerySchema.parse({
    lista: 'entregas', de: '2026-12-07', ate: '2026-12-10', situacao: 'aberto', entregador: DRIVER_ID, busca: '  p-10  ', pagina: '3',
  });
  assert.deepEqual(full, {
    lista: 'entregas', de: '2026-12-07', ate: '2026-12-10', situacao: 'aberto', entregador: DRIVER_ID, busca: 'p-10', pagina: 3,
  });
  // Os demais parâmetros da URL não entram na consulta.
  assert.deepEqual(cashListQuerySchema.parse({ lista: 'entregas', de: '2026-12-07', ate: '2026-12-07', atualizar: '1' }),
    { lista: 'entregas', de: '2026-12-07', ate: '2026-12-07', situacao: 'todas', pagina: 1 });
});

test('o período é cortado na data de início e em hoje, nas duas listas', async () => {
  clearCashSyncCache();
  const fake = fakeRpc();
  const { deps } = staffDeps({ t: T0 });
  const page = await readCashDeliveries(fake.rpc, deps, query({ de: '2026-11-20', ate: '2026-12-31' }));
  assert.equal(fake.calls[0][0], 'rota_earnings_cash_overview');
  assert.equal(fake.list('rota_earnings_cash_collections_list')?.p_from, START_DAY);
  assert.equal(fake.list('rota_earnings_cash_collections_list')?.p_to, TODAY);
  assert.equal(page.from, START_DAY);
  assert.equal(page.to, TODAY);
  assert.equal(page.startDay, START_DAY);

  const other = fakeRpc();
  const receiptsPage = await readCashReceipts(other.rpc, deps, query({ lista: 'recebimentos', de: '2026-11-20', ate: '2026-12-31' }));
  assert.deepEqual(other.list('rota_earnings_cash_receipts_list'),
    { p_from: START_DAY, p_to: TODAY, p_driver_id: null, p_offset: 0, p_limit: 50 });
  assert.equal(receiptsPage.from, START_DAY);
  assert.equal(receiptsPage.to, TODAY);
  assert.equal(receiptsPage.startDay, START_DAY);

  // Dentro da janela, o período fica como veio.
  const inside = fakeRpc({ startDay: '2026-10-12' });
  const kept = await readCashReceipts(inside.rpc, deps, query({ lista: 'recebimentos', de: '2026-11-02', ate: '2026-11-08' }));
  assert.equal(kept.from, '2026-11-02');
  assert.equal(kept.to, '2026-11-08');
  assert.equal(kept.startDay, '2026-10-12');
});

test('período todo antes do início ou depois de hoje devolve a página vazia, sem ler o Firestore nem a lista', async () => {
  clearCashSyncCache();
  for (const [de, ate] of [['2026-11-01', '2026-11-30'], ['2026-12-11', '2026-12-20']]) {
    const fake = fakeRpc();
    const { deps, reads } = staffDeps({ t: T0 });
    const page = await readCashDeliveries(fake.rpc, deps, query({ de, ate }));
    assert.deepEqual(fake.names(), ['rota_earnings_cash_overview'], de);
    assert.deepEqual(reads, [], de);
    assert.deepEqual(page, {
      total: 0, counts: { open: 0, settled: 0, all: 0, partial: 0 }, openCents: 0, settledCents: 0, collectedCents: 0, deliveries: 0, drivers: 0, rows: [],
      page: 1, pageSize: 50, stale: false, from: de < START_DAY ? START_DAY : de, to: ate > TODAY ? TODAY : ate, startDay: START_DAY,
    });
    const other = fakeRpc();
    const empty = await readCashReceipts(other.rpc, deps, query({ lista: 'recebimentos', de, ate }));
    assert.deepEqual(other.names(), ['rota_earnings_cash_overview'], de);
    assert.deepEqual(empty, {
      total: 0, activeCount: 0, activeCents: 0, voidedCount: 0, rows: [],
      page: 1, pageSize: 50, stale: false, from: de < START_DAY ? START_DAY : de, to: ate > TODAY ? TODAY : ate, startDay: START_DAY,
    });
  }
});

test('período de 94 dias dá 400 earnings_cash_period_too_long antes de chamar a RPC; 93 dias passa', async () => {
  clearCashSyncCache();
  for (const read of [readCashDeliveries, readCashReceipts]) {
    const fake = fakeRpc({ startDay: '2026-08-01' });
    const { deps, reads } = staffDeps({ t: T0 });
    // 2026-09-07 a 2026-12-09: 94 dias contando os dois.
    await assert.rejects(read(fake.rpc, deps, query({ de: '2026-09-07', ate: '2026-12-09' })), { status: 400, code: 'earnings_cash_period_too_long' });
    assert.deepEqual(fake.calls, []);
    assert.deepEqual(reads, []);
    // Fim antes do início: pedido inválido, também sem RPC.
    await assert.rejects(read(fake.rpc, deps, query({ de: '2026-12-09', ate: '2026-12-08' })), { status: 400, code: 'earnings_invalid_cash_request' });
    assert.deepEqual(fake.calls, []);
    await read(fake.rpc, deps, query({ de: '2026-09-08', ate: '2026-12-09' }));
    assert.ok(fake.calls.length > 0);
  }

  const http = staffHttp();
  const response = await cashStaffGet(get('?lista=entregas&de=2026-09-07&ate=2026-12-09'), http.http);
  assert.equal(response.status, 400);
  assert.equal(await codeOf(response), 'earnings_cash_period_too_long');
  assert.deepEqual(http.calls, []);
});

test('entregas sincronizam as semanas do período (da mais nova, no máximo 14) e pedem a página com offset e limite de 50', async () => {
  clearCashSyncCache();
  const fake = fakeRpc();
  const { deps, reads } = staffDeps({ t: T0 });
  const page = await readCashDeliveries(fake.rpc, deps, query({ pagina: 3 }));
  assert.deepEqual(reads, ['2026-12-07']);
  assert.deepEqual(fake.names(), ['rota_earnings_cash_overview', 'rota_earnings_cash_sync', 'rota_earnings_cash_collections_list']);
  assert.deepEqual(fake.list('rota_earnings_cash_collections_list'), {
    p_from: START_DAY, p_to: TODAY, p_status: 'all', p_driver_id: null, p_search: null, p_offset: 100, p_limit: 50,
  });
  assert.deepEqual(page, { ...collections, page: 3, pageSize: 50, stale: false, from: START_DAY, to: TODAY, startDay: START_DAY });

  // 93 dias começando num domingo tocam 15 semanas: lê as 14 mais novas, da mais nova para a mais antiga.
  clearCashSyncCache();
  const long = fakeRpc({ startDay: '2026-08-01' });
  const longDeps = staffDeps({ t: T0 });
  await readCashDeliveries(long.rpc, longDeps.deps, query({ de: '2026-09-06', ate: '2026-12-07', entregador: DRIVER_ID, busca: 'p-10' }));
  const expected = Array.from({ length: 14 }, (_, index) => addDays('2026-12-07', -7 * index));
  assert.deepEqual(longDeps.reads, expected);
  assert.deepEqual(long.syncs(), expected);
  assert.equal(long.calls.at(-1)![0], 'rota_earnings_cash_collections_list');
  assert.deepEqual(long.calls.at(-1)![1], {
    p_from: '2026-09-06', p_to: '2026-12-07', p_status: 'all', p_driver_id: DRIVER_ID, p_search: 'p-10', p_offset: 0, p_limit: 50,
  });

  assert.deepEqual(cashListWeeks('2026-12-07', '2026-12-10'), ['2026-12-07']);
  assert.deepEqual(cashListWeeks('2026-11-29', '2026-12-08'), ['2026-12-07', '2026-11-30', '2026-11-23']);
  assert.equal(cashListWeeks('2026-09-06', '2026-12-07').length, 14);
});

test('entregas usam o cache de 60 s das semanas', async () => {
  clearCashSyncCache();
  const clock = { t: T0 };
  const fake = fakeRpc({ startDay: '2026-11-02' });
  const { deps, reads } = staffDeps(clock);
  await readCashDeliveries(fake.rpc, deps, query({ de: '2026-11-30', ate: TODAY }));
  assert.deepEqual(reads, ['2026-12-07', '2026-11-30']);
  clock.t = T0 + CASH_SYNC_TTL_MS - 1000;
  await readCashDeliveries(fake.rpc, deps, query({ de: '2026-11-23', ate: TODAY, pagina: 2 }));
  assert.deepEqual(reads, ['2026-12-07', '2026-11-30', '2026-11-23']);
});

test('recebimentos não sincronizam nem leem o Firestore', async () => {
  clearCashSyncCache();
  const fake = fakeRpc();
  const { deps, reads } = staffDeps({ t: T0 });
  const page = await readCashReceipts(fake.rpc, deps, query({ lista: 'recebimentos', entregador: DRIVER_ID, pagina: 2, situacao: 'aberto', busca: 'x' }));
  assert.deepEqual(reads, []);
  assert.deepEqual(fake.calls, [
    ['rota_earnings_cash_overview', {}],
    ['rota_earnings_cash_receipts_list', { p_from: START_DAY, p_to: TODAY, p_driver_id: DRIVER_ID, p_offset: 50, p_limit: 50 }],
  ]);
  assert.deepEqual(page, { ...receipts, page: 2, pageSize: 50, stale: false, from: START_DAY, to: TODAY, startDay: START_DAY });
});

test('situacao vira open, settled ou all', async () => {
  const cases: [CashListQuery['situacao'], string][] = [['aberto', 'open'], ['repassado', 'settled'], ['todas', 'all']];
  for (const [situacao, status] of cases) {
    clearCashSyncCache();
    const fake = fakeRpc();
    await readCashDeliveries(fake.rpc, staffDeps({ t: T0 }).deps, query({ situacao }));
    assert.equal(fake.list('rota_earnings_cash_collections_list')?.p_status, status, situacao);
  }
  clearCashSyncCache();
  const http = staffHttp();
  await cashStaffGet(get('?lista=entregas&de=2026-12-07&ate=2026-12-10'), http.http);
  assert.equal(http.calls.find(call => call[0] === 'rota_earnings_cash_collections_list')?.[1].p_status, 'all');
});

test('Firestore fora: a lista de entregas sai com stale e o log não leva dados de cliente', async () => {
  clearCashSyncCache();
  const fake = fakeRpc();
  const { deps, logs } = staffDeps({ t: T0 }, { fail: () => true });
  const page = await readCashDeliveries(fake.rpc, deps, query());
  assert.equal(page.stale, true);
  assert.deepEqual(page.rows, collections.rows);
  assert.equal(fake.calls.at(-1)![0], 'rota_earnings_cash_collections_list');
  assert.deepEqual(fake.syncs(), []);
  assert.ok(logs.length > 0 && logs.every(entry => entry[0] === 'earnings_cash_routes_failed'));
  const logged = JSON.stringify(logs);
  for (const secret of ['Ana Cliente', 'P-100', 'customerName']) assert.ok(!logged.includes(secret), secret);
});

test('acesso negado ou caixa pausado no sync das entregas derruba a lista', async () => {
  for (const [code, status] of [['platform_access_denied', 403], ['earnings_cash_paused', 404]] as const) {
    clearCashSyncCache();
    const fake = fakeRpc({ errors: { rota_earnings_cash_sync: code } });
    await assert.rejects(readCashDeliveries(fake.rpc, staffDeps({ t: T0 }).deps, query()), { status }, code);
    assert.ok(!fake.names().includes('rota_earnings_cash_collections_list'), code);
  }
});

type Actor = { role: string; scopeId: string };
function staffHttp(options: { enabled?: boolean; actorError?: EarningsError; errors?: Record<string, string> } = {}) {
  const fake = fakeRpc({ errors: options.errors });
  const actions: string[] = [];
  const { deps, reads } = staffDeps({ t: T0 });
  const http: CashStaffHttp<Actor> = {
    enabled: () => options.enabled ?? true,
    actor: async (_request, action) => {
      actions.push(action);
      if (options.actorError) throw options.actorError;
      return { role: 'gestor', scopeId: SCOPE };
    },
    rpc: () => fake.rpc,
    deps: () => deps,
  };
  return { http, actions, calls: fake.calls, reads };
}
const get = (search = '') => new Request(BASE + '/api/financeiro/caixa' + search);
const codeOf = async (response: Response) => ((await response.json()) as { code?: string }).code;

test('parâmetros inválidos dão 400 earnings_invalid_cash_request antes de chamar a RPC', async () => {
  const ok = 'de=2026-12-07&ate=2026-12-10';
  const searches = [
    '?lista=',
    '?lista=pedidos&' + ok,
    '?lista=entregas',
    '?lista=entregas&de=2026-12-07',
    '?lista=entregas&de=2026-02-30&ate=2026-03-01',
    '?lista=entregas&de=07/12/2026&ate=2026-12-10',
    '?lista=entregas&de=2026-12-10&ate=2026-12-07',
    '?lista=entregas&situacao=quitada&' + ok,
    '?lista=entregas&entregador=abc&' + ok,
    '?lista=entregas&busca=&' + ok,
    '?lista=entregas&busca=%20%20&' + ok,
    '?lista=entregas&busca=' + 'x'.repeat(101) + '&' + ok,
    '?lista=entregas&pagina=0&' + ok,
    '?lista=entregas&pagina=1.5&' + ok,
    '?lista=entregas&pagina=abc&' + ok,
    '?lista=entregas&pagina=-1&' + ok,
    '?lista=entregas&pagina=100001&' + ok,
    '?lista=recebimentos&de=2026-12-07&ate=amanha',
  ];
  for (const search of searches) {
    const { http, calls, reads, actions } = staffHttp();
    const response = await cashStaffGet(get(search), http);
    assert.equal(response.status, 400, search);
    assert.equal(await codeOf(response), 'earnings_invalid_cash_request', search);
    assert.deepEqual(calls, [], search);
    assert.deepEqual(reads, [], search);
    assert.deepEqual(actions, ['payment:read'], search);
  }
  assert.equal(cashListQuerySchema.safeParse({ lista: 'entregas', de: '2026-12-07', ate: '2026-12-10', busca: 'x'.repeat(100) }).success, true);
  assert.equal(cashListQuerySchema.safeParse({ lista: 'entregas', de: '2026-12-07', ate: '2026-12-10', pagina: '100000' }).success, true);
});

test('earnings_cash_paused dá 404, na visão lida antes ou na própria lista', async () => {
  for (const [rpc, search] of [
    ['rota_earnings_cash_overview', '?lista=entregas&de=2026-12-07&ate=2026-12-10'],
    ['rota_earnings_cash_overview', '?lista=recebimentos&de=2026-12-07&ate=2026-12-10'],
    ['rota_earnings_cash_collections_list', '?lista=entregas&de=2026-12-07&ate=2026-12-10'],
    ['rota_earnings_cash_receipts_list', '?lista=recebimentos&de=2026-12-07&ate=2026-12-10'],
  ]) {
    clearCashSyncCache();
    const { http } = staffHttp({ errors: { [rpc]: 'earnings_cash_paused' } });
    const response = await cashStaffGet(get(search), http);
    assert.equal(response.status, 404, rpc + search);
    assert.equal(await codeOf(response), 'earnings_cash_paused', rpc + search);
  }
  // Pedido que o banco recusa (earnings_invalid_cash_request) vira 400.
  clearCashSyncCache();
  const refused = staffHttp({ errors: { rota_earnings_cash_receipts_list: 'earnings_invalid_cash_request' } });
  const response = await cashStaffGet(get('?lista=recebimentos&de=2026-12-07&ate=2026-12-10'), refused.http);
  assert.equal(response.status, 400);
});

test('GET com lista: as páginas com a mesma autorização; sem lista, a visão de hoje como antes', async () => {
  clearCashSyncCache();
  const deliveries = staffHttp();
  const response = await cashStaffGet(get('?lista=entregas&de=2026-12-01&ate=2026-12-31&situacao=aberto&entregador=' + DRIVER_ID
    + '&busca=Ana&pagina=2'), deliveries.http);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store, private');
  assert.deepEqual(await response.json(), { ...collections, page: 2, pageSize: 50, stale: false, from: START_DAY, to: TODAY, startDay: START_DAY });
  assert.deepEqual(deliveries.actions, ['payment:read']);
  // Com lista, entregador é o filtro, não o detalhe da conta.
  assert.ok(!deliveries.calls.some(call => call[0] === 'rota_earnings_cash_driver_detail'));
  assert.deepEqual(deliveries.calls.at(-1), ['rota_earnings_cash_collections_list', {
    p_from: START_DAY, p_to: TODAY, p_status: 'open', p_driver_id: DRIVER_ID, p_search: 'Ana', p_offset: 50, p_limit: 50,
  }]);

  const receiptsHttp = staffHttp();
  const receiptsResponse = await cashStaffGet(get('?lista=recebimentos&de=2026-12-07&ate=2026-12-10'), receiptsHttp.http);
  assert.equal(receiptsResponse.status, 200);
  assert.deepEqual(await receiptsResponse.json(), { ...receipts, page: 1, pageSize: 50, stale: false, from: START_DAY, to: TODAY, startDay: START_DAY });
  assert.deepEqual(receiptsHttp.reads, []);

  clearCashSyncCache();
  const view = staffHttp();
  const overview = await cashStaffGet(get(), view.http);
  assert.equal(overview.status, 200);
  const body = await overview.json() as Record<string, unknown>;
  assert.equal(body.today, TODAY);
  assert.ok(Array.isArray(body.drivers));
  assert.deepEqual(view.calls.map(call => call[0]),
    ['rota_earnings_cash_overview', 'rota_earnings_cash_sync', 'rota_earnings_cash_sync', 'rota_earnings_cash_overview']);

  const off = staffHttp({ enabled: false });
  assert.equal((await cashStaffGet(get('?lista=entregas&de=2026-12-07&ate=2026-12-10'), off.http)).status, 404);
  assert.deepEqual(off.actions, []);
  const denied = staffHttp({ actorError: new EarningsError(403, 'staff_access_denied') });
  assert.equal((await cashStaffGet(get('?lista=entregas&de=2026-12-07&ate=2026-12-10'), denied.http)).status, 403);
  assert.deepEqual(denied.calls, []);
  assert.deepEqual(denied.reads, []);
});

test('a rota do Next continua ligando o GET do caixa com a autorização do financeiro', () => {
  const staffRoute = readFileSync('src/app/api/financeiro/caixa/route.ts', 'utf8');
  assert.match(staffRoute, /cashStaffGet\(request, cashStaffHttp\)/);
  assert.match(staffRoute, /maxDuration = 60/);
  const wiring = readFileSync('src/lib/server/earnings/cash-firestore.ts', 'utf8');
  assert.match(wiring, /requireStaffEarningsActor\(request, action, 'finance:cash'\)/);
});
