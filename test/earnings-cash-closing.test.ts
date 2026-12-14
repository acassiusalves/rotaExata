import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CASH_RECEIVE_MAX_ITEMS, cashCommandSchema } from '../src/lib/earnings/cash-contract.ts';
import { addDays } from '../src/lib/earnings/weekly.ts';
import {
  cashError, cashOverviewWeeks, CASH_OVERVIEW_MAX_WEEKS, CASH_SYNC_TTL_MS, clearCashSyncCache, readCashDriverDetail, readCashOverview, readCashReceiptsPage,
  readDriverCash, receiveCash, syncCashWeeks, voidCashReceipt, type CashDriverDeps, type CashRpc, type CashStaffDeps,
} from '../src/lib/server/earnings/cash-closing.ts';
import { CASH_BODY_LIMIT, cashDriverGet, cashStaffGet, cashStaffPost, type CashStaffHttp } from '../src/lib/server/earnings/cash-http.ts';
import type { WeeklyRouteDoc } from '../src/lib/server/earnings/weekly-source.ts';
import { EarningsError } from '../src/lib/server/earnings/transport.ts';
import { requireStaffActor, type StaffAuthority } from '../src/lib/server/staff/actor.ts';
import { financeOperationOf } from '../src/lib/server/staff/finance-authority.ts';
import { defaultStaffPolicy, staffOperationAllowed, staffPathAllowed } from '../src/lib/staff/access.ts';

const BASE = 'https://rota.test';
const SCOPE = '30000000-0000-4000-8000-000000000001';
const DRIVER_ID = '10000000-0000-4000-8000-000000000002';
const RECEIPT_ID = '40000000-0000-4000-8000-000000000003';
const REQUEST_ID = '50000000-0000-4000-8000-000000000004';
const T0 = Date.parse('2026-12-10T15:00:00Z');
const LINKED = new Set(['uid-a']);
const ROW_KEYS = ['cents', 'customerName', 'deliveredAt', 'orderNumber', 'routeCode', 'routeDay', 'routeId', 'sourceUid', 'stopKey'];

// Rotas da semana: Rafael (uid-a, com conta) e Xavier (uid-x, sem conta), cada um com uma entrega em dinheiro na terça.
function routesFor(week: string, extra: WeeklyRouteDoc[] = []): WeeklyRouteDoc[] {
  const tuesday = addDays(week, 1);
  return [
    { id: 'RA-' + week, data: {
      status: 'completed', driverId: 'uid-a', driverInfo: { name: 'Rafael' }, plannedDate: tuesday, code: 'LNS-1',
      stops: [
        { id: 's1', orderNumber: 'P-100', customerName: 'Ana Cliente', cidade: 'Goiânia', deliveryStatus: 'completed',
          completedAt: tuesday + 'T15:00:00.000Z', payments: [{ method: 'dinheiro', value: 45 }] },
        { id: 's2', orderNumber: 'P-101', customerName: 'Caio Cliente', cidade: 'Goiânia', deliveryStatus: 'completed',
          payments: [{ method: 'pix', value: 30 }] },
      ],
    } },
    { id: 'RX-' + week, data: {
      status: 'completed', driverId: 'uid-x', driverInfo: { name: 'Xavier' }, plannedDate: tuesday, code: 'LNS-2',
      stops: [{ id: 's1', orderNumber: 'P-200', customerName: 'Bruna Cliente', cidade: 'Goiânia', deliveryStatus: 'completed',
        payments: [{ method: 'dinheiro', value: 15 }] }],
    } },
    ...extra,
  ];
}

type Call = [string, Record<string, unknown>];
const overviewOf = (missingWeeks: string[], drivers: unknown[] = [], recheckWeeks: string[] = []) => ({
  enabled: true, startDay: '2026-10-12', today: '2026-12-10', missingWeeks, recheckWeeks, receivedTodayCents: 0, receivedTodayCount: 0, drivers,
});
const ledger = {
  pendingCents: 4500, collectedCents: 4500, receivedCents: 0, openCents: 4500, creditCents: 0,
  collections: [{ stopKey: 'RA|id:s1', routeDay: '2026-12-08', routeCode: 'LNS-1', orderNumber: 'P-100', customerName: 'Ana Cliente',
    deliveredAt: '2026-12-08T15:00:00+00:00', cents: 4500, coveredCents: 0, settledOn: null }],
  receipts: [{ receivedOn: '2026-12-01', cents: 1000, note: 'interna', createdByName: 'Gestora' }],
};

function fakeRpc(options: {
  missingWeeks?: string[]; recheckWeeks?: string[]; firstDrivers?: unknown[]; errors?: Record<string, string>;
  // Erro do sync de uma semana: código do banco ({ errorCode }) ou falha da chamada (throw).
  syncError?: (week: string) => string | Error | undefined;
} = {}) {
  const calls: Call[] = [];
  let overviews = 0;
  const rpc: CashRpc = async <T>(name: string, body: Record<string, unknown>) => {
    calls.push([name, body]);
    const error = options.errors?.[name];
    if (error) return { errorCode: error } as T;
    if (name === 'rota_earnings_cash_overview') {
      overviews++;
      return overviewOf(options.missingWeeks ?? [], overviews % 2 === 0 ? [{ driverId: DRIVER_ID, name: 'Rafael' }] : options.firstDrivers ?? [],
        options.recheckWeeks ?? []) as T;
    }
    if (name === 'rota_earnings_cash_sync') {
      const failure = options.syncError?.(body.p_week_start as string);
      if (failure instanceof Error) throw failure;
      if (failure) return { errorCode: failure } as T;
      // O banco devolve as linhas de uid sem conta, agrupadas por uid (sem nome).
      const rows = body.p_rows as { sourceUid: string; cents: number }[];
      const unlinked = new Map<string, { sourceUid: string; count: number; cents: number }>();
      for (const row of rows) {
        if (LINKED.has(row.sourceUid)) continue;
        const entry = unlinked.get(row.sourceUid) ?? { sourceUid: row.sourceUid, count: 0, cents: 0 };
        entry.count++;
        entry.cents += row.cents;
        unlinked.set(row.sourceUid, entry);
      }
      return { status: 'ok', saved: rows.length, removed: 0, unlinked: [...unlinked.values()] } as T;
    }
    if (name === 'rota_earnings_cash_driver_read' || name === 'rota_earnings_cash_assist_read') return structuredClone(ledger) as T;
    if (name === 'rota_earnings_cash_receive') return { status: 'ok', receiptId: RECEIPT_ID } as T;
    return { status: 'ok' } as T;
  };
  return { rpc, calls, syncs: () => calls.filter(call => call[0] === 'rota_earnings_cash_sync') };
}

