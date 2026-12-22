import { FieldValue,Timestamp,type DocumentSnapshot,type DocumentReference,type Firestore,type Transaction } from 'firebase-admin/firestore';
import { factsHash } from '../../../../functions/src/earnings-source-adapter.ts';
import { InvalidDispatchDriverError,resolveDispatchDriver } from '../../dispatch-driver.ts';
import {
  createRouteStopMutationGateway,type NewRoutePlan,type ExistingRoutePlan,type RoutePlanBatchInput,type SavedRoutePlanBatch,type RouteMetrics,
} from '../../route-stop-mutations.ts';
import { RouteStructureConflictError } from '../../route-stop-reconciliation.ts';
import { staffPlanBatchSchema,type StaffPlanBatch } from '../../staff/route-plan-contract.ts';
import { assertDistinctStaffArrangedStops,normalizedStaffStopId,staffManualStopId,staffManualStopPrefix } from './editor-commands.ts';
import { staffRouteRevision } from './route-commands.ts';
import { recordBoardWrite,type BoardWriteActor } from './route-board-write.ts';
import type { PlaceValue } from '../../types';
import { copyStopAddress,serviceAddressCopies,stopAddressVersion } from '../../stop-address.ts';
import { availableRouteStops,getStopIdentityKey,poolStopKeys,removeStopWithSameIdentity,stopHasExecution } from '../../route-stop-utils.ts';
import { EarningsError } from '../earnings/transport.ts';
import { servicePlanningStops,servicePoolState,storedPlaces as places,type PoolVisibility } from './pool-state.ts';
import { pendingStopHasExecution,prepareStopTransfers } from './route-transfers.ts';
import { prepareLunnaPlanning,readPlanningSources,type PlanningVisibility } from './lunna-planning.ts';

type Operator=BoardWriteActor & {name:string;sourceUid?:string;scopeId?:string};
type QueueWrite=(ref:DocumentReference,write:(ref:DocumentReference)=>void)=>void;
type Receipt={
  fingerprint:string;
  existingRoutes: Omit<SavedRoutePlanBatch['existingRoutes'][number],'stops'|'removedStops'|'changes'>[];
  createdRoutes:string[];
};

function transactionGateway(db:Firestore,tx:Transaction,queueWrite:QueueWrite) {
  const archived=new Map<string,PlaceValue[]>();
  return createRouteStopMutationGateway({
    db,
    doc:(_db,collection,id)=>db.collection(collection).doc(id),
    runTransaction:(_db,work)=>work({
      get:async document=>{
        const ref=document as DocumentReference;
        const snapshot=await tx.get(ref);
        const data=snapshot.data() ?? {};
        if (ref.parent.id==='routes' && Array.isArray(data.stops)) {
          archived.set(ref.path,data.stops.filter(stop=>stop?.unlinkedAt));
          data.stops=data.stops.filter(stop=>!stop?.unlinkedAt);
        }
        return {exists:()=>snapshot.exists,data:()=>data};
      },
      update:(document,data)=>{
        const ref=document as DocumentReference;
        const history=archived.get(ref.path);
        const next=history?.length && Array.isArray(data.stops) ? {...data,stops:[...data.stops,...history]}:data;
        queueWrite(ref,target=>tx.update(target,next));
      },
      set:(document,data)=>queueWrite(document as DocumentReference,target=>tx.create(target,data)),
    }),
    serverTimestamp:FieldValue.serverTimestamp,
    now:()=>Timestamp.now(),
    increment:FieldValue.increment,
  });
}

const serviceStopFields=['expectedValue','items','hasExchangeItems','operationType','lunnaClientCode'] as const;

async function wasCreatedByStaffDraft(db:Firestore,tx:Transaction,draft:DocumentSnapshot) {
  const createdAt=draft.createTime;
  if (!createdAt) return false;
  const receipts=await tx.get(db.collection('rotaStaffCommands')
    .where('resultRouteId','==',draft.id).select('routeId','fingerprint'));
  // Draft creation writes the private receipt in the same commit. Other route commands carry routeId.
  return receipts.docs.some(receipt=>receipt.createTime?.isEqual(createdAt)===true &&
    receipt.get('routeId')===undefined && /^[a-f0-9]{64}$/.test(receipt.get('fingerprint')));
}

function staysStandalone(stop:Partial<PlaceValue> & Record<string,unknown>) {
  return !stop.orderNumber && !stop.lunnaClientCode && !Array.isArray(stop.items) && stop.isLunnaOrder!==true &&
    !stop.previousRouteId && !stop.fromRouteId && !stop.isRedelivery && !stop.operationType && !stop.hasExchangeItems;
}

async function standaloneDraftStopKeys(
  db:Firestore,tx:Transaction,draft:DocumentSnapshot,selected:PlaceValue[],
  target:NonNullable<StaffPlanBatch['newRoutes']>[number],queueWrite:QueueWrite,
) {
  const identities=new Map<string,boolean>();
  const original=draft.get('stops');
  for (const stop of Array.isArray(original) ? original:[]) {
    const key=getStopIdentityKey(stop);
    if (key) identities.set(key,!identities.has(key) && staysStandalone(stop));
  }
  const keys=new Set<string>();
  const candidates=new Map<string,{key:string;standalone:boolean}>();
  selected.forEach((stop,index)=>{
    const key=getStopIdentityKey(stop);
    if (!key) return;
    const id=normalizedStaffStopId(stop);
    const standalone=staysStandalone(stop as PlaceValue & Record<string,unknown>) && staysStandalone(target.plannedStops[index]);
    if (!id.startsWith(staffManualStopPrefix)) {
      if (identities.get(key) && standalone) keys.add(key);
      return;
    }
    if (staffManualStopId.test(id)) candidates.set(id,{key,standalone});
  });
  if (candidates.size) {
    const receipts=await tx.getAll(...Array.from(candidates.keys(),id=>db.collection('rotaStaffCommands').doc(id)));
    const draftCreation=staffRouteRevision(draft.createTime);
    for (const receipt of receipts) {
      if (receipt.get('kind')!=='add-manual-stop' || receipt.get('entityId')!==draft.id ||
          receipt.get('draftCreation')!==draftCreation) continue;
      if (receipt.get('consumedRouteId')) throw new EarningsError(409,'staff_route_conflict');
      queueWrite(receipt.ref,ref=>tx.update(ref,{consumedRouteId:target.routeId}));
      const candidate=candidates.get(receipt.id)!;
      if (candidate.standalone) keys.add(candidate.key);
    }
  }
  return keys;
}

