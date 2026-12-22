import { FieldValue, type DocumentReference, type DocumentSnapshot, type Firestore, type Transaction } from 'firebase-admin/firestore';
import type { RoutePlanBatchInput, SavedRoutePlanBatch } from '../../route-stop-mutations.ts';
import { getStopIdentityKey, stopHasExecution } from '../../route-stop-utils.ts';
import type { PlaceValue } from '../../types';
import { EarningsError } from '../earnings/transport.ts';
import { readPublishedLunnaOrder } from '../lunna-order-link.ts';
import { servicePlanningStops, storedPlaces } from './pool-state.ts';

type QueueWrite = (ref: DocumentReference, write: (ref: DocumentReference) => void) => void;
type Release = {
  source: DocumentSnapshot;
  serviceId?: string;
  orderNumber: string;
  lunnaOrderId?: string;
};
type Transfer = Release & {
  targetId: string;
  active: boolean;
  code: string | null;
};

function conflict(): never {
  throw new EarningsError(409, 'staff_order_service_conflict');
}

// Only the Lunna import's exact, full checklist is ignored.
// Keep the original stop intact for the driver and for the audit.
export function pendingStopHasExecution(stop: PlaceValue, source: unknown) {
  const [planning] = servicePlanningStops([stop], stop.lunnaOrderId !== undefined ? 'lunna' : source);
  return stopHasExecution(planning) || Boolean(stop.failureReason || stop.reconciled || stop.reconciledAt);
}

function checkPending(stop: PlaceValue, source: unknown) {
  if (pendingStopHasExecution(stop, source)) throw new EarningsError(409, 'staff_stop_execution_exists');
}

// Only the order still linked to this route is released. A link to another route is left alone.
async function readRemovedOrder(db: Firestore, tx: Transaction, { source, serviceId, orderNumber, lunnaOrderId }: Release) {
  if (lunnaOrderId !== undefined) {
    const order = await readPublishedLunnaOrder(db, tx, { lunnaOrderId, orderNumber }, source.id);
    return order && (order.get('rotaExataServiceId') || undefined) === serviceId ? order : null;
  }
  const orders = await tx.get(db.collection('orders').where('number', '==', orderNumber)
    .select('number', 'rotaExataServiceId', 'rotaExataRouteId', 'logisticsStatus'));
  const linked = orders.docs.filter(order => order.get('rotaExataRouteId') === source.id &&
    (order.get('rotaExataServiceId') || undefined) === serviceId);
  if (linked.length > 1) conflict();
  return linked[0] ?? null;
}

