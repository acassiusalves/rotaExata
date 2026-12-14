import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CASH_RECEIPTS_PAGE_SIZE, cashReceiptsQuerySchema, type CashReceiptsPage } from '../src/lib/earnings/cash-contract.ts';
import {
  clearCashSyncCache, readCashReceiptsPage, type CashRpc, type CashStaffDeps,
} from '../src/lib/server/earnings/cash-closing.ts';
import { cashStaffGet, type CashStaffHttp } from '../src/lib/server/earnings/cash-http.ts';
import { EarningsError } from '../src/lib/server/earnings/transport.ts';

const BASE = 'https://rota.test';
const SCOPE = '30000000-0000-4000-8000-000000000001';
const DRIVER_ID = '10000000-0000-4000-8000-000000000002';
const RECEIPT_ID = '40000000-0000-4000-8000-000000000003';
const T0 = Date.parse('2026-12-10T15:00:00Z');

// Retorno no formato da RPC rota_earnings_cash_receipts_page (Task 1, Lunna).
const page = {
  total: 41,
  rows: [
    { id: RECEIPT_ID, driverId: DRIVER_ID, driverName: 'Rafael', receivedOn: '2026-12-09', cents: 5700, note: 'balcão',
      createdByName: 'Gestora', createdAt: '2026-12-09T18:00:00+00:00', voidedAt: null, voidedByName: null, voidReason: null,
      items: [
        { stopKey: 'RA|id:s1', routeDay: '2026-12-08', routeCode: 'LNS-1', orderNumber: 'P-101', customerName: 'Ana Cliente', cents: 4500 },
        { stopKey: 'RA|id:s2', routeDay: '2026-12-08', routeCode: null, orderNumber: null, customerName: null, cents: 1200 },
      ] },
    { id: '40000000-0000-4000-8000-000000000004', driverId: DRIVER_ID, driverName: 'Rafael', receivedOn: '2026-12-08', cents: 500,
      note: null, createdByName: 'Gestora', createdAt: '2026-12-08T18:00:00+00:00', voidedAt: '2026-12-08T19:00:00+00:00',
      voidedByName: 'Sócia', voidReason: 'lançado em dobro', items: [] },
  ],
};

// Esta fake é de um banco sem o recebimento com valor e forma: a leitura completa cada item (dueCents = cents, dinheiro, sem resto).
const normalizedRows = page.rows.map(row => ({
  ...row, items: row.items.map(item => ({ ...item, dueCents: item.cents, method: 'dinheiro', rest: null })),
}));

type Call = [string, Record<string, unknown>];
function fakeRpc(options: { errors?: Record<string, string>; rows?: unknown } = {}) {
  const calls: Call[] = [];
  const rpc: CashRpc = async <T>(name: string, body: Record<string, unknown>) => {
    calls.push([name, body]);
    const error = options.errors?.[name];
    if (error) return { errorCode: error } as T;
    if (name === 'rota_earnings_cash_receipts_page') {
      const raw = structuredClone(page) as Record<string, unknown>;
      if ('rows' in options) raw.rows = options.rows;
      return raw as T;
    }
    return { status: 'ok' } as T;
  };
  return { rpc, calls };
}

const query = (overrides: Record<string, unknown> = {}) => cashReceiptsQuerySchema.parse({ lista: 'recebidas', ...overrides });

test('o contrato: 20 por página; página só com dígitos, de 1 a 100000, padrão 1; busca sem as pontas', () => {
  assert.equal(CASH_RECEIPTS_PAGE_SIZE, 20);
  assert.deepEqual(cashReceiptsQuerySchema.parse({ lista: 'recebidas' }), { lista: 'recebidas', pagina: 1 });
  assert.deepEqual(cashReceiptsQuerySchema.parse({ lista: 'recebidas', pagina: '3', busca: '  lúcas  ' }),
    { lista: 'recebidas', pagina: 3, busca: 'lúcas' });
  assert.equal(cashReceiptsQuerySchema.safeParse({ lista: 'recebidas', pagina: '100000' }).success, true);
  for (const pagina of ['0', '1.5', '1e2', '0x10', ' 2', '-1', 'abc', '100001', '']) {
    assert.equal(cashReceiptsQuerySchema.safeParse({ lista: 'recebidas', pagina }).success, false, pagina);
  }
  for (const busca of ['', '   ', 'x'.repeat(101)]) {
    assert.equal(cashReceiptsQuerySchema.safeParse({ lista: 'recebidas', busca }).success, false, JSON.stringify(busca));
  }
  assert.equal(cashReceiptsQuerySchema.safeParse({ lista: 'recebidas', busca: 'x'.repeat(100) }).success, true);
  assert.equal(cashReceiptsQuerySchema.safeParse({ lista: 'entregas' }).success, false);
  assert.equal(cashReceiptsQuerySchema.safeParse({ lista: 'recebimentos' }).success, false);
});

