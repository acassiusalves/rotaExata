// Converte documentos de rota do Firestore em paradas da semana (puro, sem I/O).
import { createHash } from 'node:crypto';
import { sourceStopKey, timestampIso } from '../../../../functions/src/earnings-source-adapter.ts';
import { cashCentsOf } from '../../earnings/cash.ts';
import { addDays, addressKey, isRouteDate, orderKeyOf, routeDayFromInstant, type WeeklyStopInput } from '../../earnings/weekly.ts';
import type { WeeklyLiveDistance, WeeklyLiveMark, WeeklyStopDetail } from '../../earnings/weekly-contract.ts';

export const WEEKLY_ROUTE_STATUSES = ['dispatched', 'in_progress', 'completed', 'completed_auto'] as const;

export type WeeklyRouteDoc = { id: string; data: Record<string, unknown> };
export type WeeklySourceStop = Omit<WeeklyStopInput, 'cancelled' | 'notOrder' | 'distanceMeters' | 'distanceNeedsReview' | 'manualFeeCents'> & {
  creditKey: string;
  // Só em falha com pedido: autorização de frete dada para quem não foi até o local (ver activeCreditKey).
  noVisitCreditKey?: string;
  addressKey: string | null;
  street: string | null;
  number: string | null;
  cep: string | null;
  state: string | null;
  // Só para a tela do financeiro: não entram no cálculo nem no extrato gravado.
  customerName: string | null;
  complement: string | null;
  driverNotes: string | null;
  // Ponto do mapa que a rota usou e alerta de endereço que ela marcou: base da medição de distância.
  lat: number | null;
  lng: number | null;
  addressAlert: boolean;
  // Gravidade e textos do alerta de endereço que a rota registrou ao ser montada (src/components/maps/RouteMap.tsx).
  addressSeverity: 'grave' | 'conferir' | null;
  addressIssues: string[];
  // Registro da tentativa no app (hora e fotos) e saída da rota depois dela: só para a caixa de detalhes do financeiro.
  recordedAt: string | null;
  deliveryPhotoUrl: string | null;
  attemptPhotoUrl: string | null;
  removedFromRouteAt: string | null;
  // Dinheiro recebido do cliente nesta parada, em centavos: só para o fechamento de caixa, nunca entra no extrato semanal.
  cashCents: number;
};
export type WeeklySourceDriver = { sourceUid: string; name: string; stops: WeeklySourceStop[] };

