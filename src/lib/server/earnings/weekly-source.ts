// Converte documentos de rota do Firestore em paradas da semana (puro, sem I/O).
import { sourceStopKey, timestampIso } from '../../../../functions/src/earnings-source-adapter.ts';
import { addDays, addressKey, isRouteDate, orderKeyOf, routeDayFromInstant, type WeeklyStopInput } from '../../earnings/weekly.ts';
import type { AddressDistance, WeeklyMark } from '../../earnings/weekly-contract.ts';

export const WEEKLY_ROUTE_STATUSES = ['dispatched', 'in_progress', 'completed', 'completed_auto'] as const;

export type WeeklyRouteDoc = { id: string; data: Record<string, unknown> };
export type WeeklySourceStop = Omit<WeeklyStopInput, 'cancelled' | 'notOrder' | 'distanceMeters' | 'distanceNeedsReview' | 'manualFeeCents'> & {
  addressKey: string | null;
  street: string | null;
  number: string | null;
  cep: string | null;
  state: string | null;
};
export type WeeklySourceDriver = { sourceUid: string; name: string; stops: WeeklySourceStop[] };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown, max = 300): string | null {
  return typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : null;
}

// Mesma precedência de stopAddressFields (src/lib/stop-address.ts): o campo do endereço exibido, quando
// gravado (mesmo vazio), vence; senão o primeiro alias preenchido. Cidade vazia deixa a taxa a confirmar.
function shownCity(stop: Record<string, unknown>): string | null {
  return stop.addressCity != null ? text(stop.addressCity, 120) : text(stop.cidade, 120) ?? text(stop.city, 120);
}
function shownState(stop: Record<string, unknown>): string | null {
  return stop.addressState != null ? text(stop.addressState, 30) : text(stop.uf, 30) ?? text(stop.state, 30);
}

export function routeDayOf(plannedDate: unknown): string | null {
  if (typeof plannedDate === 'string' && isRouteDate(plannedDate)) return plannedDate;
  const iso = timestampIso(plannedDate);
  return iso ? routeDayFromInstant(iso) : null;
}

export function weeklySourceFromRoutes(routes: WeeklyRouteDoc[], weekStart: string): WeeklySourceDriver[] {
  const weekEnd = addDays(weekStart, 6);
  const drivers = new Map<string, WeeklySourceDriver>();
  for (const route of routes) {
    const data = route.data;
    const status = text(data.status, 40);
    const driverUid = text(data.driverId, 128);
    const routeDate = routeDayOf(data.plannedDate);
    if (!status || !(WEEKLY_ROUTE_STATUSES as readonly string[]).includes(status) || !driverUid || !routeDate) continue;
    if (routeDate < weekStart || routeDate > weekEnd) continue;
    const driver = drivers.get(driverUid) ?? { sourceUid: driverUid, name: text(record(data.driverInfo).name, 200) ?? 'Entregador sem nome', stops: [] };
    const stops = Array.isArray(data.stops) ? data.stops : [];
    const orderCounts = new Map<string, number>();
    for (const value of stops) {
      const order = orderKeyOf(text(record(value).orderNumber, 60));
      if (order) orderCounts.set(order, (orderCounts.get(order) ?? 0) + 1);
    }
    stops.forEach((value, index) => {
      const stop = record(value);
      if (stop.unlinkedAt) return;
      // Parada sem id, pointCode nem placeId: o pedido único na rota identifica a parada mesmo se a ordem mudar;
      // só sem pedido (ou com pedido repetido na rota) a chave cai para a posição.
      const order = orderKeyOf(text(stop.orderNumber, 60));
      const fallbackKey = order && orderCounts.get(order) === 1 ? 'order:' + order : 'index:' + index;
      const delivery = stop.deliveryStatus === 'completed' || stop.deliveryStatus === 'failed' ? stop.deliveryStatus : 'open';
      const street = text(stop.rua) ?? text(stop.street);
      const cep = text(stop.cep, 20) ?? text(stop.zipCode, 20);
      driver.stops.push({
        stopKey: route.id + '|' + (sourceStopKey(stop) ?? fallbackKey),
        routeId: route.id,
        routeCode: text(data.code, 40),
        routeDate,
        sequence: index,
        orderNumber: text(stop.orderNumber, 60),
        city: shownCity(stop),
        neighborhood: text(stop.bairro, 120) ?? text(stop.neighborhood, 120),
        status: delivery,
        failureReason: delivery === 'failed' ? text(stop.failureReason, 60) : null,
        wentToLocation: delivery === 'failed' && typeof stop.wentToLocation === 'boolean' ? stop.wentToLocation : null,
        addressKey: addressKey(street, cep),
        street,
        number: text(stop.numero, 30) ?? text(stop.number, 30),
        cep,
        state: shownState(stop),
      });
    });
    drivers.set(driverUid, driver);
  }
  return [...drivers.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

export function applyWeeklyOverrides(
  stops: WeeklySourceStop[], marks: WeeklyMark[], distances: AddressDistance[],
): WeeklyStopInput[] {
  const markBy = new Map(marks.map(mark => [mark.stopKey, mark]));
  const distanceBy = new Map(distances.map(distance => [distance.addressKey, distance]));
  return stops.map(stop => {
    const mark = markBy.get(stop.stopKey);
    const distance = stop.addressKey ? distanceBy.get(stop.addressKey) : undefined;
    const { addressKey: _key, street: _street, number: _number, cep: _cep, state: _state, ...base } = stop;
    return {
      ...base,
      wentToLocation: stop.status === 'failed' ? (mark && mark.wentToLocation !== null ? mark.wentToLocation : stop.wentToLocation) : null,
      cancelled: mark?.cancelled ?? false,
      notOrder: mark?.notOrder ?? false,
      manualFeeCents: mark?.manualFeeCents ?? null,
      distanceMeters: distance?.distanceMeters ?? null,
      distanceNeedsReview: !!distance && (distance.cepDivergent || distance.travelMode === 'DRIVE'),
    };
  });
}