function canonicalServiceStops<T extends {orderNumber?:string}>(stops:T[],service:DocumentSnapshot) {
  const all=service.get('allStops');
  const byNumber=new Map<string,Record<string,unknown>[]>();
  for (const stop of Array.isArray(all) ? all : []) {
    if (typeof stop?.orderNumber==='string') {
      const rows=byNumber.get(stop.orderNumber) ?? [];
      rows.push(stop);
      byNumber.set(stop.orderNumber,rows);
    }
  }
  return stops.map(stop=>{
    if (!stop.orderNumber) return stop;
    const found=byNumber.get(stop.orderNumber);
    if (found?.length!==1) throw new EarningsError(409,'staff_order_service_conflict');
    const facts=Object.fromEntries(serviceStopFields.filter(field=>Object.hasOwn(found[0],field))
      .map(field=>[field,found[0][field]]));
    return {...stop,...facts};
  });
}

async function poolRouteState(
  db:Firestore,tx:Transaction,target:DocumentSnapshot,service?:DocumentSnapshot,visibility?:PoolVisibility,
) {
  const siblings=service ? (await tx.get(db.collection('routes').where('serviceId','==',service.id))).docs:[target];
  return servicePoolState(target,siblings,service,visibility);
}

async function preparePoolMove(
  db:Firestore,tx:Transaction,batch:StaffPlanBatch,target:DocumentSnapshot,service:DocumentSnapshot|undefined,
  queueWrite:QueueWrite,visibility?:PoolVisibility,
) {
  const move=batch.poolMove!;
  const allocate=move.kind==='allocate';
  const [plan]=batch.existingPlans;
  const status=target.get('status');
  if (status!==plan.expectedStatus) throw new EarningsError(409,'staff_route_conflict');
  if (service?.get('status')==='completed') throw new EarningsError(409,'staff_service_closed');

  const {targetPool,planningMembers,candidates,mirrors,excluded}=await poolRouteState(db,tx,target,service,visibility);
  const hasKey=(stop:Partial<PlaceValue>)=>getStopIdentityKey(stop)===move.stopKey;
  const matches=places(target,'stops').filter(hasKey);
  const chosen=allocate ? candidates.find(hasKey) : matches.length===1 ? matches[0]:undefined;
  const keys=new Set(chosen ? poolStopKeys(chosen):[move.stopKey]);
  const samePoint=(stop:PlaceValue)=>poolStopKeys(stop).some(key=>keys.has(key));
  const otherAssigned=mirrors.some(row=>row.doc.id!==target.id && row.stops.some(samePoint));
  const allCopies=[...planningMembers,...mirrors.flatMap(row=>[...servicePlanningStops(row.stops,undefined),...row.pool])];
  if (allCopies.some(stop=>samePoint(stop) && stopHasExecution(stop))) {
    throw new EarningsError(409,'staff_stop_execution_exists');
  }
  const focus=chosen;
  if (!focus || focus.unlinkedAt || excluded.some(key=>keys.has(key)) || otherAssigned || (allocate && places(target,'stops').some(samePoint))) {
    throw new EarningsError(409,'staff_route_conflict');
  }
  // The batch may reorder the other stops. Its only addition or removal must be the requested point.
  const baseKeys=plan.baseStops.map(getStopIdentityKey);
  const expected=allocate ? [...baseKeys,move.stopKey]:baseKeys.filter(key=>key!==move.stopKey);
  const requested=plan.plannedStops.map(getStopIdentityKey);
  if (baseKeys.includes(move.stopKey)===allocate || expected.length!==requested.length ||
      new Set(requested).size!==requested.length || expected.some(key=>!requested.includes(key)) ||
      plan.plannedStops.some(stop=>stop._originalStopKey && stop._originalStopKey!==getStopIdentityKey(stop))) {
    throw new EarningsError(409,'staff_route_conflict');
  }

  const active=status==='dispatched' || status==='in_progress';
  if (focus.orderNumber) {
    const orders=await tx.get(db.collection('orders').where('number','==',focus.orderNumber));
    const matching=orders.docs.filter(doc=>service ? doc.get('rotaExataServiceId')===service.id:
      !doc.get('rotaExataServiceId') && (doc.id===focus.id || doc.get('rotaExataRouteId')===target.id));
    const order=matching[0];
    const linked=order?.get('rotaExataRouteId');
    if (matching.length!==1 || (linked && linked!==target.id && (!allocate || !mirrors.some(({doc})=>doc.id===linked)))) {
      throw new EarningsError(409,'staff_order_service_conflict');
    }
    if (['entregue','falha'].includes(order.get('logisticsStatus'))) {
      throw new EarningsError(409,'staff_stop_execution_exists');
    }
    if ((allocate && (active || linked)) || linked===target.id || (!allocate && service)) {
      const routeId=allocate && active ? target.id:null;
      queueWrite(order.ref,ref=>tx.update(ref,{
        rotaExataRouteId:routeId,rotaExataRouteCode:routeId ? target.get('code') ?? null:null,
        logisticsStatus:routeId ? 'em_rota':service ? 'programado':null,updatedAt:FieldValue.serverTimestamp(),
      }));
    }
  }

  const remainingPool=targetPool.filter(stop=>!samePoint(stop));
  const rawPool=allocate ? remainingPool:[...remainingPool,focus];
  const orderNumbers=target.get('lunnaOrderIds');
  const recorded=Array.isArray(orderNumbers) ? orderNumbers:[];
  const orderNumber=focus.orderNumber;
  const nextOrderNumbers=allocate && active ? [...new Set([...recorded,orderNumber])]:recorded.filter(id=>id!==orderNumber);
  const nextStops=mirrors.map(({doc,stops})=>doc.id!==target.id ? stops:
    allocate ? [...stops,focus]:removeStopWithSameIdentity(stops,focus));
  const planned=allocate ? plan.plannedStops.find(hasKey):undefined;
  const matchingGeometry=!planned || (planned.lat===focus.lat && planned.lng===focus.lng);
  const metrics=(matchingGeometry ? plan.metrics : undefined) ?? {encodedPolyline:'',distanceMeters:0,duration:'0s'};
  return {
    added:allocate ? focus:undefined,metrics,
    metadata:{unassignedStops:rawPool,...(orderNumber && (active || Array.isArray(orderNumbers)) ? {lunnaOrderIds:nextOrderNumbers}:{})},
    available:availableRouteStops(allocate ? candidates:[focus,...candidates],nextStops,excluded),
  };
}