test('a página de Recebidas pede offset e limite de 20 ao banco, sem ler rotas', async () => {
  const fake = fakeRpc();
  const result = await readCashReceiptsPage(fake.rpc, query({ pagina: '3' }));
  assert.deepEqual(fake.calls, [['rota_earnings_cash_receipts_page', { p_search: null, p_offset: 40, p_limit: 20 }]]);
  assert.deepEqual(result, { page: 3, pageSize: 20, total: 41, rows: normalizedRows } satisfies CashReceiptsPage);

  const first = fakeRpc();
  await readCashReceiptsPage(first.rpc, query());
  assert.deepEqual(first.calls[0][1], { p_search: null, p_offset: 0, p_limit: 20 });

  const searched = fakeRpc();
  await readCashReceiptsPage(searched.rpc, query({ busca: '  Lúcas ' }));
  assert.equal(searched.calls[0][1].p_search, 'Lúcas');
});

test('rows que não é lista vira lista vazia', async () => {
  for (const rows of [null, undefined, 'x', { a: 1 }]) {
    const result = await readCashReceiptsPage(fakeRpc({ rows }).rpc, query());
    assert.deepEqual(result.rows, []);
  }
});

test('erro do banco vira o status do caixa', async () => {
  for (const [code, status] of [['earnings_cash_paused', 404], ['platform_access_denied', 403], ['earnings_invalid_cash_request', 400]] as const) {
    await assert.rejects(readCashReceiptsPage(fakeRpc({ errors: { rota_earnings_cash_receipts_page: code } }).rpc, query()), { status }, code);
  }
});

type Actor = { role: string; scopeId: string };
function staffHttp(options: { enabled?: boolean; actorError?: EarningsError; errors?: Record<string, string> } = {}) {
  const fake = fakeRpc({ errors: options.errors });
  const actions: string[] = [];
  const reads: string[] = [];
  const deps: CashStaffDeps = {
    scopeId: SCOPE,
    readRoutes: async week => { reads.push(week); return []; },
    now: () => T0,
  };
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
  const searches = [
    '?lista=',
    '?lista=entregas',
    '?lista=recebimentos',
    '?lista=pedidos',
    '?lista=recebidas&busca=',
    '?lista=recebidas&busca=%20%20',
    '?lista=recebidas&busca=' + 'x'.repeat(101),
    '?lista=recebidas&pagina=0',
    '?lista=recebidas&pagina=1.5',
    '?lista=recebidas&pagina=abc',
    '?lista=recebidas&pagina=-1',
    '?lista=recebidas&pagina=100001',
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
});

test('earnings_cash_paused dá 404 e erro de acesso do banco dá 403', async () => {
  const paused = staffHttp({ errors: { rota_earnings_cash_receipts_page: 'earnings_cash_paused' } });
  const response = await cashStaffGet(get('?lista=recebidas'), paused.http);
  assert.equal(response.status, 404);
  assert.equal(await codeOf(response), 'earnings_cash_paused');
  const denied = staffHttp({ errors: { rota_earnings_cash_receipts_page: 'platform_access_denied' } });
  assert.equal((await cashStaffGet(get('?lista=recebidas'), denied.http)).status, 403);
});

test('GET com lista=recebidas devolve a página; sem lista, o detalhe como antes', async () => {
  clearCashSyncCache();
  const recebidas = staffHttp();
  const response = await cashStaffGet(get('?lista=recebidas&busca=%20Rafael%20&pagina=3'), recebidas.http);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store, private');
  assert.deepEqual(await response.json(), { page: 3, pageSize: 20, total: 41, rows: normalizedRows });
  assert.deepEqual(recebidas.actions, ['payment:read']);
  assert.deepEqual(recebidas.calls, [['rota_earnings_cash_receipts_page', { p_search: 'Rafael', p_offset: 40, p_limit: 20 }]]);
  assert.deepEqual(recebidas.reads, []);

  // Com lista, ?entregador não abre o detalhe.
  const withDriver = staffHttp();
  await cashStaffGet(get('?lista=recebidas&entregador=' + DRIVER_ID), withDriver.http);
  assert.ok(!withDriver.calls.some(call => call[0] === 'rota_earnings_cash_driver_detail'));

  const detail = staffHttp();
  assert.equal((await cashStaffGet(get('?entregador=' + DRIVER_ID), detail.http)).status, 200);
  assert.deepEqual(detail.calls, [['rota_earnings_cash_driver_detail', { p_driver_id: DRIVER_ID }]]);

  const off = staffHttp({ enabled: false });
  assert.equal((await cashStaffGet(get('?lista=recebidas'), off.http)).status, 404);
  assert.deepEqual(off.actions, []);
  const denied = staffHttp({ actorError: new EarningsError(403, 'staff_access_denied') });
  assert.equal((await cashStaffGet(get('?lista=recebidas'), denied.http)).status, 403);
  assert.deepEqual(denied.calls, []);
});

test('a rota do Next continua ligando o GET do caixa com a autorização do financeiro', () => {
  const staffRoute = readFileSync('src/app/api/financeiro/caixa/route.ts', 'utf8');
  assert.match(staffRoute, /cashStaffGet\(request, cashStaffHttp\)/);
  assert.match(staffRoute, /maxDuration = 60/);
  const wiring = readFileSync('src/lib/server/earnings/cash-firestore.ts', 'utf8');
  assert.match(wiring, /requireStaffEarningsActor\(request, action, 'finance:cash'\)/);
});