// A marcação da parada guarda a correção da tabela. O crédito excepcional tem sua própria
// marcação auditada, sem "|" (presente em toda chave de parada). Ele expira se a rota mudar
// de entregador, data, pedido ou resultado. Repetir a operação atualiza a mesma linha.
function creditKey(kind: WeeklyStopInput['status'] | 'no_visit', identity: unknown[]) {
  return 'credit:' + kind + ':' + createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

// Autorização que vale para a parada agora. A falha com pedido tem duas, conforme a ida ao local (a do app ou a corrigida
// pelo financeiro): corrigir a visita não faz o valor dado para um caso pagar o outro.
export function activeCreditKey(stop: WeeklySourceStop, mark: Pick<WeeklyLiveMark, 'wentToLocation'> | undefined): string {
  return stop.noVisitCreditKey && (mark?.wentToLocation ?? stop.wentToLocation) !== true ? stop.noVisitCreditKey : stop.creditKey;
}

// Mantém a capacidade original das RPCs mesmo em semanas com muitas tentativas.
export function weeklyMarkKeys(stops: WeeklySourceStop[], limit: number): [string[], string[]] {
  const keys = [...new Set(stops.flatMap(stop => [stop.stopKey, stop.creditKey, stop.noVisitCreditKey].filter((key): key is string => !!key)))];
  return [keys.slice(0, limit), keys.slice(limit)];
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown, max = 300): string | null {
  return typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : null;
}
function httpsUrl(value: unknown): string | null {
  const url = text(value, 2000);
  return url && url.startsWith('https://') ? url : null;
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

// A semana e o dia de cada entrega seguem a data planejada da rota (o dia escolhido ao montá-la), no fuso de São Paulo,
// mesmo que o entregador conclua a parada em outro dia. A janela tem um dia de folga em cada ponta para o plannedDate
// gravado como instante ou como texto com hora; o filtro exato da semana fica em weeklySourceFromRoutes.
export function weeklyRouteWindow(weekStart: string) {
  return {
    fromMs: Date.parse(addDays(weekStart, -1) + 'T00:00:00.000Z'),
    toMs: Date.parse(addDays(weekStart, 8) + 'T00:00:00.000Z'),
    fromDay: addDays(weekStart, -1),
    // Exclusivo: '2026-11-29T10:00:00Z' < '2026-12-01', então texto com hora no domingo também entra.
    toDay: addDays(weekStart, 8),
  };
}

export function weeklySourceFromRoutes(routes: WeeklyRouteDoc[], weekStart: string): WeeklySourceDriver[] {
  const weekEnd = addDays(weekStart, 6);
  const drivers = new Map<string, WeeklySourceDriver>();
  for (const route of routes) {
    const data = route.data;
    const status = text(data.status, 40);
    const driverUid = text(data.driverId, 128);
    const plannedDay = routeDayOf(data.plannedDate);
    if (!status || !(WEEKLY_ROUTE_STATUSES as readonly string[]).includes(status) || !driverUid || !plannedDay) continue;
    // Só rota planejada na semana; todas as paradas dela contam no dia planejado.
    if (plannedDay < weekStart || plannedDay > weekEnd) continue;
    const driver = drivers.get(driverUid) ?? { sourceUid: driverUid, name: text(record(data.driverInfo).name, 200) ?? 'Entregador sem nome', stops: [] };
    const stops = Array.isArray(data.stops) ? data.stops : [];
    const orderCounts = new Map<string, number>();
    for (const value of stops) {
      const order = orderKeyOf(text(record(value).orderNumber, 60));
      if (order) orderCounts.set(order, (orderCounts.get(order) ?? 0) + 1);
    }
    stops.forEach((value, index) => {
      const stop = record(value);
      const delivery = stop.deliveryStatus === 'completed' || stop.deliveryStatus === 'failed' ? stop.deliveryStatus : 'open';
      // Parada tirada da rota depois da tentativa (ex.: falha devolvida para reentrega) continua contando: o entregador fez a
      // viagem. Só a parada desvinculada sem resultado fica de fora.
      if (stop.unlinkedAt && delivery === 'open') return;
      // Parada sem id, pointCode nem placeId: o pedido único na rota identifica a parada mesmo se a ordem mudar;
      // só sem pedido (ou com pedido repetido na rota) a chave cai para a posição.
      const order = orderKeyOf(text(stop.orderNumber, 60));
      const fallbackKey = order && orderCounts.get(order) === 1 ? 'order:' + order : 'index:' + index;
      const street = text(stop.rua) ?? text(stop.street);
      const cep = text(stop.cep, 20) ?? text(stop.zipCode, 20);
      const sourceKey = sourceStopKey(stop);
      const stopKey = route.id + '|' + (sourceKey ?? fallbackKey);
      // Sem pedido e sem id, a chave é a posição na rota: cliente e endereço entram na identidade do frete avulso, para ele
      // não passar para outra parada que venha a ocupar o mesmo lugar.
      const identity = [driverUid, plannedDay, stopKey, ...(order ? [order] : sourceKey ? [''] : ['', text(stop.customerName, 200), street, cep, stop.lat ?? null, stop.lng ?? null])];
      driver.stops.push({
        stopKey,
        creditKey: creditKey(delivery, identity),
        ...(order && delivery === 'failed' ? { noVisitCreditKey: creditKey('no_visit', identity) } : {}),
        routeId: route.id,
        routeCode: text(data.code, 40),
        routeDate: plannedDay,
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
        customerName: text(stop.customerName, 200),
        complement: text(stop.complemento, 200) ?? text(stop.complement, 200),
        driverNotes: text(stop.driverNotes, 4000),
        ...routePointOf(stop),
        addressAlert: stop.hasValidationIssues === true || stop.addressSeverity === 'grave' || stop.addressSeverity === 'conferir',
        addressSeverity: stop.addressSeverity === 'conferir' ? 'conferir' : stop.addressSeverity === 'grave' || stop.hasValidationIssues === true ? 'grave' : null,
        addressIssues: Array.isArray(stop.validationIssues)
          ? stop.validationIssues.filter((item): item is string => typeof item === 'string' && !!item.trim()).slice(0, 5).map(item => item.trim().slice(0, 200))
          : [],
        recordedAt: delivery === 'open' ? null : timestampIso(stop.completedAt),
        deliveryPhotoUrl: delivery === 'completed' ? httpsUrl(stop.photoUrl) : null,
        attemptPhotoUrl: delivery === 'failed' ? httpsUrl(stop.attemptPhotoUrl) : null,
        removedFromRouteAt: stop.unlinkedAt ? timestampIso(stop.unlinkedAt) : null,
        cashCents: cashCentsOf(stop.payments),
      });
    });
    drivers.set(driverUid, driver);
  }
  return [...drivers.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

function routePointOf(stop: Record<string, unknown>): { lat: number | null; lng: number | null } {
  const { lat, lng } = stop;
  const valid = typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)
    && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  return valid ? { lat, lng } : { lat: null, lng: null };
}

function metersBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (value: number) => value * Math.PI / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

// Paradas do mesmo endereço (rua + CEP) com pontos mais distantes que isto entre si: um dos pinos pode estar errado.
export const ROUTE_POINT_SPREAD_METERS = 300;

// Ponto da rota para medir um endereço: o da primeira parada com coordenada válida. Pede conferência quando a rota marcou
// alerta no endereço ou quando os pontos das paradas desse endereço divergem; sem ponto, a medição geocodifica o texto.
export function routePointFor(stops: WeeklySourceStop[], addressKey: string): { point: { lat: number; lng: number } | null; review: boolean } {
  const same = stops.filter(stop => stop.addressKey === addressKey);
  const points = same.flatMap(stop => stop.lat !== null && stop.lng !== null ? [{ lat: stop.lat, lng: stop.lng }] : []);
  const point = points[0] ?? null;
  const spread = !!point && points.some(other => metersBetween(point, other) > ROUTE_POINT_SPREAD_METERS);
  return { point, review: same.some(stop => stop.addressAlert) || spread };
}

// Endereço completo da parada numa linha: rua, número e complemento · bairro · cidade - UF · CEP.
export function stopAddressLine(
  stop: Pick<WeeklySourceStop, 'street' | 'number' | 'complement' | 'neighborhood' | 'city' | 'state' | 'cep'>,
): string | null {
  const street = [stop.street, stop.number].filter(Boolean).join(', ');
  const cep = (stop.cep ?? '').replace(/\D/g, '');
  const parts = [
    stop.complement ? (street ? street + ', ' + stop.complement : stop.complement) : street,
    stop.neighborhood,
    stop.city ? stop.city + (stop.state ? ' - ' + stop.state : '') : null,
    cep.length === 8 ? 'CEP ' + cep.slice(0, 5) + '-' + cep.slice(5) : null,
  ].filter((part): part is string => !!part);
  return parts.length ? parts.join(' · ') : null;
}

// Nome do cliente, endereço, observação do entregador e registro da tentativa por parada, para a tela do financeiro.
export function stopDetailsOf(stops: WeeklySourceStop[]): Record<string, WeeklyStopDetail> {
  return Object.fromEntries(stops.map(stop => [stop.stopKey, {
    customerName: stop.customerName, address: stopAddressLine(stop), driverNotes: stop.driverNotes,
    recordedAt: stop.recordedAt, deliveryPhotoUrl: stop.deliveryPhotoUrl, attemptPhotoUrl: stop.attemptPhotoUrl,
    removedFromRouteAt: stop.removedFromRouteAt,
  }]));
}

export function applyWeeklyOverrides(
  stops: WeeklySourceStop[], marks: WeeklyLiveMark[], distances: WeeklyLiveDistance[],
): WeeklyStopInput[] {
  const markBy = new Map(marks.map(mark => [mark.stopKey, mark]));
  const distanceBy = new Map(distances.map(distance => [distance.addressKey, distance]));
  return stops.map(stop => {
    const mark = markBy.get(stop.stopKey);
    const credit = markBy.get(activeCreditKey(stop, mark));
    const distance = stop.addressKey ? distanceBy.get(stop.addressKey) : undefined;
    const {
      creditKey: _creditKey, noVisitCreditKey: _noVisitKey, addressKey: _key, street: _street, number: _number, cep: _cep, state: _state,
      customerName: _customer, complement: _complement, driverNotes: _driverNotes,
      lat: _lat, lng: _lng, addressAlert: _alert, addressSeverity: _severity, addressIssues: _issues,
      recordedAt: _recorded, deliveryPhotoUrl: _deliveryPhoto, attemptPhotoUrl: _attemptPhoto, removedFromRouteAt: _removed, cashCents: _cash, ...base
    } = stop;
    return {
      ...base,
      wentToLocation: stop.status === 'failed' ? (mark && mark.wentToLocation !== null ? mark.wentToLocation : stop.wentToLocation) : null,
      cancelled: mark?.cancelled ?? false,
      notOrder: mark?.notOrder ?? false,
      manualFeeCents: mark?.manualFeeCents ?? null,
      ...(credit?.manualFeeCents != null ? { manualCreditCents: credit.manualFeeCents } : {}),
      distanceMeters: distance?.distanceMeters ?? null,
      distanceNeedsReview: !!distance && (distance.cepDivergent || distance.travelMode === 'DRIVE'),
    };
  });
}
