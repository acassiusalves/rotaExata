// Orquestra a semana: rotas do Firestore + marcações, distâncias, adiantamentos e fechamentos do Supabase.
import { createHash } from 'node:crypto';
import { addDays, claimsOrder, computeWeeklyStatement, isExtraFee, mondayOf, orderKeyOf, weeklyFeeMode, type WeeklyPolicy, type WeeklyStatement, type WeeklyStopResult } from '../../earnings/weekly.ts';
import { policyFromRule, WEEKLY_RULE_IN_FORCE_V1, weeklyRuleDefinitionSchema, type WeeklyRuleInForce } from '../../earnings/weekly-rule.ts';
import type { DriverWallet } from '../../earnings/driver-wallet.ts';
import { weekStartSchema } from '../../earnings/weekly-contract.ts';
import type {
  WeeklyAddressReason, WeeklyAddressRow, WeeklyCommand, WeeklyContext, WeeklyDriverPage, WeeklyDriverView, WeeklyDriverWeek, WeeklyReviewSummary, WeeklyRouteTrace,
  WeeklyFeeSource, WeeklyRelatedFees, WeeklyStopReview, WeeklyWeekView,
} from '../../earnings/weekly-contract.ts';
import type { DistanceAddress, DistanceMeasurement, RouteTrace } from './distance.ts';
import {
  activeCreditKey, applyWeeklyOverrides, routePointFor, stopAddressLine, stopDetailsOf, weeklyMarkKeys, weeklySourceFromRoutes, type WeeklyRouteDoc, type WeeklySourceDriver,
} from './weekly-source.ts';
import { EarningsError } from './transport.ts';

export type WeeklyRpc = <T>(name: string, body: Record<string, unknown>) => Promise<T>;
type FeeRow = WeeklyFeeSource & { orderKey: string; stopKey: string };
export type WeeklyDeps = {
  readRoutes: (weekStart: string) => Promise<WeeklyRouteDoc[]>;
  readFeeSources?: (weekStart: string, orders: string[]) => Promise<FeeRow[]>;
  rpc: WeeklyRpc;
  measure: (address: DistanceAddress) => Promise<DistanceMeasurement>;
  // Trajeto com as rotas alternativas, para o diálogo "Ver no mapa".
  trace?: (address: DistanceAddress) => Promise<RouteTrace>;
  now?: () => number;
};
type LoadedWeek = { weekStart: string; source: WeeklySourceDriver[]; context: WeeklyContext; rule: WeeklyRuleInForce; policy: WeeklyPolicy };

// Regra da semana vinda do banco. Sem versão publicada (ou banco anterior às regras), vale a versão 1. Uma definição
// gravada que não passa na validação para a tela em vez de calcular pagamento com regra quebrada.
export function ruleInForce(raw: WeeklyContext['rule']): WeeklyRuleInForce {
  if (!raw) return WEEKLY_RULE_IN_FORCE_V1;
  const definition = weeklyRuleDefinitionSchema.safeParse(raw.definition);
  if (!definition.success || !Number.isInteger(raw.version) || raw.version < 1) throw new EarningsError(503, 'earnings_weekly_rule_invalid');
  return { version: raw.version, effectiveWeek: raw.effectiveWeek, definition: definition.data };
}

// Só parada que paga pela faixa de distância (Goiânia e Aparecida) e não tem taxa manual precisa do Maps. Cidade de
// taxa fixa, cidade fora da tabela e parada que não paga não gastam chamada nem aparecem em "Endereços para revisar".
function needsDistance(stop: WeeklyStopResult): boolean {
  return stop.payable && (stop.feeReason === 'distance_band' || stop.feeReason === 'missing_distance');
}

// Endereços do entregador ao vivo que dependem de distância; entregador com semana fechada (sem extrato ao vivo) não tem.
function addressRows(source: WeeklySourceDriver, statement: WeeklyStatement | undefined, context: WeeklyContext): WeeklyAddressRow[] {
  if (!statement) return [];
  const wanted = new Set(statement.days.flatMap(day => day.stops).filter(needsDistance).map(stop => stop.stopKey));
  const rows = new Map<string, WeeklyAddressRow>();
  for (const stop of source.stops) {
    if (!wanted.has(stop.stopKey) || !stop.addressKey || !stop.street || !stop.cep || !stop.city) continue;
    const row = rows.get(stop.addressKey);
    if (row) { row.stopKeys.push(stop.stopKey); continue; }
    const distance = context.distances.find(item => item.addressKey === stop.addressKey);
    rows.set(stop.addressKey, {
      addressKey: stop.addressKey, stopKeys: [stop.stopKey], street: stop.street, cep: stop.cep, city: stop.city,
      distanceMeters: distance?.distanceMeters ?? null, status: distance?.status ?? 'missing',
      travelMode: distance?.travelMode ?? null, cepDivergent: distance?.cepDivergent ?? false,
      reasons: [], routeAlert: null, routeIssues: [],
    });
  }
  for (const row of rows.values()) {
    const same = source.stops.filter(stop => stop.addressKey === row.addressKey);
    const severities = same.map(stop => stop.addressSeverity);
    row.routeAlert = severities.includes('grave') ? 'grave' : severities.includes('conferir') ? 'conferir' : null;
    row.routeIssues = [...new Set(same.flatMap(stop => stop.addressIssues))].slice(0, 5);
    row.reasons = addressReasons(row, routePointFor(source.stops, row.addressKey).review && !row.routeAlert);
  }
  return [...rows.values()];
}

