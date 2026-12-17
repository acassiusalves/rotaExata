import assert from 'node:assert/strict';
import { test } from 'node:test';
import { staffPlanBatchSchema } from '../src/lib/staff/route-plan-contract.ts';

const base={
  commandId:'70000000-0000-4000-8000-000000000001',
  existingPlans:[{
    routeId:'route-one',expectedStatus:'draft',baseStops:[{id:'s1'}],
    plannedStops:[{id:'s1',address:'Teste',lat:-16.6,lng:-49.2,_originalStopKey:'id:s1'}],
    metadata:{status:'dispatched',driverId:'d1'},
  }],
};

test('transport accepts plan and assignment but excludes financial, session and execution facts',()=>{
  assert.equal(staffPlanBatchSchema.safeParse(base).success,true);
  for (const metadata of [{status:'completed'},{serviceId:'other'},{driverInfo:{name:'fake'}},
      {earningsSourceStart:{driverUid:'fake'}},{driverId:'target',completedAt:'fake'}]) {
    assert.equal(staffPlanBatchSchema.safeParse({...base,existingPlans:[{...base.existingPlans[0],metadata}]}).success,false);
  }
  assert.equal(staffPlanBatchSchema.safeParse({...base,existingPlans:[
    {...base.existingPlans[0],plannedStops:[{id:'s1',deliveryStatus:'completed'}]},
  ]}).success,false);
  assert.equal(staffPlanBatchSchema.safeParse({...base,existingPlans:[base.existingPlans[0],base.existingPlans[0]]}).success,false);
});

test('a pool move requires the status and exclusively edits its own route',()=>{
  const move={commandId:base.commandId,poolMove:{kind:'allocate',routeId:'route-one',stopKey:'id:avail'},
    existingPlans:[{routeId:'route-one',expectedStatus:'draft',baseStops:[{id:'s1'}],plannedStops:[{id:'s1'},{id:'avail'}]}]};
  assert.equal(staffPlanBatchSchema.safeParse(move).success,true);
  for (const plan of [{expectedStatus:undefined},{expectedStatus:'completed'},{routeId:'another-route'},
    {unassignedStops:[]}, {metadata:{name:'alterado'}}]) {
    assert.equal(staffPlanBatchSchema.safeParse({...move,existingPlans:[{...move.existingPlans[0],...plan}]}).success,false);
  }
});

test('a queued Lunna point requires a matching route plan and an explicit allocation intent',()=>{
  const plan={...base.existingPlans[0],expectedStatus:'in_progress',metadata:undefined,
    plannedStops:[{id:'s1'},{id:'lunna-point',orderNumber:'P-017'}]};
  const allocation={orderId:'order-17',stopId:'lunna-point',targetRouteId:'route-one',
    expectedDriverId:'d1',expectedAddress:'[]'};
  const request={commandId:base.commandId,existingPlans:[plan],planningAllocations:[allocation]};
  assert.equal(staffPlanBatchSchema.safeParse(request).success,true);
  const variants=[
    {...request,planningAllocations:[allocation,allocation]},
    {...request,planningAllocations:[{...allocation,targetRouteId:'other-route'}]},
    {...request,existingPlans:[{...plan,plannedStops:[{id:'s1'}]}]},
    {...request,existingPlans:[{...plan,metadata:{driverId:'d2'}}]},
    {...request,poolMove:{kind:'allocate',routeId:plan.routeId,stopKey:'order:p-017'}},
  ];
  for (const variant of variants) assert.equal(staffPlanBatchSchema.safeParse(variant).success,false);
});