export async function prepareStopTransfers(
  db: Firestore, tx: Transaction, plans: RoutePlanBatchInput, result: SavedRoutePlanBatch,
  routeDocs: DocumentSnapshot[], services: Map<string, DocumentSnapshot>, queueWrite: QueueWrite,
  releaseRemoved: boolean,
) {
  const documents = new Map(routeDocs.map(doc => [doc.id, doc]));
  const created = new Map(plans.newRoutes?.map(route => [route.routeId, route.data]));
  const routes = new Map([...result.existingRoutes, ...result.createdRoutes].map(route => [route.routeId, route]));
  const targets = new Map<string, string>();
  const transfers: Transfer[] = [];
  const releases: Release[] = [];

  for (const route of result.existingRoutes) {
    const source = documents.get(route.routeId)!;
    const service = services.get(source.get('serviceId'));
    const origin = service?.get('source') ?? source.get('source');
    for (const stop of route.removedStops) {
      const key = getStopIdentityKey(stop);
      const move = plans.transferIntents?.find(item => item.sourceRouteId === route.routeId && item.stopKey === key);
      if (!move) {
        checkPending(stop, origin);
        if (releaseRemoved && stop.orderNumber && ['dispatched', 'in_progress'].includes(source.get('status')) &&
            ![...routes.values()].some(item => item.stops.some(other => getStopIdentityKey(other) === key))) {
          releases.push({ source, serviceId: service?.id, orderNumber: stop.orderNumber, lunnaOrderId: stop.lunnaOrderId });
        }
        continue;
      }
      const target = routes.get(move.targetRouteId);
      const destination = target?.stops.find(item => getStopIdentityKey(item) === key);
      if (!destination || destination.orderNumber !== stop.orderNumber ||
          destination.lunnaOrderId !== stop.lunnaOrderId ||
          (stop.id && String(destination.id) !== String(stop.id))) conflict();
      if (service?.get('status') === 'completed') throw new EarningsError(409, 'staff_service_closed');
      checkPending(stop, origin);
      if (!stop.orderNumber) {
        if (stop.lunnaOrderId !== undefined) conflict();
        continue;
      }

      const existing = documents.get(move.targetRouteId);
      const newRoute = created.get(move.targetRouteId);
      const targetService = existing?.get('serviceId') ?? newRoute?.serviceId;
      if ((targetService || undefined) !== service?.id) throw new EarningsError(409, 'staff_route_service_conflict');
      if (service) {
        const members = storedPlaces(service, 'allStops').filter(item => !item.unlinkedAt && getStopIdentityKey(item) === key);
        if (members.length !== 1) conflict();
        checkPending(members[0], origin);
      }
      const status = existing?.get('status') ?? newRoute?.status;
      const code = existing?.get('code') ?? newRoute?.code;
      transfers.push({ source, targetId: move.targetRouteId, serviceId: service?.id,
        orderNumber: stop.orderNumber, lunnaOrderId: stop.lunnaOrderId,
        active: status === 'dispatched' || status === 'in_progress', code: typeof code === 'string' ? code : null });
    }
  }

  // Resolve numbers in the original service. A number alone cannot identify an order.
  const routeNumbers = new Map<string, Set<string>>();
  function changeMembership(id: string, number: string, add: boolean, published: boolean) {
    const doc = documents.get(id);
    if (!doc) return;
    const recorded = doc.get('lunnaOrderIds');
    const useAllNumbers = !published || doc.get('source') === 'lunna' || Boolean(doc.get('serviceId'));
    const ids = routeNumbers.get(id) ?? new Set<string>(Array.isArray(recorded) ? recorded :
      storedPlaces(doc, 'stops').flatMap(stop =>
        !stop.unlinkedAt && stop.orderNumber && (useAllNumbers || stop.lunnaOrderId) ? [stop.orderNumber] : []));
    if (add) ids.add(number);
    else ids.delete(number);
    routeNumbers.set(id, ids);
  }

  function transferOrder(move: Transfer, order: DocumentSnapshot) {
    const linked = order.get('rotaExataRouteId');
    if (targets.has(order.id) || (linked && linked !== move.source.id)) conflict();
    if (['entregue', 'falha'].includes(order.get('logisticsStatus'))) {
      throw new EarningsError(409, 'staff_stop_execution_exists');
    }
    targets.set(order.id, move.targetId);
    const published = move.lunnaOrderId !== undefined;
    changeMembership(move.source.id, move.orderNumber, false, published);
    if (move.active) changeMembership(move.targetId, move.orderNumber, true, published);
    queueWrite(order.ref, ref => tx.update(ref, {
      rotaExataRouteId: move.active ? move.targetId : null,
      rotaExataRouteCode: move.active ? move.code : null,
      logisticsStatus: move.active ? 'em_rota' : move.serviceId ? 'programado' : null,
      updatedAt: FieldValue.serverTimestamp(),
    }));
  }

  for (const move of transfers) {
    if (move.lunnaOrderId === undefined) continue;
    // O despacho de um rascunho avulso não restabelece o vínculo do pedido.
    if (!move.serviceId && !move.active) conflict();
    const order = await readPublishedLunnaOrder(db, tx, move, move.source.id);
    if (!order || (order.get('rotaExataServiceId') || undefined) !== move.serviceId) conflict();
    transferOrder(move, order);
  }

  const legacy = transfers.filter(move => move.lunnaOrderId === undefined);
  const numbers = [...new Set(legacy.map(move => move.orderNumber))];
  for (let index = 0; index < numbers.length; index += 30) {
    const chunk = numbers.slice(index, index + 30);
    const orders = await tx.get(db.collection('orders').where('number', 'in', chunk)
      .select('number', 'rotaExataServiceId', 'rotaExataRouteId', 'logisticsStatus'));
    for (const move of legacy.filter(item => chunk.includes(item.orderNumber))) {
      const matches = orders.docs.filter(order => order.get('number') === move.orderNumber && (move.serviceId
        ? order.get('rotaExataServiceId') === move.serviceId
        : !order.get('rotaExataServiceId') && order.get('rotaExataRouteId') === move.source.id));
      // Standalone manual points may carry a free-form order number.
      if (!matches.length && !move.serviceId && move.source.get('source') !== 'lunna') continue;
      const [order] = matches;
      if (matches.length !== 1) conflict();
      transferOrder(move, order);
    }
  }
  // A point taken off an active route goes back to the pool, so its order must leave the route too.
  for (const removal of releases) {
    changeMembership(removal.source.id, removal.orderNumber, false, removal.lunnaOrderId !== undefined);
    const order = await readRemovedOrder(db, tx, removal);
    if (!order) continue;
    if (['entregue', 'falha'].includes(order.get('logisticsStatus'))) {
      throw new EarningsError(409, 'staff_stop_execution_exists');
    }
    queueWrite(order.ref, ref => tx.update(ref, {
      rotaExataRouteId: null, rotaExataRouteCode: null,
      logisticsStatus: removal.serviceId ? 'programado' : null,
      updatedAt: FieldValue.serverTimestamp(),
    }));
  }
  for (const [id, ids] of routeNumbers) {
    queueWrite(documents.get(id)!.ref, ref => tx.update(ref, { lunnaOrderIds: [...ids] }));
  }
  return targets;
}