// Motivos, em ordem de importância. Distância digitada pelo financeiro resolve o endereço, seja qual for o aviso.
function addressReasons(row: WeeklyAddressRow, pinsApart: boolean): WeeklyAddressReason[] {
  if (row.status === 'manual') return [];
  const reasons: WeeklyAddressReason[] = [];
  if (row.status === 'missing') reasons.push('not_measured');
  if (row.status === 'failed') reasons.push('maps_failed');
  if (row.routeAlert && (row.status === 'missing' || row.cepDivergent)) reasons.push('route_alert');
  if (pinsApart && (row.status === 'missing' || row.cepDivergent)) reasons.push('pins_apart');
  if (row.cepDivergent && !row.routeAlert && !pinsApart) reasons.push('cep_divergent');
  if (row.status === 'measured' && row.travelMode === 'DRIVE') reasons.push('measured_by_car');
  return reasons;
}

export async function loadWeek(deps: WeeklyDeps, weekStart: string): Promise<LoadedWeek> {
  if (!weekStartSchema.safeParse(weekStart).success) throw new EarningsError(422, 'earnings_invalid_weekly_request');
  const source = weeklySourceFromRoutes(await deps.readRoutes(weekStart), weekStart);
  const [stopKeys, more] = weeklyMarkKeys(source.flatMap(driver => driver.stops), 5000);
  const addressKeys = [...new Set(source.flatMap(driver => driver.stops.map(stop => stop.addressKey).filter((key): key is string => !!key)))];
  const read = (keys: string[]) => deps.rpc<WeeklyContext>('rota_earnings_weekly_context', {
    p_week_start: weekStart, p_source_uids: source.map(driver => driver.sourceUid), p_stop_keys: keys, p_address_keys: addressKeys,
  });
  const context = await read(stopKeys);
  if (more.length) context.marks = [...context.marks, ...(await read(more)).marks];
  const rule = ruleInForce(context.rule);
  return { weekStart, source, context, rule, policy: policyFromRule(rule.version, rule.definition) };
}

function statementFor(loaded: LoadedWeek, driver: WeeklySourceDriver, lostOrders: Iterable<string>): WeeklyStatement {
  const driverId = loaded.context.drivers.find(item => item.sourceUid === driver.sourceUid)?.driverId ?? null;
  const advances = loaded.context.advances
    .filter(advance => advance.driverId === driverId && advance.voidedAt === null)
    .map(advance => ({ id: advance.id, paidOn: advance.paidOn, cents: advance.cents, note: advance.note }));
  return computeWeeklyStatement({
    weekStart: loaded.weekStart,
    stops: applyWeeklyOverrides(driver.stops, loaded.context.marks, loaded.context.distances),
    advances: driverId ? advances : [],
    paidBefore: [...loaded.context.paidBefore, ...lostOrders],
  }, loaded.policy);
}

type OrderClaim = { priority: number; routeDate: string; sequence: number; sourceUid: string };

// Quem fica com o pedido entre os entregadores ao vivo: entregue vence ida ao local, depois a rota mais antiga,
// a menor posição na rota e, por último, o uid (para o resultado não depender da ordem da fonte).
function claimBeats(a: OrderClaim, b: OrderClaim): boolean {
  if (a.priority !== b.priority) return a.priority > b.priority;
  if (a.routeDate !== b.routeDate) return a.routeDate < b.routeDate;
  if (a.sequence !== b.sequence) return a.sequence < b.sequence;
  return a.sourceUid < b.sourceUid;
}

function payableStops(statement: WeeklyStatement) {
  return statement.days.flatMap(day => day.stops).filter(claimsOrder);
}

type FrozenClaim = { paidOn: string | null; ownerUid: string | null; closed: boolean };