async function canonicalPlan(db:Firestore,tx:Transaction,batch:StaffPlanBatch,by:string,queueWrite:QueueWrite,visibility?:PlanningVisibility) {
  const routeIds=batch.existingPlans.map(plan=>plan.routeId);
  const serviceId=batch.serviceLink?.serviceId;
  const routeDocs=routeIds.length ? await tx.getAll(...routeIds.map(id=>db.collection('routes').doc(id))):[];
  const service=serviceId ? await tx.get(db.collection('services').doc(serviceId)):null;
  if (service && !service.exists) throw new EarningsError(404,'staff_service_not_found');
  if (routeDocs.some(route=>!route.exists)) throw new EarningsError(404,'staff_route_not_found');
  if (routeDocs.some(route=>!['draft','pending','in_progress','dispatched'].includes(route.get('status')))) {
    throw new EarningsError(409,'staff_route_closed');
  }
  if (batch.serviceLink && routeDocs.some(route=>route.get('serviceId')!==serviceId)) {
    throw new EarningsError(409,'staff_route_service_conflict');
  }

  const driverIds=new Set([
    ...batch.existingPlans.flatMap(plan=>plan.metadata?.driverId ? [plan.metadata.driverId]:[]),
    ...(batch.newRoutes ?? []).flatMap(plan=>plan.data.driverId ? [plan.data.driverId]:[]),
  ]);
  const driverData=new Map<string,Awaited<ReturnType<typeof resolveDispatchDriver>>>();
  for (const id of driverIds) {
    const driver=await resolveDispatchDriver(id,async uid=>{
      const data=(await tx.get(db.collection('users').doc(uid))).data();
      return data && data.disabled!==true && data.active!==false ? data:null;
    });
    driverData.set(id,driver);
  }

  function fields(plan:NonNullable<StaffPlanBatch['existingPlans'][number]['metadata']>) {
    const {plannedDate,driverId,...metadata}=plan;
    const driver=driverId ? driverData.get(driverId):undefined;
    return {...metadata,...(plannedDate ? {plannedDate:Timestamp.fromDate(new Date(plannedDate))}:{}),
      ...(driver ? {driverId:driver.id,driverInfo:{name:driver.name,vehicle:driver.vehicle}}:{})};
  }

  const services=new Map<string,DocumentSnapshot>();
  if (service) services.set(service.id,service);
  const linkedIds=[...new Set(routeDocs.map(route=>route.get('serviceId')).filter(value=>typeof value==='string' && value && !services.has(value)))];
  if (linkedIds.length) {
    const linked=await tx.getAll(...linkedIds.map(id=>db.collection('services').doc(id)));
    for (const doc of linked) {
      if (!doc.exists) throw new EarningsError(409,'staff_route_service_conflict');
      services.set(doc.id,doc);
    }
  }
  const draft=await (batch.draftDispatch ? tx.get(db.collection('routes').doc(batch.draftDispatch.routeId)):null);
  let provedStandaloneDraft:Set<string>|undefined;
  if (draft && batch.draftDispatch) {
    if (!draft.exists || draft.get('status')!=='draft' || draft.get('serviceId') ||
        staffRouteRevision(draft.updateTime)!==batch.draftDispatch.revision) throw new EarningsError(409,'staff_route_conflict');
    const arranged=draft.get('organizedRoutes');
    if (!Array.isArray(arranged)) throw new EarningsError(409,'staff_route_conflict');
    assertDistinctStaffArrangedStops(arranged);
    const selected=arranged.find((route:{key:string;dispatched:boolean})=>route.key===batch.draftDispatch!.key && !route.dispatched);
    const target=batch.newRoutes![0];
    if (!selected || selected.stops.length!==target.plannedStops.length ||
        target.plannedStops.some((stop,index)=>getStopIdentityKey(stop)!==getStopIdentityKey(selected.stops[index]) ||
          normalizedStaffStopId(stop)!==normalizedStaffStopId(selected.stops[index]))) {
      throw new EarningsError(409,'staff_route_conflict');
    }
    const orderIds=draft.get('lunnaOrderIds');
    const source=draft.get('source');
    const proved=(source==null || source==='rota-exata') && (orderIds==null || (Array.isArray(orderIds) && !orderIds.length)) &&
      await wasCreatedByStaffDraft(db,tx,draft);
    provedStandaloneDraft=proved ? await standaloneDraftStopKeys(db,tx,draft,selected.stops,target,queueWrite):new Set();
    const updated=arranged.map((route:{key:string;dispatched?:boolean})=>route.key===selected.key ? {...route,dispatched:true}:route);
    queueWrite(draft.ref,ref=>{
      if (updated.every(route=>route.dispatched) && !places(draft,'unassignedStops').length) tx.delete(ref);
      else tx.update(ref,{organizedRoutes:updated,updatedAt:FieldValue.serverTimestamp()});
    });
  }

  const pool=batch.poolMove ? await preparePoolMove(db,tx,batch,routeDocs[0],services.get(routeDocs[0].get('serviceId')),queueWrite,visibility):undefined;
  const planningRoutes=await prepareLunnaPlanning(db,tx,batch,routeDocs,services,queueWrite,visibility);
  const existingPlans=batch.existingPlans.map((plan,index)=>{
    const planning=planningRoutes.get(plan.routeId);
    if (planning) return {
      ...plan,plannedStops:planning.stops,metadata:planning.metadata,
      metrics:plan.metrics ?? {encodedPolyline:'',distanceMeters:0,duration:'0s'},
    };
    const linked=services.get(routeDocs[index].get('serviceId'));
    const latest=places(routeDocs[index],'stops');
    const knownNumbers=new Set(latest.map(stop=>stop.orderNumber));
    const addressEdit=plan.addressEdit;
    const editableByKey=addressEdit
      ? new Map(latest.filter(stop=>!stop.unlinkedAt).map(stop=>[getStopIdentityKey(stop),stop]))
      : null;
    const plannedStops=plan.plannedStops.map(stop=>{
      if (addressEdit && editableByKey) {
        const key=getStopIdentityKey(stop);
        const current=editableByKey.get(key);
        if (!current) throw new EarningsError(409,'staff_route_conflict');
        const {id,pointCode,orderNumber,placeId,lat,lng,address}=current;
        const identity=orderNumber ? {orderNumber}:pointCode ? {pointCode}:id ? {id}:placeId ? {placeId}:{lat,lng,address};
        if (key!==addressEdit.stopKey) return identity;
        const {id:_id,orderNumber:_order,pointCode:_pointCode,_originalStopKey:_original,originalAddressParts:_parts,...edited}=stop;
        return {...identity,...edited};
      }
      if (pool?.added && getStopIdentityKey(stop)===batch.poolMove?.stopKey) return pool.added;
      if (!linked || !stop.orderNumber || knownNumbers.has(stop.orderNumber)) return stop;
      return canonicalServiceStops([stop],linked)[0];
    });
    return {...plan,plannedStops,...(pool ? {metrics:pool.metrics}:{}),metadata:{...fields(plan.metadata ?? {}),
      ...(plan.unassignedStops ? {unassignedStops:plan.unassignedStops}:{}),...pool?.metadata,
      ...(plan.metadata?.status==='dispatched' ? {dispatchedAt:FieldValue.serverTimestamp()}:{}),
    }};
  }) as unknown as ExistingRoutePlan[];
  const previousKeys=new Set<string>();
  const previousIds=new Set<string>();
  for (const doc of routeDocs) {
    const stops=doc.get('stops');
    for (const stop of Array.isArray(stops) ? stops:[]) {
      const key=getStopIdentityKey(stop);
      if (key) previousKeys.add(key);
      const id=normalizedStaffStopId(stop);
      if (id) previousIds.add(id);
    }
  }
  const newInput=batch.newRoutes ?? [];
  const standaloneCount=service ? 0:newInput.length;
  const counter=db.doc('counters/routeCode');
  const currentCount=standaloneCount ? (await tx.get(counter)).get('count') ?? 0:0;
  if (!Number.isSafeInteger(currentCount) || currentCount<0) throw new EarningsError(503,'staff_route_counter_invalid');
  if (standaloneCount) queueWrite(counter,ref=>tx.set(ref,{count:currentCount+standaloneCount},{merge:true}));
  const existingChildren=service && newInput.length ?
    await tx.get(db.collection('routes').where('serviceId','==',service.id)):null;
  if (batch.serviceLink?.requireUnplanned && !existingChildren?.empty) throw new EarningsError(409,'staff_route_conflict');
  const childCodes=new Set(existingChildren?.docs.map(doc=>doc.get('code')));
  const newRoutes=newInput.map(({routeId,data,plannedStops},index)=>{
    const {status,routeKey,...other}=data;
    const moved=new Set(batch.transferIntents?.filter(intent=>intent.targetRouteId===routeId).map(intent=>intent.stopKey));
    const canonicalStops=service ? canonicalServiceStops(plannedStops,service):plannedStops.map(stop=>{
      const key=getStopIdentityKey(stop);
      const sourceKey=stop._originalStopKey?.trim() || key;
      const id=normalizedStaffStopId(stop);
      const standalone=provedStandaloneDraft ? key && provedStandaloneDraft.has(key) : !id.startsWith(staffManualStopPrefix);
      return key && sourceKey && !stop.orderNumber && !moved.has(sourceKey) &&
        !previousKeys.has(sourceKey) && !previousKeys.has(key) && !previousIds.has(id) && standalone
        ? {...stop,isLunnaOrder:false}:stop;
    });
    const serviceCode=service?.get('code') ?? '';
    let code='RT-'+String(currentCount+index+1).padStart(4,'0');
    if (service) {
      const base=serviceCode+'-'+(routeKey ?? String(index+1));
      code=base;
      let suffix=1;
      while (childCodes.has(code)) code=base+'-'+String(++suffix);
      childCodes.add(code);
    }
    return {routeId,plannedStops:canonicalStops,data:{...fields(other),status,code,createdAt:FieldValue.serverTimestamp(),createdBy:by,
      ...(status==='dispatched' ? {dispatchedAt:FieldValue.serverTimestamp()}:{}),
      ...(service ? {serviceId:service.id,serviceCode,source:'lunna'}:{source:'rota-exata'}),
    }};
  }) as unknown as NewRoutePlan[];
  const plans:RoutePlanBatchInput={existingPlans,newRoutes,transferIntents:batch.transferIntents,serviceLink:batch.serviceLink};
  return {plans,pool,routeDocs,services};
}

