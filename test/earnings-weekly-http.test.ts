import { WEEKLY_RULE_IN_FORCE_V1 } from '../src/lib/earnings/weekly-rule.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { WeeklyContext } from '../src/lib/earnings/weekly-contract.ts';
import type { WeeklyDeps } from '../src/lib/server/earnings/weekly-closing.ts';
import { WEEKLY_BODY_LIMIT, weeklyDriverGet, weeklyDriverLiveGet, weeklyDriverWalletGet, weeklyStaffGet, weeklyStaffPost, weeklyStaffTrace } from '../src/lib/server/earnings/weekly-http.ts';
import { driverWeeklyHttpWith } from '../src/lib/server/earnings/driver-weekly-http.ts';
import { clearDriverLiveCache, type DriverLiveDeps } from '../src/lib/server/earnings/driver-live.ts';
import { EarningsError } from '../src/lib/server/earnings/transport.ts';

const DRIVER_ID = '10000000-0000-4000-8000-000000000002';
const BASE = 'https://rota.test';
type Actor = { role: string };

const context: WeeklyContext = {
  enabled: true, firstWeek: '2026-11-23',
  drivers: [{ sourceUid: 'uid-rafael', driverId: DRIVER_ID, name: 'Rafael' }],
  marks: [], distances: [], advances: [], closings: [], paidBefore: [],
};

