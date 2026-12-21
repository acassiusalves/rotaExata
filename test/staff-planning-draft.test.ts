import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { ZodError } from 'zod';
import { EarningsRequestError } from '../src/lib/earnings/session-request.ts';
import { RouteStructureConflictError } from '../src/lib/route-stop-reconciliation.ts';
import { getStopIdentityKey } from '../src/lib/route-stop-utils.ts';
import { stopAddressFields } from '../src/lib/stop-address.ts';
import type { PlanningAllocation } from '../src/lib/staff/route-plan-contract.ts';
import type { PlaceValue } from '../src/lib/types';

const load = createRequire(import.meta.url)('./support/load-callback.cjs');
const point = (id:string, orderNumber?:string):PlaceValue => ({id,orderNumber,address:id,placeId:id,lat:-16.6,lng:-49.2});

test('a changed order leaves the other allocation and reorder in the local draft', async () => {
  const first = point('first');
  const second = point('second');
  const changed = point('changed','P9001');
  const ready = point('ready','P9002');
  const baseStops = [first,second];
  const allocate = (stop:PlaceValue):PlanningAllocation => ({
    orderId:stop.id,stopId:stop.id,targetRouteId:'route-a',expectedDriverId:'driver-a',expectedAddress:'address',
  });
  type Drafts = Record<string,{baseStops:PlaceValue[];allocations:PlanningAllocation[]}>;
  type Edits = Record<string,PlaceValue[]|null>;
  let drafts:Drafts = {A:{baseStops,allocations:[allocate(changed),allocate(ready)]}};
  const otherRoute = [point('point-on-route-b')];
  let pendingEdits:Edits = {A:[second,changed,ready,first],B:otherRoute};
  const unconfirmed = {current:undefined};
  let refreshes = 0;
  const {saveDraft} = load('src/components/staff/use-planning-queue.ts',['discardChangedOrders','saveDraft'],{
    drafts,pendingEdits,unconfirmed,
    setDrafts:(update:(previous:Drafts)=>Drafts) => { drafts=update(drafts); },
    setPendingEdits:(update:(previous:Edits)=>Edits) => { pendingEdits=update(pendingEdits); },
    refresh:async () => { refreshes++; },
    getStopIdentityKey,EarningsRequestError,RouteStructureConflictError,ZodError,
    RoutePlanBlockedError:class extends RouteStructureConflictError {},
  });
  const code = 'staff_planning_order_changed';
  const input = {existingPlans:[{routeId:'route-a',baseStops,plannedStops:pendingEdits.A}],planningAllocations:drafts.A.allocations};
  await assert.rejects(saveDraft(input,async () => {
    throw new EarningsRequestError(409,code,[{code,stopId:changed.id},{code,stopId:first.id}]);
  }),{message:'Os dados do pedido P9001 mudaram. Retire o pedido do planejamento no Lunna e envie-o novamente.'});
  assert.deepEqual(pendingEdits.A?.map(stop=>stop.id),['second','ready','first']);
  assert.equal(pendingEdits.B,otherRoute);
  assert.deepEqual(drafts.A.allocations.map(entry=>entry.stopId),['ready']);
  assert.equal(drafts.A.baseStops,baseStops);
  assert.equal(unconfirmed.current,undefined);
  assert.equal(refreshes,1);
});

test('reverse geocoding for one queued stop cannot populate the next address form', async () => {
  const first = point('first','P9001');
  const second = {...point('second','P9002'),rua:'Rua do segundo pedido'};
  const editAddressLookup = {current:0};
  let resolveAddress!:(address:Partial<PlaceValue>)=>void;
  const lookup = new Promise<Partial<PlaceValue>>(resolve=>{ resolveAddress=resolve; });
  let editForm:Partial<PlaceValue> = {};
  const {handleEditStop} = load('src/app/(admin)/routes/[routeId]/acompanhar/page.tsx',['handleEditStop'],{
    routeA:null,routeB:null,dynamicRoutes:[],unassignedStops:[],
    planningQueue:{blockMutation:()=>false},editAddressLookup,stopAddressFields,isValidOrigin:()=>true,
    setStopToEdit() {},setIsEditStopDialogOpen() {},createEmptyServiceForm:()=>({}),
    setEditService:(value:Partial<PlaceValue>|((previous:Partial<PlaceValue>)=>Partial<PlaceValue>)) => {
      editForm=typeof value==='function' ? value(editForm) : value;
    },
    reverseGeocode:()=>lookup,
  });
  const openingFirst = handleEditStop(first.id,{stop:first});
  await handleEditStop(second.id,{stop:second});
  resolveAddress({rua:'Rua do primeiro pedido'});
  await openingFirst;
  assert.equal(editForm.orderNumber,second.orderNumber);
  assert.equal(editForm.rua,second.rua);
});