function verifyNewServiceAssignments(
  routeId:string,stops:PlaceValue[],siblings:DocumentSnapshot[],result:SavedRoutePlanBatch,plans:RoutePlanBatchInput,service:DocumentSnapshot,
) {
  const prospective=new Map(result.existingRoutes.map(route=>[route.routeId,route.stops]));
  const blocked=new Set(servicePoolState(undefined,siblings,service).excluded);
  const reserved=new Set(siblings.filter(doc=>doc.id!==routeId).flatMap(doc=>{
    const stored=places(doc,'stops');
    const pending=prospective.get(doc.id);
    return (pending ? [...pending,...stored.filter(stop=>stop.unlinkedAt)]:stored).flatMap(poolStopKeys);
  }));
  result.createdRoutes.forEach((route,index)=>{
    if (route.routeId!==routeId && plans.newRoutes?.[index]?.data.serviceId===service.id) {
      route.stops.flatMap(poolStopKeys).forEach(key=>reserved.add(key));
    }
  });
  if (stops.some(stop=>poolStopKeys(stop).some(key=>reserved.has(key) || blocked.has(key)))) throw new EarningsError(409,'staff_route_conflict');
}

async function applyDispatchLinks(
  db:Firestore,tx:Transaction,batch:StaffPlanBatch,result:SavedRoutePlanBatch,plans:RoutePlanBatchInput,queueWrite:QueueWrite,
  transferTargets:Map<string,string>,
) {
  const dispatches=[
    ...result.createdRoutes.map((route,index)=>({route,newRoute:plans.newRoutes![index].data,
      dispatch:plans.newRoutes![index].data.status==='dispatched'})),
    ...result.existingRoutes.map((route,index)=>({route,newRoute:null,dispatch:batch.existingPlans[index].metadata?.status==='dispatched'})),
  ];
  const serviceLinks=new Map<string,{dispatched:boolean;created:number;service:DocumentSnapshot;siblings:DocumentSnapshot[]}>();
  const assignedNumbers=new Set<string>();
  for (const {route,newRoute,dispatch} of dispatches) {
    if (!dispatch && !newRoute) continue;
    const target=db.collection('routes').doc(route.routeId);
    const data=newRoute ?? (await tx.get(target)).data()!;
    const code=typeof data.code==='string' ? data.code:undefined;
    const ids=route.stops.flatMap(stop=>stop.orderNumber ? [stop.orderNumber]:[]);
    if (newRoute && code) {
      route.stops=route.stops.map((stop,index)=>({...stop,pointCode:code+'-'+String(index+1).padStart(3,'0')}));
      queueWrite(target,ref=>tx.update(ref,{stops:route.stops}));
    }
    if (typeof data.serviceId!=='string') continue;
    const serviceId=data.serviceId;
    let state=serviceLinks.get(serviceId);
    if (!state) {
      const [service,siblings]=await Promise.all([
        tx.get(db.collection('services').doc(serviceId)),
        tx.get(db.collection('routes').where('serviceId','==',serviceId).select('stops','unassignedStops')),
      ]);
      if (!service.exists || service.get('status')==='completed') throw new EarningsError(409,'staff_service_closed');
      state={dispatched:false,created:0,service,siblings:siblings.docs};
    }
    verifyNewServiceAssignments(route.routeId,route.stops,state.siblings,result,plans,state.service);
    state.dispatched ||= dispatch;
    state.created+=newRoute ? 1:0;
    serviceLinks.set(serviceId,state);
    if (!dispatch) continue;
    const routeNumbers=[...new Set(ids)];
    queueWrite(target,ref=>tx.update(ref,{lunnaOrderIds:routeNumbers}));
    for (let index=0;index<routeNumbers.length;index+=30) {
      const numbers=routeNumbers.slice(index,index+30);
      if (numbers.some(number=>assignedNumbers.has(number))) throw new EarningsError(409,'staff_order_service_conflict');
      numbers.forEach(number=>assignedNumbers.add(number));
      const orders=await tx.get(db.collection('orders').where('number','in',numbers));
      const linked=orders.docs.filter(order=>order.get('rotaExataServiceId')===serviceId);
      if (linked.length!==numbers.length || new Set(linked.map(order=>order.get('number'))).size!==numbers.length ||
          linked.some(order=>order.get('rotaExataRouteId') && order.get('rotaExataRouteId')!==route.routeId &&
            transferTargets.get(order.id)!==route.routeId)) {
        throw new EarningsError(409,'staff_order_service_conflict');
      }
      for (const order of linked) {
        queueWrite(order.ref,ref=>tx.update(ref,{logisticsStatus:'em_rota',rotaExataRouteId:route.routeId,
          rotaExataRouteCode:code ?? null,updatedAt:FieldValue.serverTimestamp()}));
      }
    }
  }
  for (const {service,created,dispatched} of serviceLinks.values()) {
    const value=service.get('routeIds');
    const count=(Array.isArray(value) ? new Set(value).size:0)+created;
    queueWrite(service.ref,ref=>tx.update(ref,{
      'stats.totalRoutes':count,...(dispatched && ['organizing','dispatched'].includes(service.get('status')) ?
        {status:'dispatched'}:{}),updatedAt:FieldValue.serverTimestamp(),
    }));
  }
}

