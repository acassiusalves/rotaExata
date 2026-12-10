// Fechamento de caixa no servidor: atualiza a cópia das entregas em dinheiro (Firestore → Supabase) e lê as contas pelas
// RPCs do caixa. E/S injetada (RPC e leitura das rotas chegam por parâmetro) e sem imports de '@/', para os testes de nó.
// A RPC chega sem tradução de erros: os códigos do banco viram status aqui (cashError).
import { currentWeekStart } from '../../earnings/driver-live-week.ts';
import type {
  CashCollection, CashDriverCash, CashDriverDetail, CashLedger, CashOverview, CashReceiveInput, CashReceiveResult, CashUnlinked,
  CashVoidInput, CashVoidResult,
} from '../../earnings/cash-contract.ts';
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
  if (code.startsWith('earnings_invalid_') || code.endsWith('_too_high')) return new EarningsError(400, code);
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

function sumUnlinked(entries: SyncEntry[]): CashUnlinked[] {
  const byUid = new Map<string, CashUnlinked>();
  for (const entry of entries) {
    for (const item of entry.unlinked) {
      const current = byUid.get(item.sourceUid);
      // As semanas vêm em ordem crescente: fica o nome da mais recente.
      byUid.set(item.sourceUid, current
        ? { sourceUid: item.sourceUid, name: item.name, count: current.count + item.count, cents: current.cents + item.cents }
        : { ...item });
    }
  }
  return [...byUid.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || (a.sourceUid < b.sourceUid ? -1 : 1));
}

// Atualiza a cópia das semanas inteiras (todos os entregadores), uma de cada vez, na ordem recebida. Dentro de 60 s
// (sem force) não lê o Firestore de novo. Falha do Firestore grava o log e marca stale; erro da RPC passa direto.
export async function syncCashWeeks(rpc: CashRpc, deps: CashStaffDeps, weeks: string[], force: boolean): Promise<CashSyncResult> {
  const now = deps.now ?? Date.now;
  const used: SyncEntry[] = [];
  let stale = false;
  for (const week of weeks) {
    if (!weekStartSchema.safeParse(week).success) throw new EarningsError(400, 'earnings_invalid_cash_request');
    const key = 'week|' + deps.scopeId + '|' + week;
    const hit = syncCache.get(key);
    if (hit && !force && now() - hit.at < CASH_SYNC_TTL_MS) { used.push(hit); continue; }
    let routes: WeeklyRouteDoc[];
    try {
      routes = await deps.readRoutes(week);
    } catch (error) {
      deps.log?.('earnings_cash_routes_failed', { weekStart: week, error: errorText(error) });
      stale = true;
      if (hit) used.push(hit);
      continue;
    }
    const rows = sendableRows(cashRowsFromDrivers(weeklySourceFromRoutes(routes, week)), week, deps.log);
    const synced = await call<RawSync>(rpc, 'rota_earnings_cash_sync', {
      p_week_start: week, p_source_uids: null, p_rows: rows.map(rpcRow),
    });
    const entry = { at: now(), unlinked: namedUnlinked(synced.unlinked, rows) };
    remember(key, entry);
    used.push(entry);
  }
  const oldest = used.reduce<number | null>((min, entry) => (min === null || entry.at < min ? entry.at : min), null);
  return { unlinked: sumUnlinked(used), updatedAt: oldest === null ? null : new Date(oldest).toISOString(), stale };
}

// Semanas lidas ao abrir a tela: a anterior, a atual e as 6 primeiras que nunca foram lidas, sem repetir, em ordem crescente.
export function cashOverviewWeeks(current: string, missingWeeks: unknown): string[] {
  const missing = (Array.isArray(missingWeeks) ? missingWeeks : [])
    .filter((week): week is string => typeof week === 'string' && weekStartSchema.safeParse(week).success && week <= current)
    .sort()
    .slice(0, CASH_OVERVIEW_MISSING_WEEKS);
  return [...new Set([addDays(current, -7), current, ...missing])].sort();
}

