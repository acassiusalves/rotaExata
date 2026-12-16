import { FieldValue, type DocumentReference, type DocumentSnapshot, type Firestore, type Transaction } from 'firebase-admin/firestore';
import type { RoutePlanBatchInput, SavedRoutePlanBatch } from '../../route-stop-mutations.ts';
import { getStopIdentityKey, stopHasExecution } from '../../route-stop-utils.ts';
import type { PlaceValue } from '../../types';
import { EarningsError } from '../earnings/transport.ts';
import { servicePlanningStops, storedPlaces } from './pool-state.ts';

type QueueWrite = (ref: DocumentReference, write: (ref: DocumentReference) => void) => void;
type Transfer = {
  source: DocumentSnapshot;
  targetId: string;
  serviceId?: string;
  number: string;
  active: boolean;
  code: string | null;
};

function conflict(): never {
  throw new EarningsError(409, 'staff_order_service_conflict');
}

function checkPending(stop: PlaceValue, source: unknown) {
  // Only a verified transfer may ignore the Lunna import's exact, full checklist.
  // Keep the original stop intact for the driver and for the audit.
  const [planning] = servicePlanningStops([stop], source);
  if (stopHasExecution(planning) || stop.failureReason || stop.reconciled || stop.reconciledAt) {
    throw new EarningsError(409, 'staff_stop_execution_exists');
  }
}

export async function prepareStopTransfers(
  db: Firestore, tx: Transaction, plans: RoutePlanBatchInput, result: SavedRoutePlanBatch,
  routeDocs: DocumentSnapshot[], services: Map<string, DocumentSnapshot>, queueWrite: QueueWrite,
) {
  const documents = new Map(routeDocs.map(doc => [doc.id, doc]));
  const created = new Map(plans.newRoutes?.map(route => [route.routeId, route.data]));
  const routes = new Map([...result.existingRoutes, ...result.createdRoutes].map(route => [route.routeId, route]));
  const targets = new Map<string, string>();
  const transfers: Transfer[] = [];

  for (const route of result.existingRoutes) {
    const source = documents.get(route.routeId)!;
    const service = services.get(source.get('serviceId'));
    for (const stop of route.removedStops) {
      const key = getStopIdentityKey(stop);
      const move = plans.transferIntents?.find(item => item.sourceRouteId === route.routeId && item.stopKey === key);
      if (!move) {
        if (stopHasExecution(stop)) throw new EarningsError(409, 'staff_stop_execution_exists');
        continue;
      }
      const target = routes.get(move.targetRouteId);
      const destination = target?.stops.find(item => getStopIdentityKey(item) === key);
      if (!destination || destination.orderNumber !== stop.orderNumber ||
          (stop.id && String(destination.id) !== String(stop.id))) conflict();
      if (service?.get('status') === 'completed') throw new EarningsError(409, 'staff_service_closed');
      const origin = service?.get('source') ?? source.get('source');
      checkPending(stop, origin);
      if (!stop.orderNumber) continue;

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
      transfers.push({ source, targetId: move.targetRouteId, serviceId: service?.id, number: stop.orderNumber,
        active: status === 'dispatched' || status === 'in_progress', code: typeof code === 'string' ? code : null });
    }
  }

  // Resolve numbers in the original service. A number alone cannot identify an order.
  const numbers = [...new Set(transfers.map(move => move.number))];
  const routeNumbers = new Map<string, Set<string>>();
  function changeMembership(id: string, number: string, add: boolean) {
    const doc = documents.get(id);
    if (!doc) return;
    const recorded = doc.get('lunnaOrderIds');
    const ids = routeNumbers.get(id) ?? new Set<string>(Array.isArray(recorded) ? recorded :
      storedPlaces(doc, 'stops').flatMap(stop => !stop.unlinkedAt && stop.orderNumber ? [stop.orderNumber] : []));
    if (add) ids.add(number);
    else ids.delete(number);
    routeNumbers.set(id, ids);
  }
  for (let index = 0; index < numbers.length; index += 30) {
    const chunk = numbers.slice(index, index + 30);
    const orders = await tx.get(db.collection('orders').where('number', 'in', chunk)
      .select('number', 'rotaExataServiceId', 'rotaExataRouteId', 'logisticsStatus'));
    for (const move of transfers.filter(item => chunk.includes(item.number))) {
      const matches = orders.docs.filter(order => order.get('number') === move.number && (move.serviceId
        ? order.get('rotaExataServiceId') === move.serviceId
        : !order.get('rotaExataServiceId') && order.get('rotaExataRouteId') === move.source.id));
      // Standalone manual points may carry a free-form order number.
      if (!matches.length && !move.serviceId && move.source.get('source') !== 'lunna') continue;
      const [order] = matches;
      if (matches.length !== 1 || targets.has(order.id)) conflict();
      const linked = order.get('rotaExataRouteId');
      if (linked && linked !== move.source.id) conflict();
      if (['entregue', 'falha'].includes(order.get('logisticsStatus'))) {
        throw new EarningsError(409, 'staff_stop_execution_exists');
      }
      targets.set(order.id, move.targetId);
      changeMembership(move.source.id, move.number, false);
      if (move.active) changeMembership(move.targetId, move.number, true);
      // A draft has no dispatched driver yet. Keep the service link for later dispatch.
      queueWrite(order.ref, ref => tx.update(ref, {
        rotaExataRouteId: move.active ? move.targetId : null,
        rotaExataRouteCode: move.active ? move.code : null,
        logisticsStatus: move.active ? 'em_rota' : move.serviceId ? 'programado' : null,
        updatedAt: FieldValue.serverTimestamp(),
      }));
    }
  }
  for (const [id, ids] of routeNumbers) {
    queueWrite(documents.get(id)!.ref, ref => tx.update(ref, { lunnaOrderIds: [...ids] }));
  }
  return targets;
}