// Extratos ao vivo da semana (por sourceUid), sem entregador com semana fechada. Cada pedido paga uma vez só
// entre todos os entregadores: o extrato fechado de outro entregador e o vencedor entre os ao vivo ficam com ele.
// A semana reaberta depois de fechar continua dona dos pedidos do último extrato salvo (o dinheiro já saiu):
// é recalculada ao vivo para o próprio entregador, mas os outros não ficam com esses pedidos.
export function liveStatements(loaded: LoadedWeek): Map<string, WeeklyStatement> {
  const { context } = loaded;
  const frozenUids = new Set<string>();
  const frozenClaims = new Map<string, FrozenClaim>();
  for (const closing of context.closings) {
    const owns = closing.status === 'closed' || closing.closedBefore === true;
    if (!owns || !closing.statement) continue;
    const uid = context.drivers.find(item => item.driverId === closing.driverId)?.sourceUid ?? null;
    if (uid && closing.status === 'closed') frozenUids.add(uid);
    const paidOn = new Map<string, string>();
    for (const day of Array.isArray(closing.statement.days) ? closing.statement.days : []) {
      for (const stop of day.stops ?? []) if (claimsOrder(stop)) paidOn.set(stop.orderKey!, stop.routeDate);
    }
    for (const orderKey of Array.isArray(closing.statement.paidOrders) ? closing.statement.paidOrders : []) {
      // O banco não deixa dois donos; se acontecer, o fechamento fechado vence o reaberto (independe da ordem da lista).
      if (frozenClaims.get(orderKey)?.closed && closing.status !== 'closed') continue;
      frozenClaims.set(orderKey, { paidOn: paidOn.get(orderKey) ?? null, ownerUid: uid, closed: closing.status === 'closed' });
    }
  }

  const firstPass = new Map<string, WeeklyStatement>();
  for (const driver of loaded.source) {
    if (!frozenUids.has(driver.sourceUid)) firstPass.set(driver.sourceUid, statementFor(loaded, driver, []));
  }
  const winners = new Map<string, OrderClaim>();
  for (const [sourceUid, statement] of firstPass) {
    for (const stop of payableStops(statement)) {
      const priority = stop.status === 'completed' ? 2 : stop.status === 'failed' ? 1 : 0;
      const claim = { priority, routeDate: stop.routeDate, sequence: stop.sequence, sourceUid };
      const current = winners.get(stop.orderKey!);
      if (!current || claimBeats(claim, current)) winners.set(stop.orderKey!, claim);
    }
  }

  const result = new Map<string, WeeklyStatement>();
  for (const [sourceUid, statement] of firstPass) {
    const lost = new Map<string, string | null>();
    for (const stop of payableStops(statement)) {
      const orderKey = stop.orderKey!;
      const claim = frozenClaims.get(orderKey);
      if (claim && claim.ownerUid !== sourceUid) lost.set(orderKey, claim.paidOn);
      else if (!claim && winners.get(orderKey)!.sourceUid !== sourceUid) lost.set(orderKey, winners.get(orderKey)!.routeDate);
    }
    const again = lost.size ? statementFor(loaded, loaded.source.find(item => item.sourceUid === sourceUid)!, lost.keys()) : statement;
    for (const stop of again.days.flatMap(day => day.stops)) {
      if (!stop.orderKey || stop.paidElsewhereOn !== null) continue;
      if (stop.classification === 'paid_elsewhere') stop.paidElsewhereOn = lost.get(stop.orderKey) ?? null;
      if (isExtraFee(stop)) {
        stop.paidElsewhereOn = frozenClaims.get(stop.orderKey)?.paidOn ?? winners.get(stop.orderKey)?.routeDate ?? null;
      }
    }
    result.set(sourceUid, again);
  }
  return result;
}

// Um entregador sem semana fechada sai do mapa; só um entregador fechado cai no cálculo avulso (a RPC recusa gravar nele).
export function liveStatement(loaded: LoadedWeek, driver: WeeklySourceDriver): WeeklyStatement {
  return liveStatements(loaded).get(driver.sourceUid) ?? statementFor(loaded, driver, []);
}

// Conferência de cada pedido do extrato: vale enquanto a taxa e a situação forem as que a equipe conferiu; se mudarem,
// o pedido volta a "a conferir" (changed) para ninguém fechar um valor que não viu.
export function stopReviews(statement: WeeklyStatement, driverId: string | null, context: WeeklyContext): {
  reviews: Record<string, WeeklyStopReview>; summary: WeeklyReviewSummary;
} {
  const rows = new Map((context.reviews ?? []).filter(row => row.driverId === driverId).map(row => [row.stopKey, row]));
  const reviews: Record<string, WeeklyStopReview> = {};
  const summary: WeeklyReviewSummary = { total: 0, confirmed: 0, pending: 0, disputed: 0 };
  for (const stop of statement.days.flatMap(day => day.stops)) {
    const row = driverId ? rows.get(stop.stopKey) : undefined;
    const changed = !!row && (row.feeCents !== stop.feeCents || row.classification !== stop.classification);
    const status = !row || changed ? 'pending' : row.status;
    reviews[stop.stopKey] = { status, changed, actorName: row?.actorName ?? null, updatedAt: row?.updatedAt ?? null, note: row?.note ?? null };
    summary.total++;
    summary[status]++;
  }
  return { reviews, summary };
}

