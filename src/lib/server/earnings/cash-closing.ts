// Fechamento de caixa no servidor: atualiza a cópia das entregas em dinheiro (Firestore → Supabase) e lê as contas pelas
// RPCs do caixa. E/S injetada (RPC e leitura das rotas chegam por parâmetro) e sem imports de '@/', para os testes de nó.
// A RPC chega sem tradução de erros: os códigos do banco viram status aqui (cashError).
import { currentWeekStart } from '../../earnings/driver-live-week.ts';
import {
  CASH_RECEIPTS_PAGE_SIZE, type CashCollection, type CashRest, type CashDriverCash, type CashDriverDetail, type CashLedger, type CashOverview,
  type CashReceiptItem, type CashReceiptsPage, type CashReceiptsQuery, type CashReceiveInput, type CashReceiveResult, type CashUnlinked, type CashVoidInput,
  type CashVoidResult,
} from '../../earnings/cash-contract.ts';
import { cashCreditCents, cashOpenCents } from '../../earnings/cash-open.ts';
import { weekStartSchema } from '../../earnings/weekly-contract.ts';
import { addDays, isRouteDate, mondayOf, routeDayFromInstant } from '../../earnings/weekly.ts';
import { cashRowsFromDrivers, type CashSourceRow } from './cash-source.ts';
import { EarningsError } from './transport.ts';
import { weeklySourceFromRoutes, type WeeklyRouteDoc } from './weekly-source.ts';

export type CashRpc = <T>(name: string, body: Record<string, unknown>) => Promise<T>;
// Logs nunca levam nome de cliente, pedido nem endereço: só o código, a semana e a mensagem do erro.
export type CashLog = (message: string, detail: Record<string, unknown>) => void;
export type CashStaffDeps = {
  scopeId: string;
  readRoutes: (weekStart: string) => Promise<WeeklyRouteDoc[]>;
  now?: () => number;
  log?: CashLog;
};
export type CashDriverDeps = {
  readDriverRoutes: (sourceUid: string, weekStart: string) => Promise<WeeklyRouteDoc[]>;
  now?: () => number;
  log?: CashLog;
};
export type CashSyncResult = { unlinked: CashUnlinked[]; updatedAt: string | null; stale: boolean };

export const CASH_SYNC_TTL_MS = 60_000;
export const CASH_SYNC_CACHE_MAX = 500;
export const CASH_OVERVIEW_MISSING_WEEKS = 6;
// Teto de semanas lidas do Firestore por abertura da tela (cada semana é uma leitura das rotas e um sync).
export const CASH_OVERVIEW_MAX_WEEKS = 10;
const CASH_MAX_ROWS = 5000;

// Erros que o banco devolve como { errorCode }. A pausa do semanal vem das RPCs de equipe (weekly_staff_actor) e
// vale como caixa desligado.
export function cashError(code: string): EarningsError {
  if (code === 'platform_session_revoked') return new EarningsError(401, 'earnings_unauthorized');
  if (code === 'platform_directory_unavailable') return new EarningsError(503, 'earnings_unavailable');
  if (code.startsWith('platform_')) return new EarningsError(403, 'earnings_access_denied');
  if (code === 'earnings_cash_paused' || code === 'earnings_weekly_paused') return new EarningsError(404, 'earnings_cash_paused');
  if (code.endsWith('_not_found')) return new EarningsError(404, code);
  if (code.endsWith('_conflict') || code.endsWith('_pending_changed')) return new EarningsError(409, code);
  if (code.startsWith('earnings_invalid_')) return new EarningsError(400, code);
  return new EarningsError(503, 'earnings_unavailable');
}

async function call<T>(rpc: CashRpc, name: string, body: Record<string, unknown>): Promise<T> {
  const result = await rpc<T & { errorCode?: unknown }>(name, body);
  if (!result || typeof result !== 'object') throw new EarningsError(503, 'earnings_unavailable');
  const code = result.errorCode;
  if (typeof code === 'string' && code) throw cashError(code);
  if (code !== undefined && code !== null) throw new EarningsError(503, 'earnings_unavailable');
  return result;
}

