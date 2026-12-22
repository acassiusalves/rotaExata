import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initializeApp,deleteApp } from 'firebase-admin/app';
import { getFirestore,Timestamp } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';
import { applyStaffPlanBatch } from '../src/lib/server/staff/route-plan.ts';
import { getStopIdentityKey } from '../src/lib/route-stop-utils.ts';

const actor={userId:'10000000-0000-4000-8000-000000000001',name:'Operador teste'};
async function withService(run) {
  const app=initializeApp({projectId:'demo-rotaexata-driver'},'release-'+randomUUID());
  const db=getFirestore(app);
  const service=db.collection('services').doc(),a=db.collection('routes').doc(),b=db.collection('routes').doc(),order=db.collection('orders').doc();
  const stop={id:'lunna-'+order.id,orderNumber:'R-'+order.id,address:'Rua da parada',placeId:'p-'+order.id,lat:-16.6,lng:-49.2,deliveryStatus:'pending'};
  const other={id:'base-stop',placeId:'base-stop',address:'Rua original',lat:-16.61,lng:-49.21};
  try {
    await Promise.all([
      service.create({code:'LNS-REL',source:'lunna',status:'dispatched',routeIds:[a.id,b.id],allStops:[stop]}),
      a.create({serviceId:service.id,code:'LNS-REL-A',status:'in_progress',driverId:'d-a',stops:[other,stop],unassignedStops:[],lunnaOrderIds:[stop.orderNumber]}),
      b.create({serviceId:service.id,code:'LNS-REL-B',status:'in_progress',driverId:'d-b',stops:[],unassignedStops:[],lunnaOrderIds:[]}),
      order.create({number:stop.orderNumber,logisticsStatus:'em_rota',rotaExataServiceId:service.id,rotaExataRouteId:a.id,rotaExataRouteCode:'LNS-REL-A'}),
    ]);
    const removal=()=>({commandId:randomUUID(),existingPlans:[{routeId:a.id,baseStops:[{id:other.id},{orderNumber:stop.orderNumber}],plannedStops:[other]}]});
    await run({db,service,a,b,order,stop,other,removal});
  } finally { await deleteApp(app); }
}