async function applyUnlink(
  db:Firestore,tx:Transaction,unlink:NonNullable<StaffPlanBatch['unlink']>,result:SavedRoutePlanBatch,queueWrite:QueueWrite,
) {
  const route=unlink.routeId ? await tx.get(db.collection('routes').doc(unlink.routeId)):null;
  const service=unlink.serviceId ? await tx.get(db.collection('services').doc(unlink.serviceId)):null;
  if ((route && (staffRouteRevision(route.updateTime)!==unlink.routeRevision ||
      (route.get('serviceId') ?? undefined)!==service?.id)) ||
      (service && (staffRouteRevision(service.updateTime)!==unlink.serviceRevision || service.get('status')==='completed'))) {
    throw new EarningsError(409,'staff_route_conflict');
  }
  const all=Array.isArray(service?.get('allStops')) ? service!.get('allStops') as PlaceValue[]:[];
  const fromService=all.filter(stop=>!stop.unlinkedAt && getStopIdentityKey(stop)===unlink.stopKey);
  const removed=route ? result.existingRoutes[0].removedStops:fromService;
  if (removed.length!==1 || fromService.length>1 || getStopIdentityKey(removed[0])!==unlink.stopKey ||
      pendingStopHasExecution(removed[0],service?.get('source') ?? route?.get('source'))) {
    throw new EarningsError(409,'staff_route_conflict');
  }
  const stop=removed[0];
  const keys=new Set(poolStopKeys(stop));
  const samePoint=(item:PlaceValue)=>poolStopKeys(item).some(key=>keys.has(key));
  if (service) {
    const siblings=await tx.get(db.collection('routes').where('serviceId','==',service.id));
    if (siblings.docs.some(doc=>doc.id!==route?.id && (doc.get('stops') ?? []).some((item:PlaceValue)=>
        !item.unlinkedAt && samePoint(item)))) throw new EarningsError(409,'staff_order_still_on_route');
    const next=all.filter(item=>item.unlinkedAt || !samePoint(item));
    const orderIds=service.get('lunnaOrderIds');
    queueWrite(service.ref,ref=>tx.update(ref,{
      allStops:next,'stats.totalDeliveries':next.filter(item=>!item.unlinkedAt).length,
      unlinkedPoolStopKeys:FieldValue.arrayUnion(...keys),
      ...(Array.isArray(orderIds) ? {lunnaOrderIds:orderIds.filter(id=>id!==stop.orderNumber)}:{}),
      updatedAt:FieldValue.serverTimestamp(),
    }));
  }
  if (route) {
    const orderIds=route.get('lunnaOrderIds');
    const available=route.get('unassignedStops');
    queueWrite(route.ref,ref=>tx.update(ref,{
      ...(Array.isArray(orderIds) ? {lunnaOrderIds:orderIds.filter(id=>id!==stop.orderNumber)}:{}),
      ...(Array.isArray(available) ? {unassignedStops:available.filter(item=>!samePoint(item))}:{}),
      updatedAt:FieldValue.serverTimestamp(),
    }));
  }
  if (!stop.orderNumber) return;
  const sameNumber=db.collection('orders').where('number','==',stop.orderNumber);
  const linked=service ? sameNumber.where('rotaExataServiceId','==',service.id)
    : sameNumber.where('rotaExataRouteId','==',route!.id);
  const docs=await tx.get(linked.select('rotaExataServiceId','rotaExataRouteId'));
  const matches=docs.docs.filter(doc=>(doc.get('rotaExataServiceId') || undefined)===service?.id &&
    (!doc.get('rotaExataRouteId') || doc.get('rotaExataRouteId')===route?.id)).slice(0,2);
  if (!matches.length) {
    // The Source writer may have cleared the link already. Check all matching link fields before accepting that case.
    const remaining=docs.empty ? await tx.get(sameNumber.select('rotaExataServiceId','rotaExataRouteId')):docs;
    if (remaining.docs.some(doc=>doc.get('rotaExataServiceId') || doc.get('rotaExataRouteId'))) {
      throw new EarningsError(409,'staff_order_service_conflict');
    }
  }
  if (matches.length>1) {
    throw new EarningsError(409,'staff_order_service_conflict');
  }
  const order=matches[0];
  if (order && (order.get('rotaExataServiceId') || order.get('rotaExataRouteId'))) {
    queueWrite(order.ref,ref=>tx.update(ref,{logisticsStatus:null,rotaExataServiceId:null,rotaExataServiceCode:null,
      rotaExataRouteId:null,rotaExataRouteCode:null,updatedAt:FieldValue.serverTimestamp()}));
  }
}