type SyncEntry = { at: number; unlinked: CashUnlinked[] };
// Última sincronização por escopo e semana (equipe) ou por entregador e semana. A entrada vencida continua guardada
// (até sair pelo limite) para servir de última cópia quando a leitura das rotas falhar.
const syncCache = new Map<string, SyncEntry>();

export function clearCashSyncCache(): void { syncCache.clear(); }

function remember(key: string, entry: SyncEntry) {
  syncCache.delete(key);
  syncCache.set(key, entry);
  while (syncCache.size > CASH_SYNC_CACHE_MAX) {
    const oldest = syncCache.keys().next();
    if (oldest.done) break;
    syncCache.delete(oldest.value);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 300) : 'unknown';
}

// Erro do sync de uma semana: sessão e acesso (401/403) e caixa pausado valem para a resposta inteira; os demais (semana
// recusada, banco fora, falha da chamada) contam como a leitura das rotas fora: log, stale e a semana fica de fora.
async function syncWeek<T>(rpc: CashRpc, body: Record<string, unknown>, week: string, log: CashLog | undefined): Promise<T | null> {
  try {
    return await call<T>(rpc, 'rota_earnings_cash_sync', body);
  } catch (error) {
    if (error instanceof EarningsError && (error.status === 401 || error.status === 403 || error.code === 'earnings_cash_paused')) throw error;
    // Só a semana e o código: a mensagem de uma falha da chamada pode trazer dados das linhas.
    log?.('earnings_cash_sync_failed', { weekStart: week, code: error instanceof EarningsError ? error.code : 'unknown' });
    return null;
  }
}

// Mesma validação de cash_row_valid no banco: uma linha fora dela recusaria a semana inteira. Também tira a parada
// repetida (fica a primeira, como no extrato semanal).
function sendableRows(rows: CashSourceRow[], weekStart: string, log: CashLog | undefined): CashSourceRow[] {
  const seen = new Set<string>();
  const kept: CashSourceRow[] = [];
  const filled = (value: string, max: number) => value.length >= 1 && value.length <= max && value.trim() !== '';
  const optional = (value: string | null, max: number) => value === null || value.length <= max;
  for (const row of rows) {
    const valid = filled(row.sourceUid, 128) && filled(row.stopKey, 300) && filled(row.routeId, 128)
      && optional(row.routeCode, 40) && optional(row.orderNumber, 60) && optional(row.customerName, 200)
      && isRouteDate(row.routeDay)
      && (row.deliveredAt === null || (row.deliveredAt.length <= 40 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(row.deliveredAt)
        && Number.isFinite(Date.parse(row.deliveredAt))))
      && Number.isInteger(row.cents) && row.cents >= 1 && row.cents <= 100_000_000;
    if (!valid || seen.has(row.stopKey)) continue;
    seen.add(row.stopKey);
    kept.push(row);
  }
  if (kept.length > CASH_MAX_ROWS) throw new EarningsError(503, 'earnings_cash_week_too_large');
  if (kept.length < rows.length) log?.('earnings_cash_rows_skipped', { weekStart, count: rows.length - kept.length });
  return kept;
}

// Linha da RPC (chaves camelCase, sem o nome do entregador).
function rpcRow(row: CashSourceRow) {
  return {
    sourceUid: row.sourceUid, stopKey: row.stopKey, routeId: row.routeId, routeCode: row.routeCode, routeDay: row.routeDay,
    orderNumber: row.orderNumber, customerName: row.customerName, deliveredAt: row.deliveredAt, cents: row.cents,
  };
}

type RawSync = { status: 'ok'; saved: number; removed: number; unlinked?: { sourceUid: string; count: number; cents: number }[] };

// O banco devolve só uid, quantidade e valor; o nome vem das linhas que o servidor mandou.
function namedUnlinked(raw: RawSync['unlinked'], rows: CashSourceRow[]): CashUnlinked[] {
  return (Array.isArray(raw) ? raw : []).map(entry => ({
    sourceUid: entry.sourceUid,
    name: rows.find(row => row.sourceUid === entry.sourceUid)?.name ?? 'Entregador sem nome',
    count: Number(entry.count) || 0,
    cents: Number(entry.cents) || 0,
  }));
}