test('a plain removal releases the order',async()=>{
  await withService(async({db,a,order,service,removal,stop})=>{
    await applyStaffPlanBatch(db,actor,removal());
    const saved=await order.get();
    assert.equal(saved.get('rotaExataRouteId'),null);
    assert.equal(saved.get('rotaExataRouteCode'),null);
    assert.equal(saved.get('logisticsStatus'),'programado');
    assert.equal(saved.get('rotaExataServiceId'),service.id);
    assert.deepEqual((await a.get()).get('lunnaOrderIds'),[]);
  });
});
test('a removal leaves an order that already belongs to another route alone',async()=>{
  await withService(async({db,a,b,order,removal})=>{
    await order.update({rotaExataRouteId:b.id,rotaExataRouteCode:'LNS-REL-B'});
    await applyStaffPlanBatch(db,actor,removal());
    assert.equal((await order.get()).get('rotaExataRouteId'),b.id);
    assert.equal((await order.get()).get('logisticsStatus'),'em_rota');
    assert.deepEqual((await a.get()).get('lunnaOrderIds'),[]);
  });
});
test('a point resent to the same service can go back to the pool',async()=>{
  await withService(async({db,a,b,order,stop,other})=>{
    await b.update({unassignedStops:[{...stop,id:'lunna-older',unlinkedAt:Timestamp.now(),unlinkedBy:'uid'}]});
    const result=await applyStaffPlanBatch(db,actor,{commandId:randomUUID(),
      poolMove:{kind:'return',routeId:a.id,stopKey:getStopIdentityKey(stop)},
      existingPlans:[{routeId:a.id,expectedStatus:'in_progress',baseStops:[{id:other.id},{orderNumber:stop.orderNumber}],plannedStops:[other]}]});
    assert.deepEqual(result.unassignedStops.map(row=>row.orderNumber),[stop.orderNumber]);
    assert.equal((await order.get()).get('logisticsStatus'),'programado');
  });
});
async function checklist(run) {
  await withService(async ctx=>{
    const items=[{id:ctx.stop.orderNumber+'-item-0'}];
    const queued={...ctx.stop,items,deliveredItemIds:[items[0].id],lunnaOrderId:ctx.order.id};
    await Promise.all([ctx.a.update({stops:[ctx.other,queued]}),ctx.service.update({allStops:[queued]})]);
    await run({...ctx,queued});
  });
}
test('a plain removal accepts the untouched checklist of a point that came from the queue',async()=>{
  await checklist(async({db,order,removal})=>{
    await applyStaffPlanBatch(db,actor,removal());
    assert.equal((await order.get()).get('rotaExataRouteId'),null);
  });
});
test('a pool move accepts the same checklist',async()=>{
  await checklist(async({db,a,order,stop,other})=>{
    await applyStaffPlanBatch(db,actor,{commandId:randomUUID(),
      poolMove:{kind:'return',routeId:a.id,stopKey:getStopIdentityKey(stop)},
      existingPlans:[{routeId:a.id,expectedStatus:'in_progress',baseStops:[{id:other.id},{orderNumber:stop.orderNumber}],plannedStops:[other]}]});
    assert.equal((await order.get()).get('rotaExataRouteId'),null);
  });
});
test('a plain removal still rejects a visited point',async()=>{
  await checklist(async({db,a,order,other,queued,removal})=>{
    await a.update({stops:[other,{...queued,arrivedAt:Timestamp.now()}]});
    await assert.rejects(applyStaffPlanBatch(db,actor,removal()),{status:409,code:'staff_stop_execution_exists'});
    assert.equal((await order.get()).get('rotaExataRouteId'),a.id);
  });
});
test('unlink accepts the untouched checklist, on a route or only in the service',async()=>{
  const { staffRouteRevision }=await import('../src/lib/server/staff/route-commands.ts');
  for (const onRoute of [true,false]) await checklist(async({db,a,order,service,stop,other})=>{
    if (!onRoute) await Promise.all([a.update({stops:[other],lunnaOrderIds:[]}),order.update({rotaExataRouteId:null,logisticsStatus:'programado'})]);
    const [r,s]=await Promise.all([a.get(),service.get()]);
    await applyStaffPlanBatch(db,actor,{commandId:randomUUID(),
      existingPlans:onRoute ? [{routeId:a.id,baseStops:[{id:other.id},{orderNumber:stop.orderNumber}],plannedStops:[other]}]:[],
      unlink:{stopKey:getStopIdentityKey(stop),...(onRoute ? {routeId:a.id,routeRevision:staffRouteRevision(r.updateTime)}:{}),
        serviceId:service.id,serviceRevision:staffRouteRevision(s.updateTime)}});
    assert.equal((await order.get()).get('rotaExataServiceId'),null);
    assert.deepEqual((await service.get()).get('allStops'),[]);
  });
});
test('a removed point can be dragged to the other route',async()=>{
  await withService(async({db,a,b,order,removal,stop})=>{
    await applyStaffPlanBatch(db,actor,removal());
    await applyStaffPlanBatch(db,actor,{commandId:randomUUID(),
      poolMove:{kind:'allocate',routeId:b.id,stopKey:getStopIdentityKey(stop)},
      existingPlans:[{routeId:b.id,expectedStatus:'in_progress',baseStops:[],plannedStops:[{orderNumber:stop.orderNumber,placeId:stop.placeId,address:stop.address,lat:stop.lat,lng:stop.lng}]}]});
    const saved=await order.get();
    assert.equal(saved.get('rotaExataRouteId'),b.id);assert.equal(saved.get('logisticsStatus'),'em_rota');
    assert.deepEqual((await a.get()).get('lunnaOrderIds'),[]);assert.deepEqual((await b.get()).get('lunnaOrderIds'),[stop.orderNumber]);
  });
});
async function resent(run) {
  const { planningOrderFingerprint }=await import('../src/lib/server/staff/lunna-planning.ts');
  const { stopAddressVersion }=await import('../src/lib/stop-address.ts');
  await withService(async ctx=>{
    const {db,a,b,order,service,stop,other}=ctx;
    const data={number:stop.orderNumber,billing:{finalValue:50},items:[],logisticsStatus:'pendente'};
    const queued={...stop,id:'lunna-'+'a'.repeat(64)};
    const marker={version:1,stopId:queued.id,requestedRouteId:b.id,serviceId:service.id};
    await Promise.all([
      a.update({stops:[other],unassignedStops:[stop],lunnaOrderIds:[]}),b.update({unassignedStops:[stop]}),
      service.update({allStops:[],unlinkedPoolStopKeys:[getStopIdentityKey(stop)]}),
      order.set({...data,rotaExataPlanning:marker}),
      db.collection('lunnaPlanningStops').doc(order.id).set({...marker,orderId:order.id,stop:queued,queuedAt:Timestamp.now(),queuedBy:'uid',
        orderFingerprint:planningOrderFingerprint(data,undefined)}),
    ]);
    const allocate=()=>applyStaffPlanBatch(db,actor,{commandId:randomUUID(),existingPlans:[{routeId:b.id,expectedStatus:'in_progress',baseStops:[],
      plannedStops:[{id:queued.id,orderNumber:queued.orderNumber}]}],planningAllocations:[{orderId:order.id,stopId:queued.id,targetRouteId:b.id,
      requestedRouteId:b.id,expectedDriverId:'d-b',expectedAddress:stopAddressVersion(queued)}]});
    await run({...ctx,queued,allocate});
  });
}
test('a dead pool copy does not hold a resent order in the queue',async()=>{
  await resent(async({db,a,b,order,allocate,stop})=>{
    await allocate();
    assert.equal((await order.get()).get('rotaExataRouteId'),b.id);
    assert.equal((await db.collection('lunnaPlanningStops').doc(order.id).get()).exists,false);
    for (const route of [a,b]) assert.deepEqual(((await route.get()).get('unassignedStops')).filter(row=>row.orderNumber===stop.orderNumber),[]);
  });
});
test('a live pool copy still rejects the allocation',async()=>{
  await resent(async({service,order,allocate})=>{
    await service.update({unlinkedPoolStopKeys:[]});
    await assert.rejects(allocate(),{status:409,code:'staff_planning_stale'});
    assert.equal((await order.get()).get('rotaExataRouteId'),undefined);
  });
});