function auditStopChanges(db:Firestore,tx:Transaction,actor:Operator,batch:StaffPlanBatch,result:SavedRoutePlanBatch) {
  const writes=new Map<string,{eventType:string;routeId:string;stop:PlaceValue;identity:string;targetRouteId?:string}>();
  const put=(eventType:string,routeId:string,stop:PlaceValue,targetRouteId?:string)=>{
    const identity=getStopIdentityKey(stop);
    if (identity) writes.set(factsHash({eventType,routeId,identity,targetRouteId:targetRouteId ?? null}),
      {eventType,routeId,stop,identity,targetRouteId});
  };
  for (const route of result.existingRoutes) {
    for (const stop of route.removedStops) {
      put('point_removed_from_route',route.routeId,stop);
      const move=batch.transferIntents?.find(item=>item.sourceRouteId===route.routeId && item.stopKey===getStopIdentityKey(stop));
      if (move) put('point_transferred',route.routeId,stop,move.targetRouteId);
    }
    const additions=new Set(route.changes.filter(change=>change.changeType==='added').map(change=>change.stopKey));
    for (const stop of route.stops) if (additions.has(getStopIdentityKey(stop) ?? '')) {
      put('point_added_to_route',route.routeId,stop);
    }
  }
  for (const route of result.createdRoutes) for (const stop of route.stops) put('point_added_to_route',route.routeId,stop);
  for (const [key,{eventType,routeId,stop,identity,targetRouteId}] of writes) {
    const pointId=stop.id || stop.pointCode || stop.orderNumber || stop.placeId || identity;
    tx.create(db.collection('activity_log').doc('staff-'+batch.commandId+'-'+key),{
      timestamp:FieldValue.serverTimestamp(),staffAuditVersion:1,staffAuditOperationId:batch.commandId,
      staffScopeId:actor.scopeId ?? null,canonicalUserId:actor.userId,
      userId:actor.sourceUid ?? actor.userId,userName:actor.name,
      eventType,category:'LOGISTICS',entityType:'point',entityId:pointId,pointId,routeId,
      action:eventType==='point_removed_from_route' ? 'Ponto removido da rota':
        eventType==='point_transferred' ? 'Ponto transferido entre rotas':'Ponto adicionado à rota',
      metadata:{address:stop.address ?? '',orderNumber:stop.orderNumber ?? null,deliveryStatus:stop.deliveryStatus ?? null,
        ...(targetRouteId ? {sourceRouteId:routeId,targetRouteId}:{})},
    });
  }
}