function sumUnlinked(entries: { week: string; entry: SyncEntry }[]): CashUnlinked[] {
  const byUid = new Map<string, CashUnlinked>();
  // Da semana mais antiga para a mais nova (a leitura segue a prioridade): fica o nome da mais recente.
  for (const { entry } of [...entries].sort((a, b) => a.week.localeCompare(b.week))) {
    for (const item of entry.unlinked) {
      const current = byUid.get(item.sourceUid);
      byUid.set(item.sourceUid, current
        ? { sourceUid: item.sourceUid, name: item.name, count: current.count + item.count, cents: current.cents + item.cents }
        : { ...item });
    }
  }
  return [...byUid.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || (a.sourceUid < b.sourceUid ? -1 : 1));
}

// Atualiza a cópia das semanas inteiras (todos os entregadores), uma de cada vez, na ordem recebida. Dentro de 60 s
// (sem force) não lê o Firestore de novo. Falha do Firestore ou do sync de uma semana grava o log, marca stale e usa a
// última cópia daquela semana; sessão, acesso e caixa pausado passam direto.
export async function syncCashWeeks(rpc: CashRpc, deps: CashStaffDeps, weeks: string[], force: boolean): Promise<CashSyncResult> {
  const now = deps.now ?? Date.now;
  const used: { week: string; entry: SyncEntry }[] = [];
  let stale = false;
  for (const week of weeks) {
    if (!weekStartSchema.safeParse(week).success) throw new EarningsError(400, 'earnings_invalid_cash_request');
    const key = 'week|' + deps.scopeId + '|' + week;
    const hit = syncCache.get(key);
    if (hit && !force && now() - hit.at < CASH_SYNC_TTL_MS) { used.push({ week, entry: hit }); continue; }
    let routes: WeeklyRouteDoc[];
    try {
      routes = await deps.readRoutes(week);
    } catch (error) {
      deps.log?.('earnings_cash_routes_failed', { weekStart: week, error: errorText(error) });
      stale = true;
      if (hit) used.push({ week, entry: hit });
      continue;
    }
    const rows = sendableRows(cashRowsFromDrivers(weeklySourceFromRoutes(routes, week)), week, deps.log);
    const synced = await syncWeek<RawSync>(rpc, { p_week_start: week, p_source_uids: null, p_rows: rows.map(rpcRow) }, week, deps.log);
    if (!synced) {
      stale = true;
      if (hit) used.push({ week, entry: hit });
      continue;
    }
    const entry = { at: now(), unlinked: namedUnlinked(synced.unlinked, rows) };
    remember(key, entry);
    used.push({ week, entry });
  }
  const oldest = used.reduce<number | null>((min, { entry }) => (min === null || entry.at < min ? entry.at : min), null);
  return { unlinked: sumUnlinked(used), updatedAt: oldest === null ? null : new Date(oldest).toISOString(), stale };
}

function weeksUpTo(value: unknown, current: string): string[] {
  return (Array.isArray(value) ? value : [])
    .filter((week): week is string => typeof week === 'string' && weekStartSchema.safeParse(week).success && week <= current);
}

// Semanas lidas ao abrir a tela, nesta prioridade, sem repetir e no máximo 10: a atual; a anterior; as 6 primeiras que
// nunca foram lidas (da mais antiga); as semanas a reler, com entregador sem conta (da mais nova); e, só no Atualizar
// (force), as semanas desde a do pendente mais antigo até a atual menos 14 dias (da mais antiga), para edições na origem
// de entregas antigas ainda em aberto chegarem ao caixa.
export function cashOverviewWeeks(
  current: string, view: { missingWeeks?: unknown; recheckWeeks?: unknown; drivers?: unknown }, force: boolean,
): string[] {
  const picked = new Set<string>();
  const add = (week: string) => { if (picked.size < CASH_OVERVIEW_MAX_WEEKS) picked.add(week); };
  add(current);
  add(addDays(current, -7));
  weeksUpTo(view.missingWeeks, current).sort().slice(0, CASH_OVERVIEW_MISSING_WEEKS).forEach(add);
  weeksUpTo(view.recheckWeeks, current).sort().reverse().forEach(add);
  if (force) {
    const oldest = (Array.isArray(view.drivers) ? view.drivers : [])
      .map(driver => (driver as { oldestPendingDay?: unknown } | null)?.oldestPendingDay)
      .filter((day): day is string => typeof day === 'string' && isRouteDate(day))
      .sort()[0];
    const last = addDays(current, -14);
    if (oldest) for (let week = mondayOf(oldest); week <= last && picked.size < CASH_OVERVIEW_MAX_WEEKS; week = addDays(week, 7)) add(week);
  }
  return [...picked];
}