// Origem e valor dos fretes. A reserva do pedido continua em paidBefore.
async function previousFees(deps: WeeklyDeps, loaded: LoadedWeek, order?: string) {
  if (!loaded.context.enabled || !deps.readFeeSources) return [];
  const keys = order ? [order] : [...new Set(loaded.source.flatMap(driver => driver.stops
    .map(stop => orderKeyOf(stop.orderNumber)).filter((key): key is string => !!key)))];
  return keys.length ? deps.readFeeSources(loaded.weekStart, keys) : [];
}

// A mesma lista serve à prévia e à validação do comando. Não inclui a própria parada.
function relatedFees(loaded: LoadedWeek, live: Map<string, WeeklyStatement>, previous: FeeRow[]) {
  const byOrder = new Map<string, FeeRow[]>();
  function add(row: FeeRow) {
    const rows = byOrder.get(row.orderKey) ?? [];
    rows.push(row);
    byOrder.set(row.orderKey, rows);
  }
  function collect(statement: WeeklyStatement, driverName: string) {
    for (const day of statement.days) for (const stop of day.stops) {
      if (!stop.payable || !stop.orderKey) continue;
      const { orderKey, stopKey, routeDate, routeCode, feeCents } = stop;
      add({ orderKey, stopKey, routeDate, routeCode, driverName, feeCents, extra: isExtraFee(stop) });
    }
  }
  previous.forEach(add);
  for (const [uid, statement] of live) {
    const name = loaded.context.drivers.find(driver => driver.sourceUid === uid)?.name
      ?? loaded.source.find(driver => driver.sourceUid === uid)?.name;
    collect(statement, name ?? 'Entregador sem nome');
  }
  for (const closing of loaded.context.closings) {
    if (closing.status !== 'closed') continue;
    collect(closing.statement, loaded.context.drivers.find(driver => driver.driverId === closing.driverId)?.name ?? 'Entregador sem nome');
  }
  return (stop: WeeklyStopResult): WeeklyRelatedFees | undefined => {
    const other = byOrder.get(stop.orderKey ?? '')?.filter(row => row.stopKey !== stop.stopKey);
    if (!other?.length) return;
    other.sort((a, b) => a.routeDate.localeCompare(b.routeDate) || a.stopKey.localeCompare(b.stopKey));
    const items = other.map(({ driverName, routeDate, routeCode, feeCents, extra }) => ({ driverName, routeDate, routeCode, feeCents, extra }));
    const version = createHash('sha256').update(JSON.stringify([other.map(row => row.stopKey), items])).digest('hex');
    return { items, version };
  };
}

export function weekView(loaded: LoadedWeek, previous: FeeRow[] = []): WeeklyWeekView {
  const { context } = loaded;
  const live = liveStatements(loaded);
  const related = relatedFees(loaded, live, previous);
  const markByKey = new Map(context.marks.map(mark => [mark.stopKey, mark]));
  const drivers: WeeklyDriverView[] = loaded.source.map(driver => {
    const mapped = context.drivers.find(item => item.sourceUid === driver.sourceUid);
    const driverId = mapped?.driverId ?? null;
    const closing = context.closings.find(item => item.driverId === driverId) ?? null;
    const frozen = closing?.status === 'closed';
    const { statement: frozenStatement, driverId: _driverId, ...closingState } = closing ?? { statement: null, driverId: null };
    const statement = frozen && frozenStatement ? frozenStatement : live.get(driver.sourceUid) ?? liveStatement(loaded, driver);
    const review = stopReviews(statement, driverId, context);
    return {
      sourceUid: driver.sourceUid,
      driverId,
      name: mapped?.name ?? driver.name,
      statement,
      frozen,
      closing: closing ? closingState as WeeklyDriverView['closing'] : null,
      marks: context.marks.filter(mark => driver.stops.some(stop => stop.stopKey === mark.stopKey)),
      relatedFees: Object.fromEntries(statement.days.flatMap(day => day.stops.flatMap(stop => {
        const fees = related(stop);
        return fees ? [[stop.stopKey, fees]] : [];
      }))),
      credits: Object.fromEntries(driver.stops.flatMap(stop => {
        const mark = markByKey.get(activeCreditKey(stop, markByKey.get(stop.stopKey)));
        if (!mark || mark.driverId !== driverId) return [];
        const { manualFeeCents, updatedAt, reason } = mark;
        return [[stop.stopKey, { manualFeeCents, updatedAt, reason }]];
      })),
      advances: context.advances.filter(advance => advance.driverId === driverId),
      payouts: (context.payouts ?? []).filter(payout => payout.driverId === driverId),
      addresses: frozen ? [] : addressRows(driver, live.get(driver.sourceUid), context),
      stopDetails: stopDetailsOf(driver.stops),
      reviews: review.reviews,
      reviewSummary: review.summary,
    };
  });
  const missing = new Set(drivers.flatMap(driver => driver.addresses.filter(row => row.status === 'missing').map(row => row.addressKey)));
  return {
    weekStart: loaded.weekStart, weekEnd: addDays(loaded.weekStart, 6), enabled: context.enabled, firstWeek: context.firstWeek,
    drivers: context.enabled ? drivers : [], missingDistances: context.enabled ? missing.size : 0, rule: loaded.rule,
  };
}

