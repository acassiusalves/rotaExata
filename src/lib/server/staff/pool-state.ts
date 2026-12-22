import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { excludedPoolStopKeys, poolStopKeys, stopHasExecution } from '../../route-stop-utils.ts';
import type { PlaceValue } from '../../types';

export type PoolVisibility = {
  service: (id: string) => boolean;
  route: (document: DocumentSnapshot) => boolean;
};

export function storedPlaces(document: DocumentSnapshot | undefined, field: string): PlaceValue[] {
  const value = document?.get(field);
  return Array.isArray(value) ? value.filter(stop => stop && typeof stop === 'object') : [];
}

export function servicePlanningStops(stops: PlaceValue[], source: unknown): PlaceValue[] {
  return stops.map(stop => {
    if (source !== 'lunna' && !stop.lunnaOrderId) return stop;
    const { orderNumber, items, deliveredItemIds, ...otherFields } = stop;
    if (stop.deliveryStatus !== 'pending' || stop.unlinkedAt || !orderNumber ||
        !Array.isArray(deliveredItemIds) || !deliveredItemIds.length ||
        !Array.isArray(items) || items.length !== deliveredItemIds.length) return stop;

    // The Lunna service writer preselects every generated item for the driver's checklist.
    const defaultSelection = items.every((item, index) =>
      item?.id === orderNumber+'-item-'+index && item.id === deliveredItemIds[index]);
    if (!defaultSelection) return stop;

    const pending = { ...otherFields, orderNumber, items };
    return stopHasExecution(pending) || stop.failureReason || stop.reconciled || stop.reconciledAt ? stop : pending;
  });
}

export function servicePoolState(
  target: DocumentSnapshot | undefined, siblings: DocumentSnapshot[], service?: DocumentSnapshot, visibility?: PoolVisibility,
) {
  const members = storedPlaces(service, 'allStops');
  const planningMembers = servicePlanningStops(members, service?.get('source'));
  const targetPool = storedPlaces(target, 'unassignedStops');
  const remainingMembers = new Set(members.filter(stop => !stop.unlinkedAt).flatMap(poolStopKeys));
  // An order sent again to the same service is a live member. Its old unlinked copies no longer hide it.
  const currentPool = (document: DocumentSnapshot | undefined) => servicePlanningStops(storedPlaces(document, 'unassignedStops'), undefined)
    .filter(stop => !stop.unlinkedAt || !poolStopKeys(stop).some(key => remainingMembers.has(key)));
  const mirrors = siblings.map(doc => ({ doc, stops: storedPlaces(doc, 'stops'), pool: currentPool(doc) }));
  const unlinkedKeys: unknown = service?.get('unlinkedPoolStopKeys');
  const removed = Array.isArray(unlinkedKeys) ? unlinkedKeys.filter(key => !remainingMembers.has(key)) : [];
  const excluded = excludedPoolStopKeys([...planningMembers, ...mirrors.flatMap(row => row.pool)], removed);
  const readableMembers = !service || !visibility || visibility.service(service.id) ? planningMembers : [];
  const candidates = [
    ...readableMembers, ...currentPool(target),
    ...mirrors.filter(({ doc }) => doc.id !== target?.id && (!visibility || visibility.route(doc))).flatMap(row => row.pool),
  ];
  return { targetPool, members, planningMembers, candidates, mirrors, excluded };
}