type RawOverview = Omit<CashOverview, 'unlinked' | 'updatedAt' | 'stale'>;

// Visão do financeiro: lê a visão (o banco diz hoje, as semanas que faltam e as semanas a reler), atualiza a cópia e lê a
// visão de novo.
export async function readCashOverview(rpc: CashRpc, deps: CashStaffDeps, options: { force: boolean }): Promise<CashOverview> {
  const first = await call<RawOverview>(rpc, 'rota_earnings_cash_overview', {});
  // A semana atual sai do dia do banco (America/Sao_Paulo): assim o servidor nunca pede uma semana que o banco acha futura.
  const today = typeof first.today === 'string' && isRouteDate(first.today)
    ? first.today : routeDayFromInstant(new Date((deps.now ?? Date.now)()).toISOString());
  const sync = await syncCashWeeks(rpc, deps, cashOverviewWeeks(mondayOf(today), first, options.force), options.force);
  const overview = await call<RawOverview>(rpc, 'rota_earnings_cash_overview', {});
  return {
    ...overview, recheckWeeks: Array.isArray(overview.recheckWeeks) ? overview.recheckWeeks : [],
    // Banco sem o Pix do dia: tudo em dinheiro.
    receivedTodayPixCents: typeof overview.receivedTodayPixCents === 'number' ? overview.receivedTodayPixCents : 0,
    unlinked: sync.unlinked, updatedAt: sync.updatedAt, stale: sync.stale,
  };
}

// Página de Recebidas: só lê o banco (os recebimentos não vêm das rotas). A busca é pelo nome do entregador; o banco
// ignora acento e maiúsculas. O banco também recusa o caixa desligado (earnings_cash_paused).
export async function readCashReceiptsPage(rpc: CashRpc, query: CashReceiptsQuery): Promise<CashReceiptsPage> {
  const raw = await call<{ total: number; rows: CashReceiptsPage['rows'] }>(rpc, 'rota_earnings_cash_receipts_page', {
    p_search: query.busca ?? null, p_offset: (query.pagina - 1) * CASH_RECEIPTS_PAGE_SIZE, p_limit: CASH_RECEIPTS_PAGE_SIZE,
  });
  const rows = (Array.isArray(raw.rows) ? raw.rows : []).map(row => ({
    ...row, items: (Array.isArray(row.items) ? row.items : []).map(receiptItem),
  }));
  return { page: query.pagina, pageSize: CASH_RECEIPTS_PAGE_SIZE, total: raw.total, rows };
}

// Banco sem o recebimento com valor e forma: a entrega valia o que entrou, em dinheiro e sem resto.
function receiptItem(item: CashReceiptItem): CashReceiptItem {
  const rest: CashRest | null = item.rest === 'open' || item.rest === 'waive' ? item.rest : null;
  return {
    ...item, dueCents: typeof item.dueCents === 'number' ? item.dueCents : item.cents,
    method: item.method === 'pix' ? 'pix' : 'dinheiro', rest,
  };
}

