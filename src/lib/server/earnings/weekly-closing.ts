// Orquestra a semana: rotas do Firestore + marcações, distâncias, adiantamentos e fechamentos do Supabase.
import { addDays, computeWeeklyStatement, mondayOf, type WeeklyStatement } from '../../earnings/weekly.ts';
import { weekStartSchema } from '../../earnings/weekly-contract.ts';
import type {
  WeeklyAddressRow, WeeklyCommand, WeeklyContext, WeeklyDriverPage, WeeklyDriverView, WeeklyWeekView,
} from '../../earnings/weekly-contract.ts';
import type { DistanceAddress, DistanceMeasurement } from './distance.ts';
import { applyWeeklyOverrides, weeklySourceFromRoutes, type WeeklyRouteDoc, type WeeklySourceDriver } from './weekly-source.ts';
import { EarningsError } from './transport.ts';

export type WeeklyRpc = <T>(name: string, body: Record<string, unknown>) => Promise<T>;
export type WeeklyDeps = {
  readRoutes: (weekStart: string) => Promise<WeeklyRouteDoc[]>;
  rpc: WeeklyRpc;
  measure: (address: DistanceAddress) => Promise<DistanceMeasurement>;
};
type LoadedWeek = { weekStart: string; source: WeeklySourceDriver[]; context: WeeklyContext };

function addressRows(source: WeeklySourceDriver, context: WeeklyContext): WeeklyAddressRow[] {
  const rows = new Map<string, WeeklyAddressRow>();
  for (const stop of source.stops) {
    if (!stop.addressKey || !stop.street || !stop.cep || !stop.city) continue;
    const row = rows.get(stop.addressKey);
    if (row) { row.stopKeys.push(stop.stopKey); continue; }
    const distance = context.distances.find(item => item.addressKey === stop.addressKey);
    rows.set(stop.addressKey, {
      addressKey: stop.addressKey, stopKeys: [stop.stopKey], street: stop.street, cep: stop.cep, city: stop.city,
      distanceMeters: distance?.distanceMeters ?? null, status: distance?.status ?? 'missing',
      travelMode: distance?.travelMode ?? null, cepDivergent: distance?.cepDivergent ?? false,
    });
  }
  return [...rows.values()];
}

export async function loadWeek(deps: WeeklyDeps, weekStart: string): Promise<LoadedWeek> {
  if (!weekStartSchema.safeParse(weekStart).success) throw new EarningsError(422, 'earnings_invalid_weekly_request');
  const source = weeklySourceFromRoutes(await deps.readRoutes(weekStart), weekStart);
  const stopKeys = source.flatMap(driver => driver.stops.map(stop => stop.stopKey));
  const addressKeys = [...new Set(source.flatMap(driver => driver.stops.map(stop => stop.addressKey).filter((key): key is string => !!key)))];
  const context = await deps.rpc<WeeklyContext>('rota_earnings_weekly_context', {
    p_week_start: weekStart, p_source_uids: source.map(driver => driver.sourceUid), p_stop_keys: stopKeys, p_address_keys: addressKeys,
  });
  return { weekStart, source, context };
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
  });
}

type OrderClaim = { delivered: boolean; routeDate: string; sequence: number; sourceUid: string };

// Quem fica com o pedido entre os entregadores ao vivo: entregue vence ida ao local, depois a rota mais antiga,
// a menor posição na rota e, por último, o uid (para o resultado não depender da ordem da fonte).
function claimBeats(a: OrderClaim, b: OrderClaim): boolean {
  if (a.delivered !== b.delivered) return a.delivered;
  if (a.routeDate !== b.routeDate) return a.routeDate < b.routeDate;
  if (a.sequence !== b.sequence) return a.sequence < b.sequence;
  return a.sourceUid < b.sourceUid;
}

function payableStops(statement: WeeklyStatement) {
  return statement.days.flatMap(day => day.stops).filter(stop => stop.payable && stop.orderKey);
}