function staffDeps(clock: { t: number }, options: { fail?: (week: string) => boolean } = {}) {
  const reads: string[] = [];
  const logs: unknown[][] = [];
  const deps: CashStaffDeps = {
    scopeId: SCOPE,
    readRoutes: async week => {
      reads.push(week);
      if (options.fail?.(week)) throw new Error('firestore unavailable');
      return routesFor(week);
    },
    now: () => clock.t,
    log: (...args) => { logs.push(args); },
  };
  return { deps, reads, logs };
}

test('a visão sincroniza, nesta ordem e sem repetir, a semana atual, a anterior e as 6 primeiras semanas faltando', async () => {
  clearCashSyncCache();
  const missing = ['2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07'];
  const { rpc, calls, syncs } = fakeRpc({ missingWeeks: missing });
  const { deps, reads } = staffDeps({ t: T0 });
  const view = await readCashOverview(rpc, deps, { force: false });
  const expected = ['2026-12-07', '2026-11-30', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16'];
  assert.deepEqual(reads, expected);
  assert.deepEqual(syncs().map(call => call[1].p_week_start), expected);
  assert.ok(syncs().every(call => call[1].p_source_uids === null));
  assert.equal(calls[0][0], 'rota_earnings_cash_overview');
  assert.equal(calls.at(-1)![0], 'rota_earnings_cash_overview');
  // Devolve a segunda leitura da visão, depois das sincronizações.
  assert.deepEqual(view.drivers, [{ driverId: DRIVER_ID, name: 'Rafael' }]);
  assert.deepEqual(view.recheckWeeks, []);
  assert.equal(view.stale, false);
  assert.equal(view.updatedAt, new Date(T0).toISOString());

  assert.deepEqual(cashOverviewWeeks('2026-12-07', { missingWeeks: ['2026-11-30', '2026-12-07'] }, false), ['2026-12-07', '2026-11-30']);
  assert.deepEqual(cashOverviewWeeks('2026-12-07', { missingWeeks: ['2026-12-01', 'x', '2026-12-14'] }, false), ['2026-12-07', '2026-11-30']);
  assert.deepEqual(cashOverviewWeeks('2026-12-07', {}, true), ['2026-12-07', '2026-11-30']);
});

test('as semanas a reler (entregador sem conta) vêm depois das faltando, da mais nova para a mais antiga, e o aviso soma todas', async () => {
  clearCashSyncCache();
  const { rpc } = fakeRpc({ missingWeeks: ['2026-11-02'], recheckWeeks: ['2026-10-26', '2026-11-30', '2026-11-16', '2026-12-14', 'x'] });
  const { deps, reads } = staffDeps({ t: T0 });
  const view = await readCashOverview(rpc, deps, { force: false });
  assert.deepEqual(reads, ['2026-12-07', '2026-11-30', '2026-11-02', '2026-11-16', '2026-10-26']);
  // Xavier (sem conta) tem uma entrega de R$ 15,00 em cada semana lida: o aviso não some com a semana antiga.
  assert.deepEqual(view.unlinked, [{ sourceUid: 'uid-x', name: 'Xavier', count: 5, cents: 7500 }]);
  assert.deepEqual(view.recheckWeeks, ['2026-10-26', '2026-11-30', '2026-11-16', '2026-12-14', 'x']);
  assert.deepEqual(cashOverviewWeeks('2026-12-07', { missingWeeks: ['2026-11-16'], recheckWeeks: ['2026-11-16', '2026-12-07', '2026-11-09'] }, false),
    ['2026-12-07', '2026-11-30', '2026-11-16', '2026-11-09']);
});

test('no Atualizar, também as semanas desde a do pendente mais antigo até a atual menos 14 dias, da mais antiga para a mais nova', async () => {
  clearCashSyncCache();
  const drivers = [
    { driverId: DRIVER_ID, oldestPendingDay: '2026-11-20' }, { driverId: 'b', oldestPendingDay: null },
    { driverId: 'c', oldestPendingDay: '2026-11-04' }, { driverId: 'd', oldestPendingDay: 'ontem' },
  ];
  const plain = fakeRpc({ firstDrivers: drivers });
  const opened = staffDeps({ t: T0 });
  await readCashOverview(plain.rpc, opened.deps, { force: false });
  assert.deepEqual(opened.reads, ['2026-12-07', '2026-11-30']);

  clearCashSyncCache();
  const forced = fakeRpc({ firstDrivers: drivers });
  const refreshed = staffDeps({ t: T0 });
  await readCashOverview(forced.rpc, refreshed.deps, { force: true });
  assert.deepEqual(refreshed.reads, ['2026-12-07', '2026-11-30', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23']);

  assert.deepEqual(cashOverviewWeeks('2026-12-07', { drivers: [{ oldestPendingDay: '2026-11-24' }] }, true), ['2026-12-07', '2026-11-30', '2026-11-23']);
  assert.deepEqual(cashOverviewWeeks('2026-12-07', { drivers: [{ oldestPendingDay: '2026-12-01' }] }, true), ['2026-12-07', '2026-11-30']);
  assert.deepEqual(cashOverviewWeeks('2026-12-07', { missingWeeks: ['2026-11-09'], recheckWeeks: ['2026-11-16'], drivers: [{ oldestPendingDay: '2026-11-04' }] }, true),
    ['2026-12-07', '2026-11-30', '2026-11-09', '2026-11-16', '2026-11-02', '2026-11-23']);
});

test('cada abertura lê no máximo 10 semanas, na ordem de prioridade', async () => {
  clearCashSyncCache();
  assert.equal(CASH_OVERVIEW_MAX_WEEKS, 10);
  const missing = ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'];
  const { rpc, syncs } = fakeRpc({
    missingWeeks: missing, recheckWeeks: ['2026-11-23', '2026-11-16', '2026-09-28'], firstDrivers: [{ driverId: DRIVER_ID, oldestPendingDay: '2026-09-01' }],
  });
  const { deps, reads } = staffDeps({ t: T0 });
  await readCashOverview(rpc, deps, { force: true });
  const expected = ['2026-12-07', '2026-11-30', '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-23', '2026-11-16'];
  assert.deepEqual(reads, expected);
  assert.equal(syncs().length, 10);
  // Sem semanas faltando, a sobra vai para as semanas a reler e depois para as do Atualizar.
  assert.deepEqual(cashOverviewWeeks('2026-12-07', { recheckWeeks: ['2026-09-28'], drivers: [{ oldestPendingDay: '2026-09-01' }] }, true),
    ['2026-12-07', '2026-11-30', '2026-09-28', '2026-08-31', '2026-09-07', '2026-09-14', '2026-09-21', '2026-10-05', '2026-10-12', '2026-10-19']);
});

test('as linhas mandadas ao banco usam as chaves camelCase, sem o nome do entregador', async () => {
  clearCashSyncCache();
  const { rpc, syncs } = fakeRpc();
  const { deps } = staffDeps({ t: T0 });
  await syncCashWeeks(rpc, deps, ['2026-12-07'], false);
  const rows = syncs()[0][1].p_rows as Record<string, unknown>[];
  assert.equal(rows.length, 2);
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ROW_KEYS);
  assert.deepEqual(rows.find(row => row.sourceUid === 'uid-a'), {
    sourceUid: 'uid-a', stopKey: 'RA-2026-12-07|id:s1', routeId: 'RA-2026-12-07', routeCode: 'LNS-1', routeDay: '2026-12-08',
    orderNumber: 'P-100', customerName: 'Ana Cliente', deliveredAt: '2026-12-08T15:00:00.000Z', cents: 4500,
  });
});

test('uma segunda chamada em menos de 60 s não lê o Firestore de novo; com force lê', async () => {
  clearCashSyncCache();
  const clock = { t: T0 };
  const { rpc, syncs } = fakeRpc();
  const { deps, reads } = staffDeps(clock);
  await readCashOverview(rpc, deps, { force: false });
  assert.deepEqual(reads, ['2026-12-07', '2026-11-30']);
  clock.t = T0 + CASH_SYNC_TTL_MS - 1000;
  const cached = await readCashOverview(rpc, deps, { force: false });
  assert.deepEqual(reads, ['2026-12-07', '2026-11-30']);
  assert.equal(syncs().length, 2);
  assert.equal(cached.updatedAt, new Date(T0).toISOString());
  assert.deepEqual(cached.unlinked, [{ sourceUid: 'uid-x', name: 'Xavier', count: 2, cents: 3000 }]);

  await readCashOverview(rpc, deps, { force: true });
  assert.deepEqual(reads, ['2026-12-07', '2026-11-30', '2026-12-07', '2026-11-30']);
  assert.equal(syncs().length, 4);

  clock.t = T0 + 3 * CASH_SYNC_TTL_MS;
  await readCashOverview(rpc, deps, { force: false });
  assert.equal(reads.length, 6);
});

test('o cache é por escopo e semana', async () => {
  clearCashSyncCache();
  const { rpc } = fakeRpc();
  const first = staffDeps({ t: T0 });
  await syncCashWeeks(rpc, first.deps, ['2026-12-07'], false);
  const other = staffDeps({ t: T0 });
  await syncCashWeeks(rpc, { ...other.deps, scopeId: '30000000-0000-4000-8000-000000000009' }, ['2026-12-07'], false);
  await syncCashWeeks(rpc, other.deps, ['2026-12-07', '2026-11-30'], false);
  assert.deepEqual(other.reads, ['2026-12-07', '2026-11-30']);
});

test('unlinked soma por uid as linhas devolvidas pelas sincronizações e leva o nome das linhas mandadas', async () => {
  clearCashSyncCache();
  const { rpc } = fakeRpc();
  const deps: CashStaffDeps = {
    scopeId: SCOPE, now: () => T0,
    readRoutes: async week => routesFor(week, week === '2026-12-07' ? [{ id: 'RZ', data: {
      status: 'completed', driverId: 'uid-z', driverInfo: { name: 'Zeca' }, plannedDate: '2026-12-09',
      stops: [{ id: 'z1', deliveryStatus: 'completed', payments: [{ method: 'dinheiro', value: 7.5 }] }],
    } }] : []),
  };
  const result = await syncCashWeeks(rpc, deps, ['2026-11-30', '2026-12-07'], false);
  assert.deepEqual(result.unlinked, [
    { sourceUid: 'uid-x', name: 'Xavier', count: 2, cents: 3000 },
    { sourceUid: 'uid-z', name: 'Zeca', count: 1, cents: 750 },
  ]);
  assert.equal(result.stale, false);
});

test('unlinked leva o nome da semana mais recente, mesmo lendo a semana atual primeiro', async () => {
  clearCashSyncCache();
  const { rpc } = fakeRpc();
  const deps: CashStaffDeps = {
    scopeId: SCOPE, now: () => T0,
    readRoutes: async week => routesFor(week).map(route => route.id.startsWith('RX-') && week === '2026-11-30'
      ? { ...route, data: { ...route.data, driverInfo: { name: 'Xavier Antigo' } } } : route),
  };
  const result = await syncCashWeeks(rpc, deps, ['2026-12-07', '2026-11-30'], false);
  assert.deepEqual(result.unlinked, [{ sourceUid: 'uid-x', name: 'Xavier', count: 2, cents: 3000 }]);
});

test('se o Firestore falhar, devolve a cópia guardada com stale e grava o log sem dados de cliente', async () => {
  clearCashSyncCache();
  const clock = { t: T0 };
  const { rpc, syncs } = fakeRpc();
  let failing = false;
  const { deps, logs } = staffDeps(clock, { fail: () => failing });
  await readCashOverview(rpc, deps, { force: false });
  failing = true;
  clock.t = T0 + 2 * CASH_SYNC_TTL_MS;
  const view = await readCashOverview(rpc, deps, { force: false });
  assert.equal(view.stale, true);
  assert.equal(syncs().length, 2);
  assert.deepEqual(view.drivers, [{ driverId: DRIVER_ID, name: 'Rafael' }]);
  // A última cópia conhecida: o aviso dos entregadores sem conta e a hora em que ela foi lida.
  assert.deepEqual(view.unlinked, [{ sourceUid: 'uid-x', name: 'Xavier', count: 2, cents: 3000 }]);
  assert.equal(view.updatedAt, new Date(T0).toISOString());
  assert.equal(logs.length, 2);
  assert.ok(logs.every(entry => entry[0] === 'earnings_cash_routes_failed'));
  const logged = JSON.stringify(logs);
  for (const secret of ['Ana Cliente', 'Bruna Cliente', 'customerName', 'P-100', 'P-200']) assert.ok(!logged.includes(secret), secret);

  clearCashSyncCache();
  const cold = staffDeps({ t: T0 }, { fail: () => true });
  const empty = await readCashOverview(fakeRpc().rpc, cold.deps, { force: false });
  assert.equal(empty.stale, true);
  assert.equal(empty.updatedAt, null);
  assert.deepEqual(empty.unlinked, []);
});

test('erro do sync de uma semana não derruba a visão: log só com a semana e o código, stale e a conta lida', async () => {
  clearCashSyncCache();
  const clock = { t: T0 };
  let failWeek: string | null = null;
  const { rpc, calls } = fakeRpc({ syncError: week => (week === failWeek ? 'earnings_invalid_cash_request' : undefined) });
  const { deps, logs } = staffDeps(clock);
  await readCashOverview(rpc, deps, { force: false });
  failWeek = '2026-11-30';
  clock.t = T0 + 2 * CASH_SYNC_TTL_MS;
  const view = await readCashOverview(rpc, deps, { force: false });
  assert.equal(view.stale, true);
  assert.equal(calls.at(-1)![0], 'rota_earnings_cash_overview');
  assert.deepEqual(view.drivers, [{ driverId: DRIVER_ID, name: 'Rafael' }]);
  // A semana que falhou usa a última cópia; a atual foi lida agora.
  assert.deepEqual(view.unlinked, [{ sourceUid: 'uid-x', name: 'Xavier', count: 2, cents: 3000 }]);
  assert.equal(view.updatedAt, new Date(T0).toISOString());
  assert.deepEqual(logs, [['earnings_cash_sync_failed', { weekStart: '2026-11-30', code: 'earnings_invalid_cash_request' }]]);

  // Falha da chamada (rede): também stale, com código genérico e sem a mensagem do erro.
  clearCashSyncCache();
  const thrown = fakeRpc({ syncError: week => (week === '2026-12-07' ? new Error('fetch failed Ana Cliente P-100') : undefined) });
  const cold = staffDeps({ t: T0 });
  const coldView = await readCashOverview(thrown.rpc, cold.deps, { force: false });
  assert.equal(coldView.stale, true);
  assert.deepEqual(cold.logs, [['earnings_cash_sync_failed', { weekStart: '2026-12-07', code: 'unknown' }]]);
  assert.deepEqual(coldView.unlinked, [{ sourceUid: 'uid-x', name: 'Xavier', count: 1, cents: 1500 }]);
});

test('erro de acesso ou caixa pausado no sync da visão ainda responde com o erro', async () => {
  const cases: [string, number, string][] = [
    ['platform_access_denied', 403, 'earnings_access_denied'], ['platform_session_revoked', 401, 'earnings_unauthorized'],
    ['earnings_cash_paused', 404, 'earnings_cash_paused'], ['earnings_weekly_paused', 404, 'earnings_cash_paused'],
  ];
  for (const [code, status, mapped] of cases) {
    clearCashSyncCache();
    const { rpc } = fakeRpc({ syncError: () => code });
    const { deps, logs } = staffDeps({ t: T0 });
    await assert.rejects(readCashOverview(rpc, deps, { force: false }), { status, code: mapped }, code);
    assert.deepEqual(logs, [], code);
  }
});

test('caixa desligado no banco responde antes de ler o Firestore', async () => {
  clearCashSyncCache();
  for (const code of ['earnings_cash_paused', 'earnings_weekly_paused']) {
    const { rpc, calls } = fakeRpc({ errors: { rota_earnings_cash_overview: code } });
    const { deps, reads } = staffDeps({ t: T0 });
    await assert.rejects(readCashOverview(rpc, deps, { force: false }), { status: 404, code: 'earnings_cash_paused' });
    assert.deepEqual(reads, []);
    assert.equal(calls.length, 1);
  }
});

function driverDeps(clock: { t: number }, options: { fail?: boolean } = {}) {
  const reads: string[] = [];
  const logs: unknown[][] = [];
  const deps: CashDriverDeps = {
    // A leitura falsa ignora o filtro de entregador: devolve também a rota de outro.
    readDriverRoutes: async (uid, week) => {
      reads.push(uid + '|' + week);
      if (options.fail) throw new Error('firestore unavailable');
      return routesFor(week);
    },
    now: () => clock.t,
    log: (...args) => { logs.push(args); },
  };
  return { deps, reads, logs };
}

test('o caixa do entregador só envia linhas do próprio sourceUid, das duas semanas, e lê pela RPC dele', async () => {
  clearCashSyncCache();
  const { rpc, calls, syncs } = fakeRpc();
  const { deps, reads } = driverDeps({ t: T0 });
  const cash = await readDriverCash(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.deepEqual(reads, ['uid-a|2026-11-30', 'uid-a|2026-12-07']);
  assert.deepEqual(syncs().map(call => call[1].p_week_start), ['2026-11-30', '2026-12-07']);
  for (const [, body] of syncs()) {
    assert.deepEqual(body.p_source_uids, ['uid-a']);
    const rows = body.p_rows as { sourceUid: string }[];
    assert.equal(rows.length, 1);
    assert.ok(rows.every(row => row.sourceUid === 'uid-a'));
  }
  assert.deepEqual(calls.at(-1), ['rota_earnings_cash_driver_read', {}]);
  assert.equal(cash.stale, false);
  assert.equal(cash.pendingCents, 4500);
  // O app do entregador recebe o em aberto e o crédito, ainda sem nomes nem observação.
  assert.equal(cash.openCents, 4500);
  assert.equal(cash.creditCents, 0);
  // Nada da observação nem de quem confirmou chega ao entregador, mesmo se o banco mandar.
  assert.deepEqual(cash.receipts, [{ receivedOn: '2026-12-01', cents: 1000 }]);
  assert.ok(!JSON.stringify(cash).includes('interna'));

  // Segunda abertura em menos de 60 s: não lê o Firestore nem sincroniza de novo, mas lê a conta.
  await readDriverCash(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.equal(reads.length, 2);
  assert.equal(syncs().length, 2);
  assert.equal(calls.filter(call => call[0] === 'rota_earnings_cash_driver_read').length, 2);
});

test('conta sem openCents e creditCents (banco antigo): o pendente positivo fica em aberto e o negativo vira crédito', async () => {
  clearCashSyncCache();
  const { deps } = driverDeps({ t: T0 });
  for (const [pendingCents, openCents, creditCents] of [[11690, 11690, 0], [-700, 0, 700], [0, 0, 0]]) {
    const { openCents: _o, creditCents: _c, ...legacy } = { ...structuredClone(ledger), pendingCents };
    const rpc: CashRpc = async <T>(name: string) => (name === 'rota_earnings_cash_driver_read' ? legacy : { status: 'ok' }) as T;
    const cash = await readDriverCash(rpc, deps, { sourceUid: null, assist: false });
    assert.deepEqual([cash.pendingCents, cash.openCents, cash.creditCents], [pendingCents, openCents, creditCents], String(pendingCents));
  }
  // Com os campos, valem os do banco (mesmo com o pendente dizendo outra coisa).
  const rpc: CashRpc = async <T>() => ({ ...structuredClone(ledger), pendingCents: 10290, openCents: 10990, creditCents: 700 }) as T;
  const cash = await readDriverCash(rpc, deps, { sourceUid: null, assist: false });
  assert.deepEqual([cash.openCents, cash.creditCents], [10990, 700]);
});

test('modo operador lê pela RPC do operador; Firestore fora devolve a conta guardada com stale', async () => {
  clearCashSyncCache();
  const { rpc, calls, syncs } = fakeRpc();
  const { deps, logs } = driverDeps({ t: T0 }, { fail: true });
  const cash = await readDriverCash(rpc, deps, { sourceUid: 'uid-a', assist: true });
  assert.equal(cash.stale, true);
  assert.equal(syncs().length, 0);
  assert.deepEqual(calls, [['rota_earnings_cash_assist_read', { p_source_uid: 'uid-a' }]]);
  assert.ok(logs.length > 0 && logs.every(entry => entry[0] === 'earnings_cash_routes_failed'));
  assert.ok(!JSON.stringify(logs).includes('Ana Cliente'));
});

test('no app do entregador, erro do sync vira stale e a conta ainda é lida; acesso e pausa derrubam', async () => {
  clearCashSyncCache();
  const { rpc, calls, syncs } = fakeRpc({ syncError: week => (week === '2026-11-30' ? 'earnings_invalid_cash_request' : undefined) });
  const { deps, logs } = driverDeps({ t: T0 });
  const cash = await readDriverCash(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.equal(cash.stale, true);
  assert.equal(cash.pendingCents, 4500);
  assert.deepEqual(calls.at(-1), ['rota_earnings_cash_driver_read', {}]);
  assert.deepEqual(logs, [['earnings_cash_sync_failed', { weekStart: '2026-11-30', code: 'earnings_invalid_cash_request' }]]);
  // A semana que falhou não entra no cache: a próxima abertura tenta de novo.
  await readDriverCash(rpc, deps, { sourceUid: 'uid-a', assist: false });
  assert.deepEqual(syncs().map(call => call[1].p_week_start), ['2026-11-30', '2026-12-07', '2026-11-30']);

  const cases: [string, number][] = [['platform_access_denied', 403], ['platform_session_revoked', 401], ['earnings_cash_paused', 404]];
  for (const [code, status] of cases) {
    clearCashSyncCache();
    const denied = fakeRpc({ syncError: () => code });
    const reader = driverDeps({ t: T0 });
    await assert.rejects(readDriverCash(denied.rpc, reader.deps, { sourceUid: 'uid-a', assist: true }), { status }, code);
    assert.deepEqual(reader.logs, [], code);
  }
});

test('erros do banco viram os status do caixa', () => {
  const cases: [string, number, string][] = [
    ['earnings_cash_pending_changed', 409, 'earnings_cash_pending_changed'],
    ['earnings_cash_request_conflict', 409, 'earnings_cash_request_conflict'],
    ['earnings_cash_driver_not_found', 404, 'earnings_cash_driver_not_found'],
    ['earnings_cash_receipt_not_found', 404, 'earnings_cash_receipt_not_found'],
    ['earnings_invalid_cash_request', 400, 'earnings_invalid_cash_request'],
    ['earnings_invalid_cash_date', 400, 'earnings_invalid_cash_date'],
    // O recebimento por valor saiu: o código antigo não tem mais status próprio.
    ['earnings_cash_amount_too_high', 503, 'earnings_unavailable'],
    ['earnings_cash_paused', 404, 'earnings_cash_paused'],
    ['earnings_weekly_paused', 404, 'earnings_cash_paused'],
    ['platform_access_denied', 403, 'earnings_access_denied'],
    ['platform_session_revoked', 401, 'earnings_unauthorized'],
    ['platform_directory_unavailable', 503, 'earnings_unavailable'],
    ['algo_novo', 503, 'earnings_unavailable'],
  ];
  for (const [code, status, mapped] of cases) {
    const error = cashError(code);
    assert.ok(error instanceof EarningsError);
    assert.equal(error.status, status, code);
    assert.equal(error.code, mapped, code);
  }
});

test('detalhe, recebimento e desfazer chamam as RPCs com os parâmetros do banco', async () => {
  const { rpc, calls } = fakeRpc();
  await readCashDriverDetail(rpc, DRIVER_ID);
  await assert.rejects(readCashDriverDetail(rpc, 'nao-e-uuid'), { status: 400, code: 'earnings_invalid_cash_request' });
  const received = await receiveCash(rpc, {
    kind: 'receive', driverId: DRIVER_ID, items: [{ stopKey: 'RA|id:s1', dueCents: 4500, cents: 4500, method: 'dinheiro' }, { stopKey: 'RA|id:s2', dueCents: 700, cents: 700, method: 'dinheiro' }],
    receivedOn: '2026-12-10', requestId: REQUEST_ID,
  });
  assert.deepEqual(received, { status: 'ok', receiptId: RECEIPT_ID });
  await voidCashReceipt(rpc, { kind: 'void', receiptId: RECEIPT_ID, reason: 'valor errado' });
  assert.deepEqual(calls, [
    ['rota_earnings_cash_driver_detail', { p_driver_id: DRIVER_ID }],
    ['rota_earnings_cash_receive', {
      p_driver_id: DRIVER_ID, p_items: [{ stopKey: 'RA|id:s1', dueCents: 4500, cents: 4500, method: 'dinheiro' }, { stopKey: 'RA|id:s2', dueCents: 700, cents: 700, method: 'dinheiro' }],
      p_received_on: '2026-12-10', p_note: null, p_request_id: REQUEST_ID,
    }],
    ['rota_earnings_cash_void_receipt', { p_receipt_id: RECEIPT_ID, p_reason: 'valor errado' }],
  ]);
});

type Actor = { role: string; scopeId: string };
function staffHttp(options: { enabled?: boolean; role?: string; actorError?: EarningsError; errors?: Record<string, string> } = {}) {
  const fake = fakeRpc({ errors: options.errors });
  const actions: string[] = [];
  const { deps, reads } = staffDeps({ t: T0 });
  const http: CashStaffHttp<Actor> = {
    enabled: () => options.enabled ?? true,
    actor: async (_request, action) => {
      actions.push(action);
      if (options.actorError) throw options.actorError;
      return { role: options.role ?? 'gestor', scopeId: SCOPE };
    },
    rpc: () => fake.rpc,
    deps: () => deps,
  };
  return { http, actions, calls: fake.calls, reads };
}
const post = (body: unknown) => new Request(BASE + '/api/financeiro/caixa', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body),
});
const get = (query = '') => new Request(BASE + '/api/financeiro/caixa' + query);
const receive = {
  kind: 'receive', driverId: DRIVER_ID, items: [{ stopKey: 'RA|id:s1', dueCents: 4500, cents: 4500, method: 'dinheiro' }, { stopKey: 'RA|id:s2', dueCents: 700, cents: 700, method: 'dinheiro' }],
  receivedOn: '2026-12-10', note: 'pagou no balcão', requestId: REQUEST_ID,
};
const manyItems = (count: number) => Array.from({ length: count }, (_, index) => ({ stopKey: 'RA|id:s' + index, dueCents: 100, cents: 100, method: 'dinheiro' }));
const OK_ITEM = { stopKey: 'RA|id:s1', dueCents: 100, cents: 100, method: 'dinheiro' };
const codeOf = async (response: Response) => ((await response.json()) as { code?: string }).code;

test('corpo inválido dá 400 antes de chamar a RPC', async () => {
  const bodies: unknown[] = [
    '{"kind":',
    { ...receive, requestId: undefined },
    { ...receive, requestId: 'abc' },
    { ...receive, driverId: 'abc' },
    { ...receive, items: [] },
    { ...receive, items: undefined },
    { ...receive, items: manyItems(CASH_RECEIVE_MAX_ITEMS + 1) },
    { ...receive, items: [{ stopKey: 'RA|id:s1', dueCents: 100, cents: 100, method: 'dinheiro' }, { stopKey: 'RA|id:s1', dueCents: 200, cents: 200, method: 'dinheiro' }] },
    { ...receive, items: [{ stopKey: 'RA|id:s1', dueCents: 105, cents: 10.5, method: 'dinheiro' }] },
    { ...receive, items: [{ stopKey: 'RA|id:s1', dueCents: 100, cents: 0, method: 'dinheiro', rest: 'open' }] },
    { ...receive, items: [{ stopKey: 'RA|id:s1', dueCents: 100000001, cents: 100000001, method: 'dinheiro' }] },
    { ...receive, items: [{ stopKey: 'RA|id:s1', dueCents: 100, cents: 100000001, method: 'dinheiro' }] },
    { ...receive, items: [{ stopKey: '', dueCents: 100, cents: 100, method: 'dinheiro' }] },
    { ...receive, items: [{ stopKey: 'x'.repeat(301), dueCents: 100, cents: 100, method: 'dinheiro' }] },
    { ...receive, items: [{ ...OK_ITEM, extra: 1 }] },
    // Valor recebido menor que o da entrega pede o que fazer com o resto; igual ou maior não aceita resto.
    { ...receive, items: [{ ...OK_ITEM, cents: 90 }] },
    { ...receive, items: [{ ...OK_ITEM, cents: 90, rest: 'outro' }] },
    { ...receive, items: [{ ...OK_ITEM, rest: 'open' }] },
    { ...receive, items: [{ ...OK_ITEM, cents: 120, rest: 'waive' }] },
    { ...receive, items: [{ ...OK_ITEM, method: 'cartao' }] },
    { ...receive, items: [{ ...OK_ITEM, method: undefined }] },
    { ...receive, items: [{ stopKey: 'RA|id:s1', cents: 100, method: 'dinheiro' }] },
    { ...receive, items: [{ ...OK_ITEM, dueCents: 0 }] },
    { ...receive, cents: 4500 },
    { ...receive, expectedPendingCents: 4500 },
    { ...receive, receivedOn: '2026-02-30' },
    { ...receive, receivedOn: '10/12/2026' },
    { ...receive, note: 'x'.repeat(301) },
    { ...receive, extra: true },
    { kind: 'pagar_tudo' },
    { kind: 'void', receiptId: RECEIPT_ID, reason: '   ' },
    { kind: 'void', receiptId: RECEIPT_ID, reason: 'x'.repeat(601) },
    { kind: 'void', receiptId: 'abc', reason: 'ok' },
  ];
  for (const body of bodies) {
    const { http, calls, actions } = staffHttp({ role: 'admin' });
    const response = await cashStaffPost(post(body), http);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(calls, [], JSON.stringify(body));
    assert.deepEqual(actions, ['payment:write']);
  }
  const { http, calls } = staffHttp();
  const ok = await cashStaffPost(post(receive), http);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store, private');
  assert.deepEqual(await ok.json(), { status: 'ok', receiptId: RECEIPT_ID });
  assert.equal(calls[0][1].p_note, 'pagou no balcão');
  assert.equal(cashCommandSchema.safeParse({ ...receive, note: '  ' + 'x'.repeat(300) + '  ' }).success, true);
  assert.equal(cashCommandSchema.safeParse({ ...receive, items: manyItems(CASH_RECEIVE_MAX_ITEMS) }).success, true);
  // Os itens chegam ao banco como vieram.
  assert.deepEqual(calls[0][1].p_items, receive.items);
  assert.equal(calls[0][0], 'rota_earnings_cash_receive');
});

test('item com valor menor, forma e resto chega à RPC igual; sem resto quando não falta nada', async () => {
  const items = [
    { stopKey: 'RA|id:s1', dueCents: 10990, cents: 10000, method: 'pix', rest: 'open' },
    { stopKey: 'RA|id:s2', dueCents: 1000, cents: 700, method: 'dinheiro', rest: 'waive' },
    { stopKey: 'RA|id:s3', dueCents: 500, cents: 810, method: 'pix' },
    { stopKey: 'RA|id:s4', dueCents: 500, cents: 500, method: 'dinheiro' },
  ];
  const { http, calls } = staffHttp();
  const response = await cashStaffPost(post({ ...receive, items }), http);
  assert.equal(response.status, 200);
  assert.deepEqual(calls[0][1].p_items, items);
  assert.ok(!('rest' in (calls[0][1].p_items as object[])[2]));
  assert.equal(cashCommandSchema.safeParse({ ...receive, items: [{ ...OK_ITEM, cents: 90, rest: 'open' }] }).success, true);
  const bad = cashCommandSchema.safeParse({ ...receive, items: [{ ...OK_ITEM, cents: 90 }] });
  assert.equal(bad.success, false);
  assert.ok(JSON.stringify(bad.error?.issues).includes('cash_invalid_rest'));
});

test('a visão manda receivedTodayPixCents e vira 0 quando o banco ainda não manda', async () => {
  clearCashSyncCache();
  for (const [sent, expected] of [[700, 700], [undefined, 0], ['x', 0], [null, 0]] as [unknown, number][]) {
    const rpc: CashRpc = async <T>() => ({ ...overviewOf([]), receivedTodayPixCents: sent }) as T;
    const overview = await readCashOverview(rpc, staffDeps({ t: T0 }).deps, { force: false });
    assert.equal(overview.receivedTodayPixCents, expected, String(sent));
  }
});

test('Recebidas: o item sem valor da entrega, forma ou resto recebe os padrões', async () => {
  const base = { stopKey: 'RA|id:s1', routeDay: '2026-12-08', routeCode: 'LNS-1', orderNumber: 'P-1', customerName: 'Ana', cents: 4500 };
  const rows = [{ id: RECEIPT_ID, items: [
    base,
    { ...base, stopKey: 's2', dueCents: 5000, method: 'pix', rest: 'open' },
    { ...base, stopKey: 's3', dueCents: 4000, method: 'cartao', rest: 'waive' },
    { ...base, stopKey: 's4', dueCents: 4500, method: 'dinheiro', rest: 'talvez' },
  ] }, { id: 'sem-itens' }];
  const rpc: CashRpc = async <T>() => ({ total: 2, rows }) as T;
  const page = await readCashReceiptsPage(rpc, { lista: 'recebidas', pagina: 1 });
  const items = (page.rows[0] as unknown as { items: Record<string, unknown>[] }).items;
  assert.deepEqual(items.map(i => [i.dueCents, i.method, i.rest]), [
    [4500, 'dinheiro', null], [5000, 'pix', 'open'], [4000, 'dinheiro', 'waive'], [4500, 'dinheiro', null],
  ]);
  assert.equal(items[0].stopKey, 'RA|id:s1');
  assert.deepEqual((page.rows[1] as unknown as { items: unknown[] }).items, []);
});

test('detalhe e conta do entregador: receivedVia só com os quatro valores, senão null', async () => {
  clearCashSyncCache();
  const via = [undefined, 'dinheiro', 'pix', 'misto', 'cheque', null];
  const collections = via.map((receivedVia, index) => ({ ...ledger.collections[0], stopKey: 'k' + index, receivedVia }));
  const raw = { ...structuredClone(ledger), collections };
  const rpc: CashRpc = async <T>() => ({ ...structuredClone(raw), credits: [] }) as T;
  const expected = [null, 'dinheiro', 'pix', 'misto', null, null];
  const detail = await readCashDriverDetail(rpc, DRIVER_ID);
  assert.deepEqual(detail.collections.map(c => c.receivedVia), expected);
  assert.deepEqual(detail.credits, []);
  for (const assist of [false, true]) {
    const cash = await readDriverCash(rpc, driverDeps({ t: T0 }).deps, { sourceUid: 'uid-a', assist });
    assert.deepEqual(cash.collections.map(c => c.receivedVia), expected);
    assert.ok(!JSON.stringify(cash).includes('Gestora'));
  }
});

test('corpo acima de 120 000 bytes é recusado antes de chamar a RPC', async () => {
  assert.equal(CASH_BODY_LIMIT, 120_000);
  const { http, calls } = staffHttp();
  const response = await cashStaffPost(post({ ...receive, note: 'x'.repeat(130_000) }), http);
  assert.equal(response.status, 413);
  assert.deepEqual(calls, []);
  // 300 entregas com chave longa cabem no limite.
  const { http: okHttp } = staffHttp();
  const body = JSON.stringify({ ...receive, items: Array.from({ length: 300 }, (_, i) => ({ stopKey: 'RA|id:' + 'k'.repeat(250) + i, dueCents: 100, cents: 100, method: 'dinheiro' })) });
  assert.ok(body.length < CASH_BODY_LIMIT);
  assert.equal((await cashStaffPost(post(body), okHttp)).status, 200);
});

test('earnings_cash_pending_changed vira 409', async () => {
  const { http } = staffHttp({ errors: { rota_earnings_cash_receive: 'earnings_cash_pending_changed' } });
  const response = await cashStaffPost(post(receive), http);
  assert.equal(response.status, 409);
  assert.equal(await codeOf(response), 'earnings_cash_pending_changed');
  const conflict = await cashStaffPost(post(receive), staffHttp({ errors: { rota_earnings_cash_receive: 'earnings_cash_request_conflict' } }).http);
  assert.equal(conflict.status, 409);
  assert.equal(await codeOf(conflict), 'earnings_cash_request_conflict');
});

test('desfazer: gestor recebe 403 sem chamar o banco; sócio desfaz', async () => {
  const body = { kind: 'void', receiptId: RECEIPT_ID, reason: 'lançado em dobro' };
  const denied = staffHttp({ role: 'gestor' });
  const response = await cashStaffPost(post(body), denied.http);
  assert.equal(response.status, 403);
  assert.equal(await codeOf(response), 'earnings_access_denied');
  assert.deepEqual(denied.calls, []);
  const allowed = staffHttp({ role: 'socio' });
  assert.equal((await cashStaffPost(post(body), allowed.http)).status, 200);
  assert.deepEqual(allowed.calls, [['rota_earnings_cash_void_receipt', { p_receipt_id: RECEIPT_ID, p_reason: 'lançado em dobro' }]]);
});

test('GET: visão, detalhe com ?entregador e ?atualizar=1 pula o cache; chave desligada é 404 sem autenticar', async () => {
  clearCashSyncCache();
  const off = staffHttp({ enabled: false });
  for (const response of [await cashStaffGet(get(), off.http), await cashStaffPost(post(receive), off.http)]) {
    assert.equal(response.status, 404);
  }
  assert.deepEqual(off.actions, []);
  assert.deepEqual(off.calls, []);

  const view = staffHttp();
  const response = await cashStaffGet(get(), view.http);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store, private');
  const body = await response.json() as { unlinked: unknown[]; stale: boolean; updatedAt: string };
  assert.deepEqual(body.unlinked, [{ sourceUid: 'uid-x', name: 'Xavier', count: 2, cents: 3000 }]);
  assert.deepEqual(view.actions, ['payment:read']);
  await cashStaffGet(get(), view.http);
  assert.equal(view.reads.length, 2);
  await cashStaffGet(get('?atualizar=1'), view.http);
  assert.equal(view.reads.length, 4);

  const detail = staffHttp();
  assert.equal((await cashStaffGet(get('?entregador=' + DRIVER_ID), detail.http)).status, 200);
  assert.deepEqual(detail.calls, [['rota_earnings_cash_driver_detail', { p_driver_id: DRIVER_ID }]]);
  assert.deepEqual(detail.reads, []);
  const bad = staffHttp();
  const badResponse = await cashStaffGet(get('?entregador=1'), bad.http);
  assert.equal(badResponse.status, 400);
  assert.deepEqual(bad.calls, []);

  const unauth = staffHttp({ actorError: new EarningsError(403, 'staff_access_denied') });
  const denied = await cashStaffGet(get(), unauth.http);
  assert.equal(denied.status, 403);
  assert.deepEqual(unauth.calls, []);
  assert.deepEqual(unauth.reads, []);
});

test('rota do entregador: modo operador pelo cabeçalho, conta própria sem ele; chave desligada é 404', async () => {
  clearCashSyncCache();
  const fake = fakeRpc();
  const log: string[] = [];
  const http = {
    enabled: () => true,
    assist: async (request: Request) => {
      if (!request.headers.get('x-assist')) return null;
      log.push('assist');
      return { rpc: fake.rpc, sourceUid: 'uid-do-acesso' };
    },
    actor: async () => { log.push('actor'); return { sourceUid: 'uid-a' }; },
    rpc: () => fake.rpc,
    sourceUidOf: (actor: { sourceUid?: string }) => actor.sourceUid ?? null,
  };
  const { deps, reads } = driverDeps({ t: T0 });
  const own = await cashDriverGet(new Request(BASE + '/api/driver/earnings/caixa'), http, deps);
  assert.equal(own.status, 200);
  assert.equal(own.headers.get('cache-control'), 'no-store, private');
  assert.deepEqual(log, ['actor']);
  assert.equal(fake.calls.at(-1)![0], 'rota_earnings_cash_driver_read');
  const assisted = await cashDriverGet(new Request(BASE + '/api/driver/earnings/caixa', { headers: { 'x-assist': 'grant' } }), http, deps);
  assert.equal(assisted.status, 200);
  assert.deepEqual(log, ['actor', 'assist']);
  assert.deepEqual(fake.calls.at(-1), ['rota_earnings_cash_assist_read', { p_source_uid: 'uid-do-acesso' }]);
  assert.ok(reads.includes('uid-do-acesso|2026-12-07'));

  const off = await cashDriverGet(new Request(BASE + '/api/driver/earnings/caixa'), { ...http, enabled: () => false }, deps);
  assert.equal(off.status, 404);
  assert.deepEqual(log, ['actor', 'assist']);
});

const issuer = 'http://127.0.0.1:61421/auth/v1';
const userId = '10000000-0000-4000-8000-000000000001';
const sessionId = '20000000-0000-4000-8000-000000000001';
function staffRequest() {
  const payload = Buffer.from(JSON.stringify({
    sub: userId, session_id: sessionId, iss: issuer, exp: 1900000000, aud: 'authenticated', role: 'authenticated', aal: 'aal1',
  })).toString('base64url');
  return new Request(BASE + '/api/financeiro/caixa', { headers: { authorization: 'Bearer e30.' + payload + '.test' } });
}
function staffAuthority(policy: { pagePermissions: Record<string, string[]>; inactivePages: string[] }): StaffAuthority {
  return {
    issuer, scopeId: SCOPE, sourceProject: 'demo-rotaexata-driver', now: () => 1800000000000,
    verify: async () => ({ id: userId }),
    resolve: async () => ({
      userId, sessionId, scopeId: SCOPE, name: 'Gestora', revision: 1, policyRevision: 1, application: 'lunna', role: 'gestor',
      sourceProject: 'demo-rotaexata-driver', policy: defaultStaffPolicy,
    }),
    readPolicy: async () => policy,
  };
}

test('um gestor sem a página /financeiro/fechamento-de-caixa liberada recebe 403', async () => {
  const closed = { pagePermissions: { '/financeiro/fechamento-de-caixa': ['admin', 'socio'] }, inactivePages: [] };
  await assert.rejects(requireStaffActor(staffRequest(), 'finance:cash', staffAuthority(closed)), { status: 403, code: 'staff_access_denied' });
  const inactive = { pagePermissions: {}, inactivePages: ['/financeiro/fechamento-de-caixa'] };
  await assert.rejects(requireStaffActor(staffRequest(), 'finance:cash', staffAuthority(inactive)), { status: 403 });
  assert.equal((await requireStaffActor(staffRequest(), 'finance:cash', staffAuthority(defaultStaffPolicy))).role, 'gestor');
  // Fechar Pagamentos não fecha o caixa, e fechar o caixa não fecha o Fechamento semanal.
  const payments = { pagePermissions: { '/financeiro/pagamentos': ['admin'] }, inactivePages: [] };
  assert.equal((await requireStaffActor(staffRequest(), 'finance:cash', staffAuthority(payments))).role, 'gestor');
  assert.equal(staffOperationAllowed({ role: 'gestor', policy: defaultStaffPolicy, rotaPolicy: closed }, 'finance:payments'), true);
  assert.equal(staffOperationAllowed({ role: 'gestor', policy: defaultStaffPolicy, rotaPolicy: closed }, 'finance:cash'), false);
  assert.equal(staffPathAllowed({ role: 'gestor', policy: defaultStaffPolicy, rotaPolicy: defaultStaffPolicy }, '/financeiro/fechamento-de-caixa'), true);

  assert.equal(financeOperationOf('payment:read'), 'finance:payments');
  assert.equal(financeOperationOf('rule:publish'), 'finance:rules');
  assert.equal(financeOperationOf('payment:write', 'finance:cash'), 'finance:cash');
});

test('as rotas do Next ligam os handlers do caixa às dependências reais, com a operação finance:cash', () => {
  const staffRoute = readFileSync('src/app/api/financeiro/caixa/route.ts', 'utf8');
  assert.match(staffRoute, /cashStaffGet\(request, cashStaffHttp\)/);
  assert.match(staffRoute, /cashStaffPost\(request, cashStaffHttp\)/);
  assert.match(staffRoute, /maxDuration = 60/);
  const driverRoute = readFileSync('src/app/api/driver/earnings/caixa/route.ts', 'utf8');
  assert.match(driverRoute, /cashDriverGet\(request, driverCashHttp, driverCashDeps\)/);
  const wiring = readFileSync('src/lib/server/earnings/cash-firestore.ts', 'utf8');
  assert.match(wiring, /requireStaffEarningsActor\(request, action, 'finance:cash'\)/);
  assert.match(wiring, /assistHeader: ASSIST_HEADER/);
  assert.match(wiring, /readRoutes: readWeeklyRoutes/);
  assert.match(wiring, /readDriverRoutes: readDriverWeeklyRoutes/);
  // O caixa traduz os códigos do banco ele mesmo: a RPC não passa por actorRpc.
  assert.doesNotMatch(wiring, /actorRpc/);
});