function staff(options: { enabled?: boolean; role?: string; actorError?: EarningsError } = {}) {
  const log = { actor: [] as string[], routes: 0, rpc: [] as string[], measure: 0 };
  const deps: WeeklyDeps = {
    readRoutes: async () => {
      log.routes++;
      return [{ id: 'route-a', data: {
        status: 'completed', driverId: 'uid-rafael', plannedDate: '2026-11-24', driverInfo: { name: 'Rafael' },
        stops: [{ id: 's1', orderNumber: 'P1', cidade: 'Trindade', deliveryStatus: 'completed' }],
      } }];
    },
    rpc: async <T>(name: string) => { log.rpc.push(name); return (name === 'rota_earnings_weekly_context' ? context : { status: 'ok' }) as T; },
    measure: async () => { log.measure++; throw new Error('o Maps não devia ser chamado'); },
  };
  const http = {
    enabled: () => options.enabled ?? true,
    actor: async (_request: Request, action: 'payment:read' | 'payment:write'): Promise<Actor> => {
      log.actor.push(action);
      if (options.actorError) throw options.actorError;
      return { role: options.role ?? 'gestor' };
    },
    deps: () => deps,
  };
  return { http, log };
}

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request(BASE + '/api/financeiro/fechamento-semanal', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
const get = (query: string) => new Request(BASE + '/api/financeiro/fechamento-semanal' + query);
const saveDraft = JSON.stringify({ action: 'save', weekStart: '2026-11-23', sourceUid: 'uid-rafael', expectedRevision: 0, close: false });

async function codeOf(response: Response) {
  return ((await response.json()) as { code?: string }).code;
}

test('financeiro com a chave desligada responde 404 sem autenticar, ler rotas nem chamar o banco', async () => {
  for (const response of [await weeklyStaffGet(get('?week=2026-11-23'), staff({ enabled: false }).http), await weeklyStaffPost(post(saveDraft), staff({ enabled: false }).http)]) {
    assert.equal(response.status, 404);
    assert.equal(await codeOf(response), 'earnings_weekly_not_found');
  }
  const { http, log } = staff({ enabled: false });
  await weeklyStaffGet(get('?week=2026-11-23'), http);
  await weeklyStaffPost(post(saveDraft), http);
  assert.deepEqual(log, { actor: [], routes: 0, rpc: [], measure: 0 });
});

test('financeiro com semana ausente, fora da segunda ou inválida responde 422 sem ler rotas', async () => {
  for (const query of ['', '?week=', '?week=2026-11-24', '?week=2026-02-30', '?week=23/11/2026']) {
    const { http, log } = staff();
    const response = await weeklyStaffGet(get(query), http);
    assert.equal(response.status, 422, query);
    assert.equal(await codeOf(response), 'earnings_invalid_weekly_request');
    assert.deepEqual(log.actor, ['payment:read']);
    assert.equal(log.routes, 0);
  }
});

test('financeiro lê a semana com cabeçalhos privados e pede só leitura de pagamento', async () => {
  const { http, log } = staff();
  const response = await weeklyStaffGet(get('?week=2026-11-23'), http);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store, private');
  const view = await response.json() as { weekStart: string; drivers: { sourceUid: string }[] };
  assert.equal(view.weekStart, '2026-11-23');
  assert.deepEqual(view.drivers.map(driver => driver.sourceUid), ['uid-rafael']);
  assert.deepEqual(log.actor, ['payment:read']);
  assert.equal(log.measure, 0);
});

test('financeiro recusa corpo acima do limite com 413 antes de qualquer leitura', async () => {
  const big = JSON.stringify({ action: 'save', weekStart: '2026-11-23', sourceUid: 'uid-rafael', expectedRevision: 0, close: false, pad: 'x'.repeat(WEEKLY_BODY_LIMIT) });
  for (const request of [post(big), post(big, { 'content-length': String(Buffer.byteLength(big)) })]) {
    const { http, log } = staff();
    const response = await weeklyStaffPost(request, http);
    assert.equal(response.status, 413);
    assert.equal(await codeOf(response), 'earnings_request_too_large');
    assert.equal(log.routes, 0);
    assert.deepEqual(log.rpc, []);
  }
});

test('financeiro responde 400 a JSON quebrado e 422 a comando fora do contrato', async () => {
  const broken = await weeklyStaffPost(post('{"action":'), staff().http);
  assert.equal(broken.status, 400);
  for (const body of [
    JSON.stringify({ action: 'apagar_tudo', weekStart: '2026-11-23' }),
    JSON.stringify({ action: 'save', weekStart: '2026-11-24', sourceUid: 'uid-rafael', expectedRevision: 0, close: false }),
    JSON.stringify({ action: 'measure_distances', weekStart: '2026-11-23', limit: 26 }),
    JSON.stringify({ action: 'save', weekStart: '2026-11-23', sourceUid: 'uid-rafael', expectedRevision: 0, close: false, extra: true }),
  ]) {
    const { http, log } = staff();
    const response = await weeklyStaffPost(post(body), http);
    assert.equal(response.status, 422, body);
    assert.equal(log.routes, 0);
  }
});

test('financeiro grava com a permissão de escrita e repassa o papel: gestor não reabre', async () => {
  const { http, log } = staff();
  const saved = await weeklyStaffPost(post(saveDraft), http);
  assert.equal(saved.status, 200);
  assert.deepEqual(log.actor, ['payment:write']);
  assert.ok(log.rpc.includes('rota_earnings_weekly_save'));

  const reopen = JSON.stringify({ action: 'reopen', weekStart: '2026-11-23', sourceUid: 'uid-rafael', expectedRevision: 2, reason: 'faltou adiantamento' });
  const denied = await weeklyStaffPost(post(reopen), staff({ role: 'gestor' }).http);
  assert.equal(denied.status, 403);
  assert.equal(await codeOf(denied), 'earnings_access_denied');
  const allowed = staff({ role: 'socio' });
  assert.equal((await weeklyStaffPost(post(reopen), allowed.http)).status, 200);
  assert.ok(allowed.log.rpc.includes('rota_earnings_weekly_reopen'));
});

test('financeiro sem sessão válida devolve o erro do ator, sem ler rotas', async () => {
  const { http, log } = staff({ actorError: new EarningsError(401, 'earnings_unauthorized') });
  const response = await weeklyStaffGet(get('?week=2026-11-23'), http);
  assert.equal(response.status, 401);
  assert.equal(await codeOf(response), 'earnings_unauthorized');
  assert.equal(log.routes, 0);
});

function driver(enabled = true) {
  const log = { actor: 0, rpc: [] as { name: string; body: Record<string, unknown> }[] };
  const http = {
    enabled: () => enabled,
    assist: async () => null,
    actor: async () => { log.actor++; return { userId: 'driver-1' }; },
    rpc: () => async <T>(name: string, body: Record<string, unknown>) => { log.rpc.push({ name, body }); return { weeks: [], closing: null } as T; },
  };
  return { http, log };
}
const driverGet = (query: string) => new Request(BASE + '/api/driver/earnings/semanal' + query);

test('entregador: chave desligada é 404 sem autenticar; semana inválida é 422 sem chamar o banco', async () => {
  const off = driver(false);
  const hidden = await weeklyDriverGet(driverGet(''), off.http);
  assert.equal(hidden.status, 404);
  assert.equal(await codeOf(hidden), 'earnings_weekly_not_found');
  assert.deepEqual(off.log, { actor: 0, rpc: [] });

  for (const query of ['?week=2026-11-25', '?week=', '?week=amanha']) {
    const { http, log } = driver();
    const response = await weeklyDriverGet(driverGet(query), http);
    assert.equal(response.status, 422, query);
    assert.deepEqual(log.rpc, []);
  }
});

test('entregador lê só a RPC própria: sem semana pega a última, com semana pega aquela', async () => {
  const { http, log } = driver();
  const latest = await weeklyDriverGet(driverGet(''), http);
  assert.equal(latest.status, 200);
  assert.equal(latest.headers.get('cache-control'), 'no-store, private');
  assert.deepEqual(await latest.json(), { weeks: [], closing: null, rule: WEEKLY_RULE_IN_FORCE_V1, payout: null, adjustedVisits: [] });
  await weeklyDriverGet(driverGet('?week=2026-11-23'), http);
  assert.deepEqual(log.rpc, [
    { name: 'rota_earnings_weekly_driver_read', body: { p_week_start: null } },
    { name: 'rota_earnings_weekly_driver_read', body: { p_week_start: '2026-11-23' } },
  ]);
  assert.equal(log.actor, 2);
});

type RpcCall = [string, Record<string, unknown>];
function driverHttp(options: { enabled?: boolean; assist?: { sourceUid: string }; assistError?: EarningsError } = {}) {
  const log = { actor: [] as string[], assist: 0, rpc: [] as RpcCall[] };
  const rpc = async <T>(name: string, body: Record<string, unknown>) => { log.rpc.push([name, body]); return { today: '2026-12-09', weeks: [], advances: [], closing: null } as T; };
  const http = {
    enabled: () => options.enabled ?? true,
    assist: async () => {
      log.assist++;
      if (options.assistError) throw options.assistError;
      return options.assist ? { rpc, sourceUid: options.assist.sourceUid } : null;
    },
    actor: async () => { log.actor.push('statement'); return { userId: 'driver-1' }; },
    rpc: () => rpc,
  };
  return { http, log };
}
const walletGet = () => new Request(BASE + '/api/driver/earnings/pagamentos');

test('modo operador: o cabeçalho leva à leitura do operador, sem a conta do entregador', async () => {
  const { http, log } = driverHttp({ assist: { sourceUid: 'uid-rafael' } });
  const response = await weeklyDriverWalletGet(walletGet(), http);
  assert.equal(response.status, 200);
  assert.deepEqual(log.actor, []);
  assert.deepEqual(log.rpc, [['rota_earnings_weekly_assist_wallet', { p_source_uid: 'uid-rafael' }]]);
  const week = driverHttp({ assist: { sourceUid: 'uid-rafael' } });
  await weeklyDriverGet(driverGet('?week=2026-11-23'), week.http);
  assert.deepEqual(week.log.actor, []);
  assert.deepEqual(week.log.rpc, [['rota_earnings_weekly_assist_read', { p_source_uid: 'uid-rafael', p_week_start: '2026-11-23' }]]);
});

test('sem o cabeçalho, continua exigindo a conta do entregador', async () => {
  const { http, log } = driverHttp();
  const response = await weeklyDriverWalletGet(walletGet(), http);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store, private');
  assert.equal(log.actor.length, 1);
  assert.deepEqual(log.rpc, [['rota_earnings_weekly_driver_wallet', {}]]);
});

test('acesso vencido responde 403 com o código do acesso', async () => {
  const { http, log } = driverHttp({ assistError: new EarningsError(403, 'assist_expired') });
  for (const response of [await weeklyDriverGet(driverGet(''), http), await weeklyDriverWalletGet(walletGet(), http)]) {
    assert.equal(response.status, 403);
    assert.equal(await codeOf(response), 'assist_expired');
  }
  assert.deepEqual(log.actor, []);
  assert.deepEqual(log.rpc, []);
});

test('fechamento desligado responde 404 antes do modo operador', async () => {
  const { http, log } = driverHttp({ enabled: false, assist: { sourceUid: 'uid-rafael' } });
  for (const response of [await weeklyDriverGet(driverGet(''), http), await weeklyDriverWalletGet(walletGet(), http)]) {
    assert.equal(response.status, 404);
  }
  assert.equal(log.assist, 0);
  assert.deepEqual(log.actor, []);
  assert.deepEqual(log.rpc, []);
});

function assistFactory(options: { authorityError?: EarningsError } = {}) {
  const calls: string[] = [];
  const http = driverWeeklyHttpWith<{ who: string }>({
    enabled: () => true,
    assistHeader: 'x-assist',
    assistAuthority: async () => {
      calls.push('authority');
      if (options.authorityError) throw options.authorityError;
      return { sourceUid: 'uid-do-acesso' };
    },
    driverActor: async () => { calls.push('driverActor'); return { who: 'driver' }; },
    staffActor: async () => { calls.push('staffActor'); return { who: 'staff' }; },
    sourceUidOf: () => 'uid-da-conta',
    rpcFor: actor => async <T>(name: string) => { calls.push('rpc:' + actor.who + ':' + name); return {} as T; },
  });
  return { http, calls };
}

test('modo operador: sem o cabeçalho devolve null e não consulta nenhum acesso', async () => {
  const { http, calls } = assistFactory();
  assert.equal(await http.assist(new Request(BASE + '/api/driver/earnings/semanal')), null);
  assert.deepEqual(calls, []);
});

test('modo operador: o acesso é conferido antes da conta do operador e o entregador vem do acesso', async () => {
  const { http, calls } = assistFactory();
  const assist = await http.assist(new Request(BASE + '/api/driver/earnings/semanal', { headers: { 'x-assist': 'token' } }));
  assert.ok(assist);
  assert.equal(assist.sourceUid, 'uid-do-acesso');
  assert.deepEqual(calls, ['authority', 'staffActor']);
  await assist.rpc('rota_earnings_weekly_assist_wallet', {});
  assert.deepEqual(calls, ['authority', 'staffActor', 'rpc:staff:rota_earnings_weekly_assist_wallet']);
});

test('modo operador: o erro do acesso passa direto e a conta do operador nem é consultada', async () => {
  const error = new EarningsError(403, 'assist_expired');
  const { http, calls } = assistFactory({ authorityError: error });
  await assert.rejects(http.assist(new Request(BASE + '/api/driver/earnings/semanal', { headers: { 'x-assist': 'token' } })), (thrown: unknown) => thrown === error);
  assert.deepEqual(calls, ['authority']);
});

test('conta do entregador: a rota do entregador usa a conta própria e a mesma RPC de leitura', async () => {
  const { http, calls } = assistFactory();
  const actor = await http.actor(new Request(BASE + '/api/driver/earnings/semanal'));
  await http.rpc(actor)('rota_earnings_weekly_driver_read', {});
  assert.deepEqual(calls, ['driverActor', 'rpc:driver:rota_earnings_weekly_driver_read']);
});

function liveHttp(options: { enabled?: boolean; assistError?: EarningsError; assistUid?: string } = {}) {
  const log = { actor: 0, assist: 0, routes: [] as string[], rpc: [] as string[] };
  const rpc = async <T>(name: string, body: Record<string, unknown>) => {
    log.rpc.push(name + ':' + JSON.stringify(body.p_source_uid ?? null));
    return { weeks: [], closing: null, rule: WEEKLY_RULE_IN_FORCE_V1, payout: null, adjustedVisits: [], live: { firstWeek: '2026-11-23', marks: [], distances: [], advances: [], paidElsewhere: [] } } as T;
  };
  const http = {
    enabled: () => options.enabled ?? true,
    assist: async (request: Request) => {
      if (!request.headers.get('x-assist')) return null;
      log.assist++;
      if (options.assistError) throw options.assistError;
      return { rpc, sourceUid: options.assistUid ?? 'uid-do-acesso' };
    },
    actor: async () => { log.actor++; return { userId: 'driver-1', sourceUid: 'uid-da-conta' }; },
    rpc: () => rpc,
    sourceUidOf: (actor: { sourceUid?: string }) => actor.sourceUid ?? null,
  };
  const live: DriverLiveDeps = {
    liveEnabled: () => true,
    readDriverRoutes: async (uid, week) => { log.routes.push(uid + '|' + week); return []; },
    now: () => Date.parse('2026-12-09T15:00:00Z'),
  };
  return { http, live, log };
}
const liveGet = (headers: Record<string, string> = {}) => new Request(BASE + '/api/driver/earnings/semana-atual', { headers });

test('semana atual: fechamento desligado responde 404 sem autenticar nem ler rotas', async () => {
  clearDriverLiveCache();
  const { http, live, log } = liveHttp({ enabled: false });
  const response = await weeklyDriverLiveGet(liveGet({ 'x-assist': 'token' }), http, live);
  assert.equal(response.status, 404);
  assert.equal(await codeOf(response), 'earnings_weekly_not_found');
  assert.deepEqual(log, { actor: 0, assist: 0, routes: [], rpc: [] });
});

test('semana atual: modo operador com acesso vencido responde 403 mesmo com a prévia no cache', async () => {
  clearDriverLiveCache();
  const ok = liveHttp();
  const first = await weeklyDriverLiveGet(liveGet({ 'x-assist': 'token' }), ok.http, ok.live);
  assert.equal(first.status, 200);
  assert.equal(ok.log.routes.length, 1);
  const expired = liveHttp({ assistError: new EarningsError(403, 'assist_expired') });
  const response = await weeklyDriverLiveGet(liveGet({ 'x-assist': 'token' }), expired.http, ok.live);
  assert.equal(response.status, 403);
  assert.equal(await codeOf(response), 'assist_expired');
  assert.equal(ok.log.routes.length, 1);
  assert.deepEqual(expired.log.rpc, []);
});

test('semana atual: sem o cabeçalho exige a conta do entregador e usa o sourceUid dela', async () => {
  clearDriverLiveCache();
  const { http, live, log } = liveHttp();
  const response = await weeklyDriverLiveGet(liveGet(), http, live);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store, private');
  assert.equal(log.actor, 1);
  assert.deepEqual(log.routes, ['uid-da-conta|2026-12-07']);
  assert.deepEqual(log.rpc, ['rota_earnings_weekly_driver_live:null']);
  const body = await response.json();
  assert.deepEqual(body.live, { computedAt: '2026-12-09T15:00:00.000Z' });
  clearDriverLiveCache();
  const assisted = liveHttp();
  await weeklyDriverLiveGet(liveGet({ 'x-assist': 'token' }), assisted.http, assisted.live);
  assert.equal(assisted.log.actor, 0);
  assert.deepEqual(assisted.log.rpc, ['rota_earnings_weekly_assist_live:"uid-do-acesso"']);
});

test('as rotas do Next ligam os handlers testados às dependências reais', () => {
  const staffRoute = readFileSync('src/app/api/financeiro/fechamento-semanal/route.ts', 'utf8');
  assert.match(staffRoute, /weeklyStaffGet\(request, http\)/);
  assert.match(staffRoute, /weeklyStaffPost\(request, http\)/);
  assert.match(staffRoute, /enabled: weeklyClosingEnabled, actor: requireStaffEarningsActor, deps: weeklyDeps/);
  assert.match(staffRoute, /maxDuration = 60/);
  const driverRoute = readFileSync('src/app/api/driver/earnings/semanal/route.ts', 'utf8');
  assert.match(driverRoute, /weeklyDriverGet\(request, driverWeeklyHttp\)/);
  assert.doesNotMatch(driverRoute, /weeklyDeps|readWeeklyRoutes|measure/);
  const liveRoute = readFileSync('src/app/api/driver/earnings/semana-atual/route.ts', 'utf8');
  assert.match(liveRoute, /weeklyDriverLiveGet\(request, driverWeeklyHttp, driverLiveDeps\)/);
  assert.doesNotMatch(liveRoute, /weeklyDeps|readWeeklyRoutes|measure/);
  const walletRoute = readFileSync('src/app/api/driver/earnings/pagamentos/route.ts', 'utf8');
  assert.match(walletRoute, /weeklyDriverWalletGet\(request, driverWeeklyHttp\)/);
  const rulesRoute = readFileSync('src/app/api/financeiro/regras/semanal/route.ts', 'utf8');
  assert.match(rulesRoute, /weeklyRulesGet\(request, http\)/);
  assert.match(rulesRoute, /weeklyRulesPost\(request, http\)/);
  assert.match(rulesRoute, /enabled: weeklyClosingEnabled,\s+actor: requireStaffEarningsActor,/);
});

test('trajeto: chave desligada é 404 sem autenticar; parada ou semana inválida é 422; lê com permissão de leitura', async () => {
  const off = staff({ enabled: false });
  const offResponse = await weeklyStaffTrace(get('/trajeto?week=2026-11-23&stopKey=route-a%7Cid%3As1'), off.http);
  assert.equal(offResponse.status, 404);
  assert.deepEqual(off.log.actor, []);
  for (const query of ['/trajeto?week=2026-11-25&stopKey=route-a%7Cid%3As1', '/trajeto?week=2026-11-23', '/trajeto?week=2026-11-23&stopKey=' + 'x'.repeat(401)]) {
    const { http, log } = staff();
    const response = await weeklyStaffTrace(get(query), http);
    assert.equal(response.status, 422);
    assert.equal(log.routes, 0);
  }
  const { http, log } = staff();
  const response = await weeklyStaffTrace(get('/trajeto?week=2026-11-23&stopKey=route-a%7Cid%3Anao-existe'), http);
  assert.equal(response.status, 404);
  assert.equal(await codeOf(response), 'earnings_weekly_stop_not_found');
  assert.deepEqual(log.actor, ['payment:read']);
  const route = readFileSync('src/app/api/financeiro/fechamento-semanal/trajeto/route.ts', 'utf8');
  assert.match(route, /weeklyStaffTrace\(request, http\)/);
  assert.match(route, /enabled: weeklyClosingEnabled, actor: requireStaffEarningsActor, deps: weeklyDeps/);
});