// Extratos ao vivo da semana (por sourceUid), sem entregador com semana fechada. Cada pedido paga uma vez só
// entre todos os entregadores: o extrato fechado de outro entregador e o vencedor entre os ao vivo ficam com ele.
export function liveStatements(loaded: LoadedWeek): Map<string, WeeklyStatement> {
  const { context } = loaded;
  const frozenUids = new Set<string>();
  const frozenClaims = new Map<string, string | null>();
  for (const closing of context.closings) {
    if (closing.status !== 'closed' || !closing.statement) continue;
    const uid = context.drivers.find(item => item.driverId === closing.driverId)?.sourceUid;
    if (uid) frozenUids.add(uid);
    const paidOn = new Map<string, string>();
    for (const day of Array.isArray(closing.statement.days) ? closing.statement.days : []) {
      for (const stop of day.stops ?? []) if (stop.payable && stop.orderKey) paidOn.set(stop.orderKey, stop.routeDate);
    }
    for (const orderKey of Array.isArray(closing.statement.paidOrders) ? closing.statement.paidOrders : []) {
      frozenClaims.set(orderKey, paidOn.get(orderKey) ?? null);
    }
  }

  const firstPass = new Map<string, WeeklyStatement>();
  for (const driver of loaded.source) {
    if (!frozenUids.has(driver.sourceUid)) firstPass.set(driver.sourceUid, statementFor(loaded, driver, []));
  }
  const winners = new Map<string, OrderClaim>();
  for (const [sourceUid, statement] of firstPass) {
    for (const stop of payableStops(statement)) {
      const claim = { delivered: stop.classification === 'delivered', routeDate: stop.routeDate, sequence: stop.sequence, sourceUid };
      const current = winners.get(stop.orderKey!);
      if (!current || claimBeats(claim, current)) winners.set(stop.orderKey!, claim);
    }
  }

  const result = new Map<string, WeeklyStatement>();
  for (const [sourceUid, statement] of firstPass) {
    const lost = new Map<string, string | null>();
    for (const stop of payableStops(statement)) {
      const orderKey = stop.orderKey!;
      if (frozenClaims.has(orderKey)) lost.set(orderKey, frozenClaims.get(orderKey) ?? null);
      else if (winners.get(orderKey)!.sourceUid !== sourceUid) lost.set(orderKey, winners.get(orderKey)!.routeDate);
    }
    if (!lost.size) { result.set(sourceUid, statement); continue; }
    const again = statementFor(loaded, loaded.source.find(item => item.sourceUid === sourceUid)!, lost.keys());
    for (const stop of again.days.flatMap(day => day.stops)) {
      if (stop.classification === 'paid_elsewhere' && stop.paidElsewhereOn === null && stop.orderKey && lost.get(stop.orderKey)) {
        stop.paidElsewhereOn = lost.get(stop.orderKey)!;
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

export function weekView(loaded: LoadedWeek): WeeklyWeekView {
  const { context } = loaded;
  const live = liveStatements(loaded);
  const drivers: WeeklyDriverView[] = loaded.source.map(driver => {
    const mapped = context.drivers.find(item => item.sourceUid === driver.sourceUid);
    const driverId = mapped?.driverId ?? null;
    const closing = context.closings.find(item => item.driverId === driverId) ?? null;
    const frozen = closing?.status === 'closed';
    const { statement: frozenStatement, driverId: _driverId, ...closingState } = closing ?? { statement: null, driverId: null };
    return {
      sourceUid: driver.sourceUid,
      driverId,
      name: mapped?.name ?? driver.name,
      statement: frozen && frozenStatement ? frozenStatement : live.get(driver.sourceUid) ?? liveStatement(loaded, driver),
      frozen,
      closing: closing ? closingState as WeeklyDriverView['closing'] : null,
      marks: context.marks.filter(mark => driver.stops.some(stop => stop.stopKey === mark.stopKey)),
      advances: context.advances.filter(advance => advance.driverId === driverId),
      addresses: addressRows(driver, context),
    };
  });
  const missing = new Set(drivers.flatMap(driver => driver.addresses.filter(row => row.status === 'missing').map(row => row.addressKey)));
  return {
    weekStart: loaded.weekStart, weekEnd: addDays(loaded.weekStart, 6), enabled: context.enabled, firstWeek: context.firstWeek,
    drivers: context.enabled ? drivers : [], missingDistances: context.enabled ? missing.size : 0,
  };
}

export async function readWeeklyWeek(deps: WeeklyDeps, weekStart: string): Promise<WeeklyWeekView> {
  return weekView(await loadWeek(deps, weekStart));
}

function driverOf(loaded: LoadedWeek, sourceUid: string) {
  const source = loaded.source.find(driver => driver.sourceUid === sourceUid);
  const driverId = loaded.context.drivers.find(driver => driver.sourceUid === sourceUid)?.driverId;
  if (!source) throw new EarningsError(404, 'earnings_weekly_driver_not_found');
  if (!driverId) throw new EarningsError(409, 'earnings_weekly_driver_unmapped_conflict');
  return { source, driverId };
}

export async function applyWeeklyCommand(deps: WeeklyDeps, role: string, command: WeeklyCommand): Promise<WeeklyWeekView> {
  const loaded = await loadWeek(deps, command.weekStart);
  if (!loaded.context.enabled) throw new EarningsError(503, 'earnings_weekly_paused');
  switch (command.action) {
    case 'measure_distances': {
      const pending = new Map<string, WeeklyAddressRow & { stop: WeeklySourceDriver['stops'][number] }>();
      for (const driver of loaded.source) {
        for (const row of addressRows(driver, loaded.context)) {
          if (row.status !== 'missing' || pending.has(row.addressKey)) continue;
          const stop = driver.stops.find(item => item.stopKey === row.stopKeys[0])!;
          pending.set(row.addressKey, { ...row, stop });
        }
      }
      let saved = 0;
      let mapsDown = false;
      for (const row of [...pending.values()].slice(0, command.limit)) {
        const measured = await deps.measure({
          street: row.street, number: row.stop.number, neighborhood: row.stop.neighborhood, city: row.city, state: row.stop.state, cep: row.cep,
        });
        // Erro do Maps (chave, cota, rede) não diz nada sobre o endereço: não grava e para; o botão "Medir" continua valendo.
        if (measured.failure === 'maps_unavailable') { mapsDown = true; break; }
        await deps.rpc('rota_earnings_weekly_save_distance', {
          p_address_key: row.addressKey, p_street: row.street, p_cep: row.cep.replace(/\D/g, ''), p_city: row.city,
          p_distance_meters: measured.distanceMeters, p_travel_mode: measured.travelMode, p_geocoded_cep: measured.geocodedCep,
          p_cep_divergent: measured.cepDivergent, p_status: measured.status, p_failure: measured.failure, p_reason: null,
        });
        saved++;
      }
      if (mapsDown && saved === 0) throw new EarningsError(503, 'earnings_weekly_maps_paused');
      break;
    }
    case 'set_distance': {
      const row = loaded.source.flatMap(driver => addressRows(driver, loaded.context)).find(item => item.addressKey === command.addressKey);
      if (!row) throw new EarningsError(422, 'earnings_invalid_weekly_request');
      await deps.rpc('rota_earnings_weekly_save_distance', {
        p_address_key: row.addressKey, p_street: row.street, p_cep: row.cep.replace(/\D/g, ''), p_city: row.city,
        p_distance_meters: command.distanceMeters, p_travel_mode: 'MANUAL', p_geocoded_cep: null,
        p_cep_divergent: false, p_status: 'manual', p_failure: null, p_reason: command.reason,
      });
      break;
    }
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
      await deps.rpc('rota_earnings_weekly_save', {
        p_driver_id: driverId, p_week_start: command.weekStart, p_expected_revision: command.expectedRevision,
        p_close: command.close, p_statement: statement,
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
  }
  return readWeeklyWeek(deps, command.weekStart);
}

export async function readDriverWeekly(rpc: WeeklyRpc, weekStart: string | null): Promise<WeeklyDriverPage> {
  if (weekStart !== null && !weekStartSchema.safeParse(weekStart).success) throw new EarningsError(422, 'earnings_invalid_weekly_request');
  return rpc<WeeklyDriverPage>('rota_earnings_weekly_driver_read', { p_week_start: weekStart });
}