export async function readWeeklyWeek(deps: WeeklyDeps, weekStart: string): Promise<WeeklyWeekView> {
  const loaded = await loadWeek(deps, weekStart);
  // Uma falha só no histórico não deve esconder a semana nem sugerir que uma gravação falhou.
  // A autorização de um novo adicional continua exigindo a origem no servidor.
  let fees: FeeRow[];
  try {
    fees = await previousFees(deps, loaded);
  } catch (error) {
    if (!(error instanceof EarningsError) || error.status !== 503) throw error;
    return { ...weekView(loaded), feeHistoryUnavailable: true };
  }
  return weekView(loaded, fees);
}

// Trajeto da loja até uma parada da semana, com o mesmo destino da medição: o ponto da rota do endereço (primeiro pino
// válido das paradas com a mesma rua + CEP) e, sem ponto, a geocodificação do texto. Não grava nada.
export async function traceWeeklyStop(deps: WeeklyDeps, weekStart: string, stopKey: string): Promise<WeeklyRouteTrace> {
  const loaded = await loadWeek(deps, weekStart);
  if (!loaded.context.enabled) throw new EarningsError(503, 'earnings_weekly_paused');
  const weekStops = loaded.source.flatMap(driver => driver.stops);
  const stop = weekStops.find(item => item.stopKey === stopKey);
  if (!stop) throw new EarningsError(404, 'earnings_weekly_stop_not_found');
  if (!deps.trace) throw new EarningsError(503, 'earnings_weekly_maps_paused');
  const point = stop.addressKey ? routePointFor(weekStops, stop.addressKey).point
    : stop.lat !== null && stop.lng !== null ? { lat: stop.lat, lng: stop.lng } : null;
  if (!point && (!stop.street || !stop.city)) {
    return { stopKey, orderNumber: stop.orderNumber, address: stopAddressLine(stop), city: stop.city, status: 'failed', travelMode: 'TWO_WHEELER',
      destination: null, destinationSource: 'address', routes: [], shortestIndex: null, measured: null, failure: 'address_incomplete' };
  }
  const trace = await deps.trace({
    street: stop.street ?? '', number: stop.number, neighborhood: stop.neighborhood, city: stop.city ?? '', state: stop.state, cep: stop.cep ?? '', point,
  });
  if (trace.failure === 'maps_unavailable') throw new EarningsError(503, 'earnings_weekly_maps_paused');
  const shortest = trace.routes.reduce<number | null>((best, route, index) =>
    best === null || route.distanceMeters < trace.routes[best].distanceMeters ? index : best, null);
  const distance = stop.addressKey ? loaded.context.distances.find(item => item.addressKey === stop.addressKey) : undefined;
  return {
    stopKey, orderNumber: stop.orderNumber, address: stopAddressLine(stop), city: stop.city,
    status: trace.status, travelMode: trace.travelMode, destination: trace.destination, destinationSource: trace.destinationSource,
    routes: trace.routes, shortestIndex: shortest,
    measured: distance ? { distanceMeters: distance.distanceMeters, status: distance.status, travelMode: distance.travelMode } : null,
    failure: trace.failure,
  };
}

function driverOf(loaded: LoadedWeek, sourceUid: string) {
  const source = loaded.source.find(driver => driver.sourceUid === sourceUid);
  const driverId = loaded.context.drivers.find(driver => driver.sourceUid === sourceUid)?.driverId;
  if (!source) throw new EarningsError(404, 'earnings_weekly_driver_not_found');
  if (!driverId) throw new EarningsError(409, 'earnings_weekly_driver_unmapped_conflict');
  return { source, driverId };
}

