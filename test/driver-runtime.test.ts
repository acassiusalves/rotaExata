import assert from 'node:assert/strict';
import { test } from 'node:test';
import { driverOwnsRoute, driverMediaObject, serializeDriverRoute } from '../src/lib/driver/runtime-contract.ts';

test('driver projection never returns internal evidence, payment notes, or another assignment', () => {
  const route={driverId:'legacy-1',name:'Rota',code:'R1',status:'in_progress',earningsSourceStart:{driverUid:'uid'},stops:[
    {id:'s1',address:'Destino',deliveryStatus:'completed',lat:0,lng:0,internalSecret:'hidden'},
  ]};
  assert.equal(driverOwnsRoute(route,'legacy-2'),false);
  assert.equal(driverOwnsRoute(route,'legacy-1'),true);
  const view=serializeDriverRoute('route-1',route);
  assert.equal(view.stops[0].address,'Destino');
  assert.equal(view.stops[0].lat,0);
  assert.ok(!JSON.stringify(view).includes('internalSecret'));
  assert.ok(!JSON.stringify(view).includes('earningsSourceStart'));
});
test('media identifiers bind the object to the real route and stop', () => {
  assert.equal(driverMediaObject('r1','s1','delivery','e5b9bc74-4460-4d06-b9e4-629b2588011f'),
    'delivery-photos/r1/s1/e5b9bc74-4460-4d06-b9e4-629b2588011f');
  assert.throws(() => driverMediaObject('r1','../s1','delivery','invalid'));
});

test('a rota ativa exclui destino desvinculado e a linha antiga que passava por ele',()=>{
  const projected=serializeDriverRoute('route-1',{status:'in_progress',encodedPolyline:'old-path',stops:[
    {id:'delivered',deliveryStatus:'completed'},{id:'moved',unlinkedAt:'2026-11-18T13:00:00Z'},
  ]});
  assert.deepEqual(projected.stops.map(stop=>stop.id),['delivered']);
  assert.equal(projected.encodedPolyline,'');
});

test('uma rota avulsa classifica somente o ponto publicado do Lunna e mantém a identificação privada', () => {
  const view = serializeDriverRoute('mixed-route', { source: 'rota-exata', status: 'in_progress', stops: [
    { id: 'manual', orderNumber: 'MANUAL-1' },
    { id: 'integrated', orderNumber: 'P0001', lunnaOrderId: 'private-order-id', orderFingerprint: 'private-fingerprint' },
  ] });
  assert.equal(view.source, 'rota-exata');
  assert.deepEqual(view.stops.map(stop => [stop.orderNumber, stop.isLunnaOrder]), [
    ['MANUAL-1', false], ['P0001', true],
  ]);
  const json = JSON.stringify(view);
  assert.ok(!json.includes('private-order-id'));
  assert.ok(!json.includes('private-fingerprint'));
});

test('a projeção continua identificando as paradas das rotas antigas do Lunna', () => {
  const view = serializeDriverRoute('legacy-route', { source: 'lunna', status: 'in_progress', stops: [
    { id: 'legacy', orderNumber: 'P0001' },
  ] });
  assert.equal(view.stops[0].isLunnaOrder, true);
});
