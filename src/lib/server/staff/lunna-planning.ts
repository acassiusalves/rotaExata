import { FieldValue, Timestamp, type CollectionReference, type DocumentData, type DocumentReference,
  type DocumentSnapshot, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import { factsHash } from '../../../../functions/src/earnings-source-adapter.ts';
import { isValidOrigin } from '../../default-origin.ts';
import { getStopIdentityKey, stopHasExecution, poolStopKeys } from '../../route-stop-utils.ts';
import { stopAddressVersion } from '../../stop-address.ts';
import { routeDocumentId, staffPlannedPlaceSchema } from '../../staff/route-contract.ts';
import { lunnaPlanningOrderIdSchema, type PlanningAllocation, type StaffPlanBatch } from '../../staff/route-plan-contract.ts';
import type { PlaceValue } from '../../types';
import { EarningsError } from '../earnings/transport.ts';
import { servicePlanningStops, storedPlaces, type PoolVisibility } from './pool-state.ts';

export const LUNNA_PLANNING_STOPS = 'lunnaPlanningStops';
const planningStopId = /^lunna-[a-f0-9]{64}$/;
const planningEntrySchema = z.object({
  version: z.literal(1),
  orderId: lunnaPlanningOrderIdSchema,
  stopId: routeDocumentId,
  requestedRouteId: routeDocumentId,
  serviceId: routeDocumentId.nullable(),
  orderFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  // Queue records come from the Lunna order writer. Keep its complete display data
  // and validate only the fields that identify and position the stop.
  stop: staffPlannedPlaceSchema.pick({ id: true, lat: true, lng: true }).extend({
    address: z.string(),
    placeId: z.string(),
    orderNumber: z.string().min(1).max(2000),
    deliveryStatus: z.literal('pending'),
  }).passthrough(),
  queuedAt: z.instanceof(Timestamp),
  queuedBy: routeDocumentId,
});

export function planningEntry(document: DocumentSnapshot) {
  const parsed = planningEntrySchema.safeParse(document.data());
  if (!parsed.success || parsed.data.orderId !== document.id || parsed.data.stop.id !== parsed.data.stopId) return null;
  return { ...parsed.data, stop: parsed.data.stop as unknown as PlaceValue };
}

export function planningOrderFingerprint(order: DocumentData, clientData: DocumentData | undefined) {
  const addressFields = ['rua', 'numero', 'bairro', 'cidade', 'cep', 'complemento', 'uf', 'estado'];
  const clientFields = ['nome', 'telefone', 'codigo',
    ...(order.shipping?.destination === undefined ? addressFields : [])];
  const cadastroFields = clientData
    ? Object.fromEntries(clientFields.map(key => [key, clientData[key] ?? null])) : null;
  const input = [order.number, order.client?.id ?? null, order.client?.name ?? null,
    order.client?.phone ?? null, order.shipping ?? null, order.billing?.finalValue,
    order.items ?? [], order.complement?.notes ?? null, cadastroFields];
  return factsHash(JSON.parse(JSON.stringify(input)));
}

type QueuedWrite = (ref: DocumentReference, write: (ref: DocumentReference) => void) => void;
type Allocation = { entry: NonNullable<ReturnType<typeof planningEntry>>; order: DocumentSnapshot; queue: DocumentSnapshot };
type PlanningRoute = { stops: PlaceValue[]; metadata: { lunnaOrderIds: string[]; currentStopIndex: number } };
export type PlanningVisibility = PoolVisibility & { sourceRoute?: PoolVisibility['route'] };

export class PlanningOrderChangedError extends EarningsError {
  readonly stopId: string;

  constructor(stopId: string) {
    super(409, 'staff_planning_order_changed');
    this.stopId = stopId;
  }
}

function deny(code: string): never {
  throw new EarningsError(code === 'staff_access_denied' ? 403 : 409, code);
}

const requestedRouteId = (intent: PlanningAllocation) => intent.requestedRouteId ?? intent.targetRouteId;

export async function readPlanningSources(
  db: Firestore, tx: Transaction, intents: PlanningAllocation[], routeDocs: DocumentSnapshot[],
  visibility?: PlanningVisibility,
) {
  const routes = new Map(routeDocs.map(route => [route.id, route]));
  const ids = [...new Set(intents.map(requestedRouteId))];
  const missing = ids.filter(id => !routes.has(id));
  if (missing.length) {
    const snapshots = await tx.getAll(...missing.map(id => db.collection('routes').doc(id)));
    for (const snap of snapshots) routes.set(snap.id, snap);
  }
  const canRead = visibility?.sourceRoute ?? visibility?.route;
  for (const id of ids) {
    const source = routes.get(id)!;
    if (!source.exists) deny('staff_planning_stale');
    if (canRead && !canRead(source)) deny('staff_access_denied');
  }
  return routes;
}

function validateOrder(allocation: Allocation, client: DocumentData | undefined) {
  const { order, entry } = allocation;
  const data = order.data();
  const marker = data?.rotaExataPlanning;
  if (!data || marker?.version !== 1 || marker.stopId !== entry.stopId ||
      marker.requestedRouteId !== entry.requestedRouteId || marker.serviceId !== entry.serviceId) {
    deny('staff_planning_stale');
  }
  const logisticsStatus = data.logisticsStatus ?? data.complement?.logisticsStatus;
  const commercialStatus = data.workflowState?.currentStateName || data.workflowStateName || '';
  if (data.rotaExataRouteId || data.rotaExataServiceId ||
      (logisticsStatus && logisticsStatus !== 'pendente') || /cancelad|desist/i.test(String(commercialStatus)) ||
      data.number !== entry.stop.orderNumber || planningOrderFingerprint(data, client) !== entry.orderFingerprint) {
    throw new PlanningOrderChangedError(entry.stopId);
  }
}

function containsOrder(copies: PlaceValue[], point: PlaceValue) {
  const identity = getStopIdentityKey(point);
  return copies.some(stop => !stop.unlinkedAt && (stop.id === point.id || getStopIdentityKey(stop) === identity));
}

// The service lists the points unlinked from it. A pool copy left behind by one of them is not a pending delivery.
function livePool(route: DocumentSnapshot, service: DocumentSnapshot | undefined) {
  const unlinked: unknown = service?.get('unlinkedPoolStopKeys');
  const keys = new Set(Array.isArray(unlinked) ? unlinked : []);
  return storedPlaces(route, 'unassignedStops').filter(stop => !poolStopKeys(stop).some(key => keys.has(key)));
}

function orderNumbers(document: DocumentSnapshot, additions: PlaceValue[]) {
  const current: unknown = document.get('lunnaOrderIds');
  const numbers = Array.isArray(current) ? current.filter((value): value is string => typeof value === 'string') : [];
  return [...new Set([...numbers, ...additions.map(stop => stop.orderNumber!)])];
}

function planRoute(route: DocumentSnapshot, plan: StaffPlanBatch['existingPlans'][number], allocations: Allocation[]) {
  const stored = storedPlaces(route, 'stops');
  const latest = stored.filter(stop => !stop.unlinkedAt);
  const additions = allocations.map(({ entry }) => ({ ...entry.stop, lunnaOrderId: entry.orderId }));
  const byKey = new Map([...latest, ...additions].map(stop => [getStopIdentityKey(stop), stop]));
  const canonical = plan.plannedStops.map(stop => {
    const key = getStopIdentityKey(stop);
    const current = byKey.get(key);
    if (!current || (stop.id && stop.id !== current.id) || (stop._originalStopKey && stop._originalStopKey !== key) ||
        (stop.lat !== undefined && stop.lat !== current.lat) || (stop.lng !== undefined && stop.lng !== current.lng)) {
      deny('staff_planning_position_changed');
    }
    return current;
  });
  const baseMatches = latest.length === plan.baseStops.length && latest.every((stop, index) => {
    const base = plan.baseStops[index];
    return getStopIdentityKey(stop) === getStopIdentityKey(base) &&
      (base.lat === undefined || base.lat === stop.lat) && (base.lng === undefined || base.lng === stop.lng);
  });
  if (!baseMatches || canonical.length !== latest.length + additions.length ||
      new Set(canonical.map(getStopIdentityKey)).size !== byKey.size) deny('staff_planning_position_changed');

  const cursor = route.get('currentStopIndex');
  const currentStopIndex = Number.isSafeInteger(cursor) && cursor > 0
    ? stored.slice(0, cursor).filter(stop => !stop.unlinkedAt).length : 0;
  let protectedLength = currentStopIndex;
  const source = route.get('source');
  latest.forEach((stop, index) => {
    const [execution] = servicePlanningStops([stop], source);
    if (stopHasExecution(execution) || execution.deliveryStatus === 'en_route') {
      protectedLength = Math.max(protectedLength, index + 1);
    }
  });
  if (canonical.slice(0, protectedLength).some((stop, index) => stop !== latest[index])) {
    deny('staff_planning_position_changed');
  }
  return { stops: canonical, metadata: { lunnaOrderIds: orderNumbers(route, additions), currentStopIndex } };
}

async function requirePlanningIntents(
  queue: CollectionReference, tx: Transaction, batch: StaffPlanBatch, routes: DocumentSnapshot[],
) {
  const explicit = new Map(batch.planningAllocations?.map(item => [item.stopId, item.targetRouteId]));
  const published = new Map(routes.map(route => [route.id, new Set(storedPlaces(route, 'stops')
    .filter(stop => !stop.unlinkedAt).map(stop => stop.id))]));
  const unclaimed = new Set<string>();
  for (const plan of [...batch.existingPlans, ...(batch.newRoutes ?? [])]) {
    for (const stop of plan.plannedStops) if (stop.id && planningStopId.test(stop.id) &&
        !published.get(plan.routeId)?.has(stop.id) && explicit.get(stop.id) !== plan.routeId) {
      unclaimed.add(stop.id);
    }
  }
  const ids = [...unclaimed];
  for (let offset = 0; offset < ids.length; offset += 30) {
    const pending = await tx.get(queue.where('stopId', 'in', ids.slice(offset, offset + 30)).limit(1));
    if (!pending.empty) deny('staff_planning_stale');
  }
}

export async function prepareLunnaPlanning(
  db: Firestore, tx: Transaction, batch: StaffPlanBatch, routeDocs: DocumentSnapshot[],
  services: Map<string, DocumentSnapshot>, queueWrite: QueuedWrite, visibility?: PlanningVisibility,
) {
  const plans = new Map<string, PlanningRoute>();
  const queue = db.collection(LUNNA_PLANNING_STOPS);
  await requirePlanningIntents(queue, tx, batch, routeDocs);
  if (!batch.planningAllocations) return plans;
  const intents = batch.planningAllocations;
  const orders = db.collection('orders');
  const routes = new Map(routeDocs.map(route => [route.id, route]));
  const queueDocs = await tx.getAll(...intents.map(intent => queue.doc(intent.orderId)));
  const entries = intents.map((intent, index) => {
    const entry = planningEntry(queueDocs[index]);
    if (!entry || entry.stopId !== intent.stopId || entry.requestedRouteId !== requestedRouteId(intent)) {
      deny('staff_planning_stale');
    }
    return entry;
  });
  const sources = await readPlanningSources(db, tx, intents, routeDocs, visibility);
  const orderDocs = await tx.getAll(...intents.map(intent => orders.doc(intent.orderId)));
  const clientIds = new Set<string>();
  for (const doc of orderDocs) {
    const clientId = doc.get('client.id');
    if (clientId) {
      if (!routeDocumentId.safeParse(clientId).success) deny('staff_planning_order_changed');
      clientIds.add(clientId);
    }
  }
  const clients = new Map<string, DocumentData | undefined>();
  if (clientIds.size) for (const client of await tx.getAll(...[...clientIds].map(id => db.collection('clientes').doc(id)))) {
    clients.set(client.id, client.data());
  }
  const grouped = new Map<string, Allocation[]>();
  const byService = new Map<string, PlaceValue[]>();
  for (const [index, intent] of intents.entries()) {
    const route = routes.get(intent.targetRouteId)!;
    const serviceId = route.get('serviceId') || null;
    const service = services.get(serviceId);
    if (visibility && (!visibility.route(route) || (serviceId && !visibility.service(serviceId)))) deny('staff_access_denied');
    const entry = entries[index];
    const source = sources.get(entry.requestedRouteId)!;
    if (entry.serviceId !== serviceId || (source.get('serviceId') || null) !== entry.serviceId ||
        !['dispatched', 'in_progress'].includes(route.get('status')) || route.get('driverId') !== intent.expectedDriverId ||
        (serviceId && (!service || service.get('source') !== 'lunna' || service.get('status') === 'completed')) ||
        stopAddressVersion(entry.stop) !== intent.expectedAddress) {
      deny('staff_planning_stale');
    }
    if (!isValidOrigin(entry.stop) || !entry.stop.address.trim()) deny('staff_planning_address_required');
    const allocation = { entry, order: orderDocs[index], queue: queueDocs[index] };
    validateOrder(allocation, clients.get(allocation.order.get('client.id')));
    const related = source.id === route.id ? [route] : [source, route];
    if (related.some(doc => containsOrder([...storedPlaces(doc, 'stops'), ...livePool(doc, service)], entry.stop))) {
      deny('staff_planning_stale');
    }
    const group = grouped.get(route.id) ?? [];
    group.push(allocation);
    grouped.set(route.id, group);
    if (service) {
      const additions = byService.get(service.id) ?? [];
      additions.push({ ...entry.stop, lunnaOrderId: entry.orderId });
      byService.set(service.id, additions);
    }
  }

  for (const [serviceId, additions] of byService) {
    const service = services.get(serviceId)!;
    const members = storedPlaces(service, 'allStops');
    const siblings = await tx.get(db.collection('routes').where('serviceId', '==', serviceId).select('stops', 'unassignedStops'));
    const copies = [...members, ...siblings.docs.flatMap(doc => [...storedPlaces(doc, 'stops'), ...livePool(doc, service)])];
    if (new Set(additions.map(getStopIdentityKey)).size !== additions.length ||
        additions.some(point => containsOrder(copies, point))) deny('staff_planning_stale');
    // The order is a member again, so its old copies would become available once more. Drop them now.
    for (const doc of siblings.docs) {
      const pool = storedPlaces(doc, 'unassignedStops');
      const current = pool.filter(stop => !additions.some(point => containsOrder([stop], point)));
      if (current.length !== pool.length) queueWrite(doc.ref, ref => tx.update(ref, { unassignedStops: current }));
    }
    const allStops = [...members, ...additions];
    queueWrite(service.ref, ref => tx.update(ref, {
      allStops, lunnaOrderIds: orderNumbers(service, additions),
      'stats.totalDeliveries': allStops.filter(stop => !stop.unlinkedAt).length,
      updatedAt: FieldValue.serverTimestamp(),
    }));
  }

  for (const plan of batch.existingPlans) {
    const allocations = grouped.get(plan.routeId);
    if (!allocations) continue;
    const route = routes.get(plan.routeId)!;
    plans.set(route.id, planRoute(route, plan, allocations));
    for (const { entry, order, queue: pending } of allocations) {
      const service = entry.serviceId ? services.get(entry.serviceId) : undefined;
      queueWrite(order.ref, ref => tx.update(ref, {
        logisticsStatus: 'em_rota', rotaExataPlanning: FieldValue.delete(),
        rotaExataRouteId: route.id, rotaExataRouteCode: route.get('code') ?? null,
        rotaExataServiceId: entry.serviceId, rotaExataServiceCode: service?.get('code') ?? null,
        updatedAt: FieldValue.serverTimestamp(),
      }));
      queueWrite(pending.ref, ref => tx.delete(ref));
    }
  }
  return plans;
}