type RawOverview = Omit<CashOverview, 'unlinked' | 'updatedAt' | 'stale'>;

// Visão do financeiro: lê a visão (o banco diz hoje e as semanas que faltam), atualiza a cópia e lê a visão de novo.
export async function readCashOverview(rpc: CashRpc, deps: CashStaffDeps, options: { force: boolean }): Promise<CashOverview> {
  const first = await call<RawOverview>(rpc, 'rota_earnings_cash_overview', {});
  // A semana atual sai do dia do banco (America/Sao_Paulo): assim o servidor nunca pede uma semana que o banco acha futura.
  const today = typeof first.today === 'string' && isRouteDate(first.today)
    ? first.today : routeDayFromInstant(new Date((deps.now ?? Date.now)()).toISOString());
  const sync = await syncCashWeeks(rpc, deps, cashOverviewWeeks(mondayOf(today), first.missingWeeks), options.force);
  const overview = await call<RawOverview>(rpc, 'rota_earnings_cash_overview', {});
  return { ...overview, unlinked: sync.unlinked, updatedAt: sync.updatedAt, stale: sync.stale };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function readCashDriverDetail(rpc: CashRpc, driverId: string): Promise<CashDriverDetail> {
  if (!UUID.test(driverId)) throw new EarningsError(400, 'earnings_invalid_cash_request');
  return call<CashDriverDetail>(rpc, 'rota_earnings_cash_driver_detail', { p_driver_id: driverId });
}

export async function receiveCash(rpc: CashRpc, input: CashReceiveInput): Promise<CashReceiveResult> {
  const result = await call<CashReceiveResult>(rpc, 'rota_earnings_cash_receive', {
    p_driver_id: input.driverId, p_cents: input.cents, p_received_on: input.receivedOn, p_note: input.note || null,
    p_expected_pending_cents: input.expectedPendingCents, p_request_id: input.requestId,
  });
  return { status: 'ok', receiptId: result.receiptId };
}

export async function voidCashReceipt(rpc: CashRpc, input: CashVoidInput): Promise<CashVoidResult> {
  await call(rpc, 'rota_earnings_cash_void_receipt', { p_receipt_id: input.receiptId, p_reason: input.reason });
  return { status: 'ok' };
}

// Só os campos que o entregador pode ver, mesmo se o banco mandar mais (observação e nomes são do financeiro).
function driverLedger(raw: CashLedger): CashLedger {
  const collections: CashCollection[] = (Array.isArray(raw.collections) ? raw.collections : []).map(item => ({
    stopKey: item.stopKey, routeDay: item.routeDay, routeCode: item.routeCode ?? null, orderNumber: item.orderNumber ?? null,
    customerName: item.customerName ?? null, deliveredAt: item.deliveredAt ?? null, cents: item.cents,
    coveredCents: item.coveredCents, settledOn: item.settledOn ?? null,
  }));
  const receipts = (Array.isArray(raw.receipts) ? raw.receipts : []).map(item => ({ receivedOn: item.receivedOn, cents: item.cents }));
  return { pendingCents: raw.pendingCents, collectedCents: raw.collectedCents, receivedCents: raw.receivedCents, collections, receipts };
}

// Conta do entregador: atualiza a cópia da semana atual e da anterior só com as entregas dele (cache de 60 s) e lê pela
// RPC do entregador ou, no modo operador, pela do operador. A autoridade do operador é conferida antes de chegar aqui.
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
      await call<RawSync>(rpc, 'rota_earnings_cash_sync', { p_week_start: week, p_source_uids: [sourceUid], p_rows: rows.map(rpcRow) });
      remember(key, { at: now(), unlinked: [] });
    }
  }
  const raw = assist
    ? await call<CashLedger>(rpc, 'rota_earnings_cash_assist_read', { p_source_uid: sourceUid })
    : await call<CashLedger>(rpc, 'rota_earnings_cash_driver_read', {});
  return { ...driverLedger(raw), stale };
}