async function setWeeklyFee(deps: WeeklyDeps, loaded: LoadedWeek, command: Extract<WeeklyCommand, { action: 'set_fee' }>) {
  const { source, driverId } = driverOf(loaded, command.sourceUid);
  const { context } = loaded;
  if (context.closings.some(row => row.driverId === driverId && row.status === 'closed')) {
    throw new EarningsError(409, 'earnings_weekly_closed_conflict');
  }
  const live = liveStatements(loaded);
  const stop = live.get(source.sourceUid)?.days.flatMap(day => day.stops).find(stop => stop.stopKey === command.stopKey);
  const raw = source.stops.find(item => item.stopKey === command.stopKey);
  if (!stop || !raw) throw new EarningsError(404, 'earnings_weekly_stop_not_found');
  const key = command.mode === 'replace' ? raw.stopKey
    : activeCreditKey(raw, context.marks.find(mark => mark.stopKey === raw.stopKey));
  const current = context.marks.find(mark => mark.stopKey === key);
  if (weeklyFeeMode(stop) !== command.mode || stop.orderKey !== command.expectedOrder
    || stop.feeCents !== command.expectedFee || (current?.updatedAt ?? null) !== command.expectedUpdatedAt
    || (current && current.driverId !== driverId) || (command.cents === null && current?.manualFeeCents == null)) {
    throw new EarningsError(409, 'earnings_weekly_fee_conflict');
  }
  if (command.cents !== null && (command.mode === 'redelivery' || command.expectedRelated)) {
    const related = relatedFees(loaded, live, stop.orderKey ? await previousFees(deps, loaded, stop.orderKey) : [])(stop);
    if (!related || related.version !== command.expectedRelated
      || (command.mode === 'redelivery' && !related.items.some(item => !item.extra))) {
      throw new EarningsError(409, 'earnings_weekly_fee_conflict');
    }
  }
  // Só a taxa muda. O cliente não controla a marcação da visita, cancelamento ou pedido.
  const next = {
    driverId, stopKey: key, cancelled: false, notOrder: false, wentToLocation: current?.wentToLocation ?? null,
    manualFeeCents: command.cents, reason: command.reason, updatedAt: '',
  };
  if (command.mode === 'unconfirmed' && command.cents !== null) {
    // Inclui a proposta no cálculo entre entregadores antes de gravar. Nunca cadastrar um
    // crédito sem baixa se outro lançamento já remunera o pedido.
    const other = [...live.values()].some(statement => payableStops(statement)
      .some(item => item.stopKey !== stop.stopKey && item.orderKey === stop.orderKey));
    const marks = [...context.marks.filter(mark => mark.stopKey !== key), next];
    const proposal = liveStatement({ ...loaded, context: { ...context, marks } }, source);
    if (other || !proposal.days.some(day => day.stops.some(item => item.stopKey === stop.stopKey && item.classification === 'manual_open'))) {
      throw new EarningsError(409, 'earnings_weekly_paid_order_conflict');
    }
  }
  await deps.rpc('rota_earnings_weekly_set_mark', {
    p_driver_id: driverId, p_week_start: command.weekStart, p_stop_key: key, p_cancelled: next.cancelled,
    p_not_order: next.notOrder, p_went_to_location: next.wentToLocation, p_manual_fee_cents: next.manualFeeCents,
    p_reason: next.reason,
  });
}

export const MEASURE_BUDGET_MS = 25_000;

