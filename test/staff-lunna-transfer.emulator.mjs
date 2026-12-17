import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { applyStaffPlanBatch } from '../src/lib/server/staff/route-plan.ts';
import { getStopIdentityKey } from '../src/lib/route-stop-utils.ts';

assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8181');
const app = initializeApp({ projectId: 'demo-rotaexata-staff-transfer' }, 'mixed-route-transfer');
const db = getFirestore(app);
const actor = { userId: randomUUID(), name: 'Operador de teste' };
after(() => deleteApp(app));

async function fixture(t, { targetStatus = 'in_progress', defaultChecklist = false, sameNumber = false } = {}) {
  const source = db.collection('routes').doc();
  const target = db.collection('routes').doc();
  const order = db.collection('orders').doc();
  const other = db.collection('orders').doc();
  const commandId = randomUUID();
  const orderNumber = 'P-' + order.id;
  const productId = orderNumber + '-item-0';
  const point = {
    id: 'published-stop', placeId: 'fixture', address: 'Rua do teste', lat: -16.6, lng: -49.2,
    orderNumber, deliveryStatus: 'pending',
    ...(defaultChecklist ? { items: [{ id: productId }], deliveredItemIds: [productId] } : {}),
  };
  const stored = { ...point, lunnaOrderId: order.id };
  const planned = { id: point.id, placeId: point.placeId, address: point.address, lat: point.lat, lng: point.lng,
    orderNumber: point.orderNumber };
  const command = { commandId, existingPlans: [
    { routeId: source.id, baseStops: [planned], plannedStops: [] },
    { routeId: target.id, baseStops: [], plannedStops: [planned] },
  ], transferIntents: [{ sourceRouteId: source.id, targetRouteId: target.id, stopKey: getStopIdentityKey(point) }] };
  t.after(async () => {
    const audit = await db.collection('activity_log').where('staffAuditOperationId', '==', commandId).get();
    const notices = await db.getAll(...[source, target].map(route => db.doc('routeChangeNotifications/' + route.id)));
    await Promise.all([source, target, order, other, db.doc('rotaStaffCommands/' + commandId),
      db.doc('activity_log/staff-' + commandId), ...audit.docs.map(doc => doc.ref),
      ...notices.flatMap(doc => doc.exists ? [doc.ref, db.doc('rotaStaffRouteNotices/' + doc.get('staffNoticeId'))] : []),
    ].map(doc => doc.delete()));
  });
  await Promise.all([
    source.create({ source: 'rota-exata', status: 'in_progress', code: 'RT-MIX-A', driverId: 'test-source-driver',
      stops: [stored], lunnaOrderIds: [point.orderNumber] }),
    target.create({ source: 'rota-exata', status: targetStatus, code: 'RT-MIX-B', stops: [],
      ...(targetStatus !== 'draft' ? { driverId: 'test-target-driver' } : {}) }),
    order.create({ number: point.orderNumber, logisticsStatus: 'em_rota', rotaExataRouteId: source.id }),
    ...(sameNumber ? [other.create({ number: point.orderNumber, logisticsStatus: 'em_rota', rotaExataRouteId: source.id })] : []),
  ]);
  return { source, target, order, other, point, productId, command };
}

test('a transferência de uma parada aplicada mantém o pedido exato e a classificação no destino', async t => {
  const { source, target, order, other, point, productId, command } = await fixture(t, { defaultChecklist: true, sameNumber: true });
  const manual = { id: 'manual', orderNumber: 'MANUAL-1', address: 'Parada manual' };
  await target.update({ stops: [manual] });
  command.existingPlans[1].baseStops.unshift(manual);
  command.existingPlans[1].plannedStops.unshift(manual);
  await applyStaffPlanBatch(db, actor, command);
  assert.ok(!(await source.get()).get('stops').some(stop => stop.id === point.id && !stop.unlinkedAt));
  const saved = await target.get();
  const [first, destination] = saved.get('stops');
  assert.equal(first.id, manual.id);
  assert.deepEqual(saved.get('lunnaOrderIds'), [point.orderNumber]);
  assert.equal(destination.id, point.id);
  assert.equal(destination.lunnaOrderId, order.id);
  assert.deepEqual(destination.deliveredItemIds, [productId]);
  assert.equal((await order.get()).get('rotaExataRouteId'), target.id);
  assert.equal((await other.get()).get('rotaExataRouteId'), source.id);
  assert.equal((await applyStaffPlanBatch(db, actor, command)).replayed, true);
});

test('a transferência rejeita um vínculo atual divergente mesmo com outro pedido de mesmo número', async t => {
  const { source, target, order, other, point, command } = await fixture(t, { sameNumber: true });
  await order.update({ rotaExataRouteId: 'different-source' });
  await assert.rejects(applyStaffPlanBatch(db, actor, command), { code: 'staff_order_service_conflict' });
  assert.equal((await source.get()).get('stops')[0].id, point.id);
  assert.deepEqual((await target.get()).get('stops'), []);
  assert.equal((await other.get()).get('rotaExataRouteId'), source.id);
});

test('a transferência de pedido aplicado recusa um rascunho avulso sem vínculo de despacho', async t => {
  const { source, target, order, point, command } = await fixture(t, { targetStatus: 'draft' });
  await assert.rejects(applyStaffPlanBatch(db, actor, command), { code: 'staff_order_service_conflict' });
  assert.equal((await source.get()).get('stops')[0].id, point.id);
  assert.deepEqual((await target.get()).get('stops'), []);
  assert.equal((await order.get()).get('rotaExataRouteId'), source.id);
});