async function syncEditedServiceAddress(
  db:Firestore,tx:Transaction,plan:StaffPlanBatch['existingPlans'][number],saved:SavedRoutePlanBatch['existingRoutes'][number],
  queueWrite:QueueWrite,visibility?:PoolVisibility,
) {
  if (!plan.addressEdit) return;
  const {stopKey,expectedAddress,expectedServiceAddress}=plan.addressEdit;
  const route=await tx.get(db.collection('routes').doc(plan.routeId));
  const current=places(route,'stops').filter(stop=>!stop.unlinkedAt);
  const index=current.findIndex(stop=>getStopIdentityKey(stop)===stopKey);
  const original=current[index];
  const updated=saved.stops[index];
  if (!original || !updated || stopAddressVersion(original)!==expectedAddress ||
      current.length!==saved.stops.length || current.some((stop,i)=>getStopIdentityKey(stop)!==getStopIdentityKey(saved.stops[i])) ||
      current.some((stop,i)=>stop.lat!==plan.baseStops[i]?.lat || stop.lng!==plan.baseStops[i]?.lng)) {
    throw new EarningsError(409,'staff_route_conflict');
  }

  const status=route.get('status');
  const moved=original.lat!==updated.lat || original.lng!==updated.lng;
  if (moved && (status==='dispatched' || status==='in_progress') && !plan.metrics?.encodedPolyline) {
    throw new EarningsError(409,'staff_route_metrics_required');
  }

  const serviceId=route.get('serviceId');
  if (typeof serviceId!=='string' || !serviceId) return;
  if (visibility && !visibility.service(serviceId)) throw new EarningsError(403,'staff_access_denied');
  const service=await tx.get(db.collection('services').doc(serviceId));
  if (!service.exists || service.get('status')==='completed') throw new EarningsError(409,'staff_service_closed');
  const members=places(service,'allStops');
  const [member,...others]=serviceAddressCopies(members,original);
  if (others.length || (member ? stopAddressVersion(member) : null)!==expectedServiceAddress) {
    throw new EarningsError(409,'staff_route_conflict');
  }
  if (!member) return;
  const movedAddress=stopAddressVersion(updated,false)!==stopAddressVersion(original,false);
  const complemento=typeof updated.complemento==='string' && updated.complemento!==original.complemento
    ? updated.complemento:undefined;
  if (!movedAddress && complemento===undefined) return;
  const allStops=members.map(stop=>stop===member ? {
    ...(movedAddress ? copyStopAddress(member,updated):member),
    ...(complemento!==undefined ? {complemento}:{}),
  }:stop);
  queueWrite(service.ref,ref=>tx.update(ref,{allStops,updatedAt:FieldValue.serverTimestamp()}));
}

async function replayPlan(db:Firestore,tx:Transaction,prior:Receipt,batch:StaffPlanBatch,visibility?:PlanningVisibility) {
  const {poolMove,planningAllocations}=batch;
  const ids=[...prior.existingRoutes.map(route=>route.routeId),...prior.createdRoutes];
  const docs=ids.length ? await tx.getAll(...ids.map(id=>db.collection('routes').doc(id))):[];
  const docsById=new Map(docs.map(doc=>[doc.id,doc]));
  const planningTargets=new Set(planningAllocations?.map(allocation=>allocation.targetRouteId));
  if (planningAllocations && visibility) {
    await readPlanningSources(db,tx,planningAllocations,docs,visibility);
    for (const doc of docs.filter(document=>planningTargets.has(document.id))) {
      const serviceId=doc.get('serviceId');
      if (!doc.exists || !visibility.route(doc) || (serviceId && !visibility.service(serviceId))) {
        throw new EarningsError(403,'staff_access_denied');
      }
    }
  }
  const stopsById=new Map(docs.map(doc=>[doc.id,places(doc,'stops').filter(stop=>!stop.unlinkedAt)]));
  let unassignedStops:PlaceValue[]|undefined;
  let routeMetrics:RouteMetrics|undefined;
  if (poolMove && docs[0].exists) {
    const serviceId=docs[0].get('serviceId');
    const service=serviceId ? await tx.get(db.collection('services').doc(serviceId)):undefined;
    const {candidates,mirrors,excluded}=await poolRouteState(db,tx,docs[0],service,visibility);
    unassignedStops=availableRouteStops(candidates,mirrors.map(row=>row.stops),excluded);
    const encodedPolyline=docs[0].get('encodedPolyline');
    const distanceMeters=docs[0].get('distanceMeters');
    const duration=docs[0].get('duration');
    if (typeof encodedPolyline==='string' && typeof distanceMeters==='number' && typeof duration==='string') {
      routeMetrics={encodedPolyline,distanceMeters,duration};
    }
  }
  return {
    existingRoutes:prior.existingRoutes.map(route=>{
      const current=docsById.get(route.routeId);
      const result={...route,stops:stopsById.get(route.routeId) ?? [],removedStops:[],changes:[]};
      if (!current?.exists || (!poolMove && !planningTargets.has(route.routeId))) return result;
      const status=current.get('status'),driverId=current.get('driverId');
      if (poolMove) return {...result,status,driverId};
      const encodedPolyline=current.get('encodedPolyline'),distanceMeters=current.get('distanceMeters'),duration=current.get('duration');
      const metrics={
        encodedPolyline:typeof encodedPolyline==='string' ? encodedPolyline:'',
        distanceMeters:typeof distanceMeters==='number' ? distanceMeters:0,
        duration:typeof duration==='string' ? duration:'0s',
      };
      return {...result,status,driverId,metrics,
        noticeId:driverId===route.driverId && ['dispatched','in_progress'].includes(status) ? route.noticeId:undefined};
    }),
    createdRoutes:prior.createdRoutes.map(routeId=>({routeId,stops:stopsById.get(routeId) ?? []})),
    ...(unassignedStops ? {unassignedStops,routeMetrics}:{}),replayed:true,
  };
}