export async function applyWeeklyCommand(deps: WeeklyDeps, role: string, command: WeeklyCommand): Promise<WeeklyWeekView> {
  const now = deps.now ?? Date.now;
  const started = now();
  const loaded = await loadWeek(deps, command.weekStart);
  if (!loaded.context.enabled) throw new EarningsError(503, 'earnings_weekly_paused');
  switch (command.action) {
    case 'measure_distances': {
      const live = liveStatements(loaded);
      const pending = new Map<string, WeeklyAddressRow & { stop: WeeklySourceDriver['stops'][number] }>();
      for (const driver of loaded.source) {
        for (const row of addressRows(driver, live.get(driver.sourceUid), loaded.context)) {
          if (row.status !== 'missing' || pending.has(row.addressKey)) continue;
          const stop = driver.stops.find(item => item.stopKey === row.stopKeys[0])!;
          pending.set(row.addressKey, { ...row, stop });
        }
      }
      let saved = 0;
      let mapsDown = false;
      const weekStops = loaded.source.flatMap(driver => driver.stops);
      for (const row of [...pending.values()].slice(0, command.limit)) {
        // Cada medição leva até 24 s (geocodificação, só sem ponto da rota, e duas rotas de 8 s): depois do orçamento não
        // começa outra, para a resposta sair dentro do maxDuration da rota (60 s). O resto fica para o próximo clique.
        if (saved > 0 && now() - started >= MEASURE_BUDGET_MS) break;
        const route = routePointFor(weekStops, row.addressKey);
        const measured = await deps.measure({
          street: row.street, number: row.stop.number, neighborhood: row.stop.neighborhood, city: row.city, state: row.stop.state, cep: row.cep,
          point: route.point,
        });
        // Erro do Maps (chave, cota, rede) não diz nada sobre o endereço: não grava e para; o botão "Medir" continua valendo.
        if (measured.failure === 'maps_unavailable') { mapsDown = true; break; }
        // "Distância a conferir" (cep_divergent) também quando a rota marcou alerta no endereço ou os pinos divergem.
        await deps.rpc('rota_earnings_weekly_save_distance', {
          p_address_key: row.addressKey, p_street: row.street, p_cep: row.cep.replace(/\D/g, ''), p_city: row.city,
          p_distance_meters: measured.distanceMeters, p_travel_mode: measured.travelMode, p_geocoded_cep: measured.geocodedCep,
          p_cep_divergent: measured.cepDivergent || (measured.status === 'measured' && route.review),
          p_status: measured.status, p_failure: measured.failure, p_reason: null,
        });
        saved++;
      }
      if (mapsDown && saved === 0) throw new EarningsError(503, 'earnings_weekly_maps_paused');
      break;
    }
    case 'set_distance': {
      const live = liveStatements(loaded);
      const row = loaded.source.flatMap(driver => addressRows(driver, live.get(driver.sourceUid), loaded.context))
        .find(item => item.addressKey === command.addressKey);
      if (!row) throw new EarningsError(422, 'earnings_invalid_weekly_request');
      await deps.rpc('rota_earnings_weekly_save_distance', {
        p_address_key: row.addressKey, p_street: row.street, p_cep: row.cep.replace(/\D/g, ''), p_city: row.city,
        p_distance_meters: command.distanceMeters, p_travel_mode: 'MANUAL', p_geocoded_cep: null,
        p_cep_divergent: false, p_status: 'manual', p_failure: null, p_reason: command.reason,
      });
      break;
    }
    case 'set_fee':
      await setWeeklyFee(deps, loaded, command);
      break;
    case 'set_mark': {
      const { source, driverId } = driverOf(loaded, command.sourceUid);
      if (!source.stops.some(stop => stop.stopKey === command.stopKey)) throw new EarningsError(422, 'earnings_invalid_weekly_request');
      await deps.rpc('rota_earnings_weekly_set_mark', {
        p_driver_id: driverId, p_week_start: command.weekStart, p_stop_key: command.stopKey, p_cancelled: command.cancelled,
        p_not_order: command.notOrder, p_went_to_location: command.wentToLocation, p_manual_fee_cents: command.manualFeeCents,
        p_reason: command.reason,
      });
      break;
    }
    case 'add_advance': {
      const { driverId } = driverOf(loaded, command.sourceUid);
      if (mondayOf(command.paidOn) !== command.weekStart) throw new EarningsError(422, 'earnings_invalid_weekly_request');
      await deps.rpc('rota_earnings_weekly_add_advance', {
        p_driver_id: driverId, p_paid_on: command.paidOn, p_cents: command.cents, p_note: command.note, p_request_id: command.requestId,
      });
      break;
    }
    case 'void_advance':
      await deps.rpc('rota_earnings_weekly_void_advance', { p_advance_id: command.advanceId, p_reason: command.reason });
      break;
    case 'save': {
      const { source, driverId } = driverOf(loaded, command.sourceUid);
      const statement = liveStatement(loaded, source);
      if (command.close && statement.provisional) throw new EarningsError(422, 'earnings_invalid_weekly_provisional');
      // Fechar exige a conferência completa com o entregador: todo pedido conferido, sem divergência nem valor mudado.
      if (command.close && stopReviews(statement, driverId, loaded.context).summary.confirmed !== statement.days.flatMap(day => day.stops).length) {
        throw new EarningsError(422, 'earnings_weekly_review_incomplete');
      }
      await deps.rpc('rota_earnings_weekly_save', {
        p_driver_id: driverId, p_week_start: command.weekStart, p_expected_revision: command.expectedRevision,
        p_close: command.close, p_statement: statement,
      });
      break;
    }
    case 'set_reviews': {
      const { source, driverId } = driverOf(loaded, command.sourceUid);
      const stops = new Map(liveStatement(loaded, source).days.flatMap(day => day.stops).map(stop => [stop.stopKey, stop]));
      const keys = [...new Set(command.stopKeys)];
      if (keys.some(key => !stops.has(key))) throw new EarningsError(422, 'earnings_invalid_weekly_request');
      // Grava a taxa e a situação que a equipe está vendo agora: se mudarem depois, a conferência deixa de valer.
      await deps.rpc('rota_earnings_weekly_set_reviews', {
        p_driver_id: driverId, p_week_start: command.weekStart, p_status: command.status, p_note: command.note,
        p_items: keys.map(key => ({ stopKey: key, feeCents: stops.get(key)!.feeCents, classification: stops.get(key)!.classification })),
      });
      break;
    }
    case 'reopen': {
      if (role !== 'admin' && role !== 'socio') throw new EarningsError(403, 'earnings_access_denied');
      const { driverId } = driverOf(loaded, command.sourceUid);
      await deps.rpc('rota_earnings_weekly_reopen', {
        p_driver_id: driverId, p_week_start: command.weekStart, p_expected_revision: command.expectedRevision, p_reason: command.reason,
      });
      break;
    }
    case 'pay_week': {
      const { driverId } = driverOf(loaded, command.sourceUid);
      // O valor não vem do comando: o banco paga o total do extrato fechado na revisão informada.
      await deps.rpc('rota_earnings_weekly_pay', {
        p_driver_id: driverId, p_week_start: command.weekStart, p_expected_revision: command.expectedRevision,
        p_method: command.method, p_paid_on: command.paidOn, p_reference: command.reference, p_request_id: command.requestId,
      });
      break;
    }
    case 'void_payout':
      if (role !== 'admin' && role !== 'socio') throw new EarningsError(403, 'earnings_access_denied');
      await deps.rpc('rota_earnings_weekly_void_payout', { p_payout_id: command.payoutId, p_reason: command.reason });
      break;
  }
  return readWeeklyWeek(deps, command.weekStart);
}

