// Prévia da semana atual do entregador: calcula a prévia e também a lê, com cache em memória e E/S injetada
// (Firestore e RPC chegam por deps, sem Google direto). Sem imports de '@/' para os testes de nó importarem este
// arquivo direto.
import { computeWeeklyStatement, mondayOf, orderKeyOf, routeDayFromInstant, type WeeklyStatement } from '../../earnings/weekly.ts';
import { policyFromRule, type WeeklyRuleInForce } from '../../earnings/weekly-rule.ts';
import type { WeeklyDriverPage, WeeklyDriverWeek, WeeklyLiveContext } from '../../earnings/weekly-contract.ts';
import { applyWeeklyOverrides, weeklyMarkKeys, weeklySourceFromRoutes, type WeeklyRouteDoc, type WeeklySourceStop } from './weekly-source.ts';
import { normalizeDriverPage, readDriverWeekly, type RawDriverPage, type WeeklyRpc } from './weekly-closing.ts';

// A prévia não paga bônus: ele só nasce no fechamento. O resto do cálculo é o mesmo do fechamento.
export function liveStatementFor(weekStart: string, stops: WeeklySourceStop[], live: WeeklyLiveContext, rule: WeeklyRuleInForce): WeeklyStatement {
  const statement = computeWeeklyStatement({
    weekStart,
    stops: applyWeeklyOverrides(stops, live.marks, live.distances),
    advances: live.advances.map(advance => ({ id: advance.id, paidOn: advance.paidOn, cents: advance.cents, note: null })),
    paidBefore: live.paidElsewhere,
  }, policyFromRule(rule.version, rule.definition));
  const bonus = statement.totals.bonusCents;
  return {
    ...statement,
    totals: {
      ...statement.totals,
      bonusCents: 0,
      grossCents: statement.totals.grossCents - bonus,
      balanceCents: statement.totals.balanceCents - bonus,
    },
  };
}

export function liveDriverPage(
  saved: WeeklyDriverPage, weekStart: string, statement: WeeklyStatement, live: WeeklyLiveContext, computedAt: string,
): WeeklyDriverPage {
  const draft = saved.weeks.find(week => week.weekStart === weekStart);
  const revision = draft?.revision ?? 0;
  const liveWeek: WeeklyDriverWeek = {
    weekStart, status: 'draft', provisional: statement.provisional, revision,
    grossCents: statement.totals.grossCents, balanceCents: statement.totals.balanceCents,
    closedAt: null, payout: null, live: true,
  };
  const weeks = [liveWeek, ...saved.weeks.filter(week => week.weekStart !== weekStart)]
    .sort((a, b) => (a.weekStart < b.weekStart ? 1 : a.weekStart > b.weekStart ? -1 : 0));
  return {
    weeks,
    closing: { weekStart, status: 'draft', revision, statement, updatedAt: computedAt, closedAt: null },
    rule: saved.rule,
    payout: null,
    adjustedVisits: live.marks.filter(mark => mark.wentToLocation !== null).map(mark => mark.stopKey),
    live: { computedAt },
  };
}

export const DRIVER_LIVE_TTL_MS = 60_000;
export const DRIVER_LIVE_CACHE_MAX = 500;

export type DriverLiveDeps = {
  liveEnabled: () => boolean;
  readDriverRoutes: (sourceUid: string, weekStart: string) => Promise<WeeklyRouteDoc[]>;
  now?: () => number;
  log?: (message: string, error: unknown) => void;
};

const liveCache = new Map<string, { at: number; page: WeeklyDriverPage }>();

export function clearDriverLiveCache(): void { liveCache.clear(); }

function remember(key: string, at: number, page: WeeklyDriverPage) {
  liveCache.delete(key);
  liveCache.set(key, { at, page });
  while (liveCache.size > DRIVER_LIVE_CACHE_MAX) {
    const oldest = liveCache.keys().next();
    if (oldest.done) break;
    liveCache.delete(oldest.value);
  }
}

// Semana atual do entregador calculada ao vivo. A autoridade do operador é conferida antes de chegar aqui (inclusive
// antes do cache). Qualquer falha de leitura das rotas cai na página salva; erro da RPC passa direto.
export async function readDriverLiveWeek(
  rpc: WeeklyRpc, deps: DriverLiveDeps, who: { sourceUid: string | null; assist: boolean },
): Promise<WeeklyDriverPage> {
  const now = deps.now ?? Date.now;
  const { sourceUid, assist } = who;
  const weekStart = mondayOf(routeDayFromInstant(new Date(now()).toISOString()));
  const saved = () => readDriverWeekly(rpc, null, assist ? sourceUid : null);
  if (!deps.liveEnabled() || !sourceUid) return saved();

  const cacheKey = sourceUid + '|' + weekStart;
  const hit = liveCache.get(cacheKey);
  if (hit && now() - hit.at < DRIVER_LIVE_TTL_MS) return hit.page;

  let routes: WeeklyRouteDoc[];
  try {
    routes = await deps.readDriverRoutes(sourceUid, weekStart);
  } catch (error) {
    deps.log?.('earnings_driver_live_routes_failed', error);
    return saved();
  }
  const stops = weeklySourceFromRoutes(routes, weekStart).find(driver => driver.sourceUid === sourceUid)?.stops ?? [];
  const unique = (values: (string | null)[]) => [...new Set(values.filter((value): value is string => !!value))];
  const [keys, more] = weeklyMarkKeys(stops, 2000);
  const body = {
    p_week_start: weekStart,
    p_address_keys: unique(stops.map(stop => stop.addressKey)),
    p_order_keys: unique(stops.map(stop => orderKeyOf(stop.orderNumber))),
  };
  const read = (p_stop_keys: string[]) => rpc<RawDriverPage & { live?: WeeklyLiveContext }>(
    assist ? 'rota_earnings_weekly_assist_live' : 'rota_earnings_weekly_driver_live',
    { ...body, p_stop_keys, ...(assist ? { p_source_uid: sourceUid } : {}) },
  );
  const raw = await read(keys);
  if (more.length && raw.live) {
    const rest = await read(more);
    if (!rest.live) return saved();
    raw.live.marks = [...raw.live.marks, ...rest.live.marks];
  }
  // O contexto do cálculo nunca vai para a tela.
  const { live, ...rest } = raw;
  const page = normalizeDriverPage(rest);

  let result: WeeklyDriverPage;
  if (page.closing && page.closing.weekStart === weekStart && page.closing.status === 'closed') {
    result = { ...page, live: null };
  } else if (!live) {
    deps.log?.('earnings_driver_live_context_missing', null);
    return saved();
  } else if (live.firstWeek !== null && live.firstWeek > weekStart) {
    return saved();
  } else {
    const statement = liveStatementFor(weekStart, stops, live, page.rule);
    result = liveDriverPage(page, weekStart, statement, live, new Date(now()).toISOString());
  }
  remember(cacheKey, now(), result);
  return result;
}