export async function applyStaffPlanBatch(db:Firestore,actor:Operator,value:unknown,visibility?:PlanningVisibility):Promise<SavedRoutePlanBatch & {replayed:boolean}> {
  const batch=staffPlanBatchSchema.parse(value);
  const fingerprint=factsHash({actor:actor.userId,batch});
  const receipt=db.collection('rotaStaffCommands').doc(batch.commandId);
  try {
    return await db.runTransaction(async tx=>{
      const previous=await tx.get(receipt);
      if (previous.exists) {
        const row=previous.data() as Receipt;
        if (row.fingerprint!==fingerprint) throw new EarningsError(409,'staff_command_conflict');
        return await replayPlan(db,tx,row,batch,visibility);
      }
      const by=actor.sourceUid ?? actor.userId;
      const writes:Array<()=>void>=[];
      const changed:DocumentReference[]=[];
      const queueWrite:QueueWrite=(ref,write)=>{
        writes.push(()=>write(ref));
        changed.push(ref);
      };
      const {plans,pool,routeDocs,services}=await canonicalPlan(db,tx,batch,by,queueWrite,visibility);
      const result=await transactionGateway(db,tx,queueWrite).saveRoutePlanBatchAtomically(plans);
      const transferTargets=await prepareStopTransfers(db,tx,plans,result,routeDocs,services,queueWrite,
        !batch.poolMove && !batch.unlink);
      if (batch.existingPlans[0]?.addressEdit) {
        await syncEditedServiceAddress(db,tx,batch.existingPlans[0],result.existingRoutes[0],queueWrite,visibility);
      }
      if (batch.unlink) await applyUnlink(db,tx,batch.unlink,result,queueWrite);
      await applyDispatchLinks(db,tx,batch,result,plans,queueWrite,transferTargets);
      for (const write of writes) write();
      auditStopChanges(db,tx,actor,batch,result);
      for (const route of result.existingRoutes) {
        if (!route.driverId || !route.changes.length || !['dispatched','in_progress'].includes(route.status)) continue;
        const noticeId=factsHash({commandId:batch.commandId,routeId:route.routeId});
        route.noticeId=noticeId;
        const notice=db.collection('routeChangeNotifications').doc(route.routeId);
        tx.set(notice,{
          routeId:route.routeId,driverId:route.driverId,changes:JSON.parse(JSON.stringify(route.changes)),
          staffNoticeId:noticeId,createdAt:FieldValue.serverTimestamp(),acknowledged:false,
        });
        tx.create(db.collection('rotaStaffRouteNotices').doc(noticeId),{
          routeId:route.routeId,driverId:route.driverId,changeCount:route.changes.length,
          state:'pending',createdAt:FieldValue.serverTimestamp(),
        });
        const routeRef=db.collection('routes').doc(route.routeId);
        tx.update(routeRef,{
          pendingChanges:true,lastModifiedAt:FieldValue.serverTimestamp(),lastModifiedBy:by,
        });
        changed.push(notice,routeRef);
      }
      const existingRoutes=result.existingRoutes.map(({routeId,previousStatus,previousDriverId,status,driverId,noticeId})=>({
        routeId,previousStatus,status,...(previousDriverId ? {previousDriverId}:{}),...(driverId ? {driverId}:{}),...(noticeId ? {noticeId}:{}),
      }));
      const createdRoutes=result.createdRoutes.map(route=>route.routeId);
      tx.create(receipt,{fingerprint,actorId:actor.userId,existingRoutes,createdRoutes,createdAt:FieldValue.serverTimestamp()});
      tx.create(db.collection('activity_log').doc('staff-'+batch.commandId),{
        timestamp:FieldValue.serverTimestamp(),eventType:'route_updated',entityType:'route',entityId:batch.commandId,
        userId:by,canonicalUserId:actor.userId,userName:actor.name,staffAuditVersion:1,staffScopeId:actor.scopeId ?? null,action:'Plano de rotas atualizado',
        metadata:{routeIds:existingRoutes.map(route=>route.routeId),createdRoutes},
      });
      recordBoardWrite(db,tx,actor,batch.commandId,changed);
      return {...result,...(pool ? {unassignedStops:pool.available,routeMetrics:pool.metrics}:{}),replayed:false};
    });
  } catch(error) {
    if (error instanceof RouteStructureConflictError) throw new EarningsError(409,'staff_route_conflict');
    if (error instanceof InvalidDispatchDriverError) throw new EarningsError(409,'staff_driver_unavailable');
    throw error;
  }
}

export async function isStaffPlanReplay(db:Firestore,actor:Operator,batch:StaffPlanBatch) {
  const receipt=await db.collection('rotaStaffCommands').doc(batch.commandId).get();
  return receipt.get('fingerprint')===factsHash({actor:actor.userId,batch});
}