// Sem sourceUid lê a conta do próprio entregador; com ele, é o modo operador lendo o entregador do acesso.
// Normaliza o que o banco ainda não manda (payout, visitas ajustadas, bruto e fechamento por semana).
export async function readDriverWeekly(rpc: WeeklyRpc, weekStart: string | null, sourceUid: string | null = null): Promise<WeeklyDriverPage> {
  if (weekStart !== null && !weekStartSchema.safeParse(weekStart).success) throw new EarningsError(422, 'earnings_invalid_weekly_request');
  const page = sourceUid
    ? await rpc<RawDriverPage>('rota_earnings_weekly_assist_read', { p_source_uid: sourceUid, p_week_start: weekStart })
    : await rpc<RawDriverPage>('rota_earnings_weekly_driver_read', { p_week_start: weekStart });
  return normalizeDriverPage(page);
}

export type RawDriverPage = Omit<WeeklyDriverPage, 'rule' | 'payout' | 'adjustedVisits' | 'weeks'> & {
  rule?: WeeklyContext['rule'];
  payout?: WeeklyDriverPage['payout'];
  adjustedVisits?: string[];
  weeks?: Partial<WeeklyDriverWeek>[];
};

export function normalizeDriverPage(page: RawDriverPage): WeeklyDriverPage {
  return {
    ...page,
    // A nota do adiantamento é do financeiro: sai aqui também, para não depender de o banco já ter a correção.
    closing: page.closing ? { ...page.closing, statement: withoutAdvanceNotes(page.closing.statement) } : (page.closing ?? null),
    weeks: normalizeWeeks(page.weeks),
    rule: ruleInForce(page.rule),
    payout: page.payout ?? null,
    adjustedVisits: page.adjustedVisits ?? [],
  };
}

function withoutAdvanceNotes(statement: WeeklyStatement): WeeklyStatement {
  if (!statement || !Array.isArray(statement.advances)) return statement;
  return { ...statement, advances: statement.advances.map(({ note: _note, ...advance }) => advance) as WeeklyStatement['advances'] };
}

function normalizeWeeks(weeks: Partial<WeeklyDriverWeek>[] | undefined): WeeklyDriverWeek[] {
  return (weeks ?? []).map(week => ({
    ...week,
    grossCents: week.grossCents ?? null,
    closedAt: week.closedAt ?? null,
    payout: week.payout ?? null,
  }) as WeeklyDriverWeek);
}

export async function readDriverWallet(rpc: WeeklyRpc, sourceUid: string | null = null): Promise<DriverWallet> {
  const wallet = sourceUid
    ? await rpc<Partial<DriverWallet>>('rota_earnings_weekly_assist_wallet', { p_source_uid: sourceUid })
    : await rpc<Partial<DriverWallet>>('rota_earnings_weekly_driver_wallet', {});
  return { ...wallet, today: wallet.today as string, weeks: normalizeWeeks(wallet.weeks), advances: wallet.advances ?? [] };
}