// Banco sem a forma do repasse: sem valor conhecido a entrega fica sem forma (null).
function receivedVia(value: unknown): CashCollection['receivedVia'] {
  return value === 'dinheiro' || value === 'pix' || value === 'misto' ? value : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function readCashDriverDetail(rpc: CashRpc, driverId: string): Promise<CashDriverDetail> {
  if (!UUID.test(driverId)) throw new EarningsError(400, 'earnings_invalid_cash_request');
  const raw = await call<CashDriverDetail>(rpc, 'rota_earnings_cash_driver_detail', { p_driver_id: driverId });
  return { ...raw, collections: (Array.isArray(raw.collections) ? raw.collections : []).map(item => ({ ...item, receivedVia: receivedVia(item.receivedVia) })) };
}

export async function receiveCash(rpc: CashRpc, input: CashReceiveInput): Promise<CashReceiveResult> {
  const result = await call<CashReceiveResult>(rpc, 'rota_earnings_cash_receive', {
    p_driver_id: input.driverId, p_items: input.items, p_received_on: input.receivedOn, p_note: input.note || null,
    p_request_id: input.requestId,
  });
  return { status: 'ok', receiptId: result.receiptId };
}

export async function voidCashReceipt(rpc: CashRpc, input: CashVoidInput): Promise<CashVoidResult> {
  await call(rpc, 'rota_earnings_cash_void_receipt', { p_receipt_id: input.receiptId, p_reason: input.reason });
  return { status: 'ok' };
}

// Só os campos que o entregador pode ver, mesmo se o banco mandar mais (observação e nomes são do financeiro). Sem
// openCents e creditCents (banco ainda sem a migration do recebimento por entrega), valem os do pendente.
function driverLedger(raw: CashLedger): CashLedger {
  const collections: CashCollection[] = (Array.isArray(raw.collections) ? raw.collections : []).map(item => ({
    stopKey: item.stopKey, routeDay: item.routeDay, routeCode: item.routeCode ?? null, orderNumber: item.orderNumber ?? null,
    customerName: item.customerName ?? null, deliveredAt: item.deliveredAt ?? null, cents: item.cents,
    coveredCents: item.coveredCents, settledOn: item.settledOn ?? null, receivedVia: receivedVia(item.receivedVia),
  }));
  const receipts = (Array.isArray(raw.receipts) ? raw.receipts : []).map(item => ({ receivedOn: item.receivedOn, cents: item.cents }));
  return {
    pendingCents: raw.pendingCents, collectedCents: raw.collectedCents, receivedCents: raw.receivedCents,
    openCents: cashOpenCents(raw), creditCents: cashCreditCents(raw), collections, receipts,
  };
}

// Conta do entregador: atualiza a cópia da semana atual e da anterior só com as entregas dele (cache de 60 s) e lê pela
// RPC do entregador ou, no modo operador, pela do operador. A autoridade do operador é conferida antes de chegar aqui.
// Falha do Firestore ou do sync de uma semana marca stale e a conta ainda é lida.
export async function readDriverCash(
  rpc: CashRpc, deps: CashDriverDeps, who: { sourceUid: string | null; assist: boolean },
): Promise<CashDriverCash> {
  const { sourceUid, assist } = who;
  if (assist && !sourceUid) throw new EarningsError(400, 'earnings_invalid_cash_request');
  const now = deps.now ?? Date.now;
  let stale = false;
  if (sourceUid) {
    const current = currentWeekStart(now());
    for (const week of [addDays(current, -7), current]) {
      const key = 'driver|' + sourceUid + '|' + week;
      const hit = syncCache.get(key);
      if (hit && now() - hit.at < CASH_SYNC_TTL_MS) continue;
      let routes: WeeklyRouteDoc[];
      try {
        routes = await deps.readDriverRoutes(sourceUid, week);
      } catch (error) {
        deps.log?.('earnings_cash_routes_failed', { weekStart: week, error: errorText(error) });
        stale = true;
        continue;
      }
      const own = weeklySourceFromRoutes(routes, week).filter(driver => driver.sourceUid === sourceUid);
      const rows = sendableRows(cashRowsFromDrivers(own).filter(row => row.sourceUid === sourceUid), week, deps.log);
      // Erro do sync (fora sessão, acesso e pausa) não esconde o cartão: a conta é lida com a última cópia guardada.
      const synced = await syncWeek<RawSync>(rpc, { p_week_start: week, p_source_uids: [sourceUid], p_rows: rows.map(rpcRow) }, week, deps.log);
      if (!synced) { stale = true; continue; }
      remember(key, { at: now(), unlinked: [] });
    }
  }
  const raw = assist
    ? await call<CashLedger>(rpc, 'rota_earnings_cash_assist_read', { p_source_uid: sourceUid })
    : await call<CashLedger>(rpc, 'rota_earnings_cash_driver_read', {});
  return { ...driverLedger(raw), stale };
}
