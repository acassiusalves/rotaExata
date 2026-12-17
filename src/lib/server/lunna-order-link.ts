import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { lunnaPlanningOrderIdSchema } from '../staff/route-plan-contract.ts';

export async function readPublishedLunnaOrder(
  db: Firestore, tx: Transaction, stop: { lunnaOrderId?: unknown; orderNumber?: unknown }, routeId: string,
) {
  const orderId = lunnaPlanningOrderIdSchema.safeParse(stop.lunnaOrderId);
  if (!orderId.success || orderId.data !== stop.lunnaOrderId || typeof stop.orderNumber !== 'string' || !stop.orderNumber) {
    return null;
  }
  const order = await tx.get(db.collection('orders').doc(orderId.data));
  return order.get('number') === stop.orderNumber && order.get('rotaExataRouteId') === routeId ? order : null;
}
