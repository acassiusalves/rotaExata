import { randomUUID } from 'node:crypto';
import { FieldValue,type DocumentReference,type Firestore } from 'firebase-admin/firestore';
import { factsHash } from '../../../../functions/src/earnings-source-adapter.ts';
import { staffEditorCommandSchema,type StaffEditorCommand } from '../../staff/editor-contract.ts';
import { routeDocumentId } from '../../staff/route-contract.ts';
import { availableRouteStops,getStopIdentityKey,poolStopKeys } from '../../route-stop-utils.ts';
import { clearEmptyMunicipalityFields } from '../../geocoded-municipality.ts';
import { stopAddressVersion } from '../../stop-address.ts';
import type { PlaceValue } from '../../types';
import { EarningsError } from '../earnings/transport.ts';
import { staffRouteRevision } from './route-commands.ts';
import { recordBoardWrite,type BoardWriteActor } from './route-board-write.ts';
import { servicePoolState,type PoolVisibility } from './pool-state.ts';
import { LUNNA_PLANNING_STOPS,planningEntry } from './lunna-planning.ts';
import { projectPlanningStop } from './editor-read.ts';

type EditorActor=BoardWriteActor & {sourceUid?:string;name:string};
export const staffManualStopPrefix='staff-manual-';
export const staffManualStopId=/^staff-manual-[a-f0-9-]{36}$/;

export function normalizedStaffStopId(stop:Partial<PlaceValue> | null | undefined) {
  return stop?.id==null ? '':String(stop.id).trim().toLowerCase();
}

export function assertDistinctStaffArrangedStops(routes:{stops:Partial<PlaceValue>[]}[]) {
  const identities=new Set<string>();
  const ids=new Set<string>();
  for (const route of routes) {
    if (!Array.isArray(route?.stops)) throw new EarningsError(409,'staff_route_conflict');
    for (const stop of route.stops) {
      const key=getStopIdentityKey(stop);
      const id=normalizedStaffStopId(stop);
      if ((key && identities.has(key)) || (id && ids.has(id))) throw new EarningsError(409,'staff_route_conflict');
      if (key) identities.add(key);
      if (id) ids.add(id);
    }
  }
}

const activeStatuses=['draft','pending','dispatched','in_progress'];

async function editPlanningStop(db:Firestore,actor:EditorActor,
  command:Extract<StaffEditorCommand,{kind:'edit_planning_stop'}>,visibility:PoolVisibility|undefined) {
  const queued=db.collection(LUNNA_PLANNING_STOPS).doc(command.orderId);
  const target=db.collection('routes').doc(command.routeId);
  const receipt=db.collection('rotaStaffCommands').doc(command.commandId);
  const fingerprint=factsHash({actor:actor.userId,command});
  const stamp=FieldValue.serverTimestamp;
  return db.runTransaction(async tx=>{
    const [previous,route,snapshot]=await tx.getAll(receipt,target,queued);
    if (!route.exists || !visibility?.route(route)) throw new EarningsError(403,'staff_access_denied');
    if (previous.exists && previous.get('fingerprint')!==fingerprint) throw new EarningsError(409,'staff_command_conflict');
    const entry=planningEntry(snapshot);
    if (!entry || entry.stopId!==command.stopId || entry.requestedRouteId!==route.id ||
      (route.get('serviceId') ?? null)!==entry.serviceId) throw new EarningsError(409,'staff_planning_stale');
    if (entry.serviceId && !visibility.service(entry.serviceId)) throw new EarningsError(403,'staff_access_denied');
    if (previous.exists) return {ok:true,replayed:true,planningStop:projectPlanningStop(entry)};
    if (!['dispatched','in_progress'].includes(route.get('status'))) throw new EarningsError(409,'staff_route_closed');
    if (entry.serviceId) {
      const service=await tx.get(db.collection('services').doc(entry.serviceId));
      if (!service.exists || service.get('status')==='completed' || service.get('source')!=='lunna') {
        throw new EarningsError(409,'staff_service_closed');
      }
    }
    if (command.expectedAddress!==stopAddressVersion(entry.stop)) throw new EarningsError(409,'staff_planning_stale');

    const stop={...entry.stop,...command.address};
    clearEmptyMunicipalityFields(stop,command.address);
    if (stopAddressVersion(stop,false)!==stopAddressVersion(entry.stop,false)) {
      delete stop.addressSeverity;
      delete stop.validationIssues;
      delete stop.hasValidationIssues;
    }
    tx.update(queued,{stop});
    tx.create(receipt,{fingerprint,actorId:actor.userId,entityId:queued.id,kind:command.kind,createdAt:stamp()});
    tx.create(db.collection('activity_log').doc('staff-'+command.commandId),{
      timestamp:stamp(),userId:actor.sourceUid ?? actor.userId,canonicalUserId:actor.userId,userName:actor.name,
      eventType:'planning_stop_updated',entityType:'lunna_planning_stop',entityId:queued.id,routeId:route.id,action:command.kind,
    });
    return {ok:true,replayed:false,planningStop:projectPlanningStop({...entry,stop})};
  });
}

export async function applyStaffEditorCommand(db:Firestore,actor:EditorActor,value:unknown,visibility?:PoolVisibility) {
  const command:StaffEditorCommand=staffEditorCommandSchema.parse(value);
  if (command.kind==='edit_planning_stop') return editPlanningStop(db,actor,command,visibility);
  const editingService=command.kind==='edit-service-pool-stop';
  const collection=editingService ? 'services' : 'routes';
  const entityId=editingService ? command.serviceId : command.routeId;
  const target=db.collection(collection).doc(entityId);
  const receipt=db.collection('rotaStaffCommands').doc(command.commandId);
  const fingerprint=factsHash({actor:actor.userId,command});
  const stamp=FieldValue.serverTimestamp;
  return db.runTransaction(async tx=>{
    const [previous,snapshot]=await tx.getAll(receipt,target);
    if (previous.exists) {
      if (previous.get('fingerprint')!==fingerprint) throw new EarningsError(409,'staff_command_conflict');
      const stopId=previous.get('manualStopId');
      return {ok:true,replayed:true,...(command.kind==='add-manual-stop' && typeof stopId==='string' ?
        {stop:{...command.stop,id:stopId}}:{})};
    }
    if (!snapshot.exists) throw new EarningsError(404,'staff_resource_not_found');
    if (staffRouteRevision(snapshot.updateTime)!==command.revision) throw new EarningsError(409,'staff_route_conflict');
    const data=snapshot.data()!;
    if (collection==='routes' && !activeStatuses.includes(data.status)) throw new EarningsError(409,'staff_route_closed');

    let manualStop;
    const changed:DocumentReference[]=[];
    switch (command.kind) {
      case 'arrange': {
        if (data.status!=='draft') throw new EarningsError(409,'staff_route_conflict');
        const saved=(Array.isArray(data.organizedRoutes) ? data.organizedRoutes:[]).filter(route=>route?.dispatched===true);
        const alreadyDispatched=new Set(saved.map(route=>route.key));
        const keys=new Set(command.routes.map(route=>route.key));
        if (keys.size!==command.routes.length || command.routes.some(route=>alreadyDispatched.has(route.key))) {
          throw new EarningsError(409,'staff_route_conflict');
        }
        const pending=command.routes.map(route=>({...route,dispatched:false}));
        const organizedRoutes=[...saved,...pending];
        assertDistinctStaffArrangedStops([
          ...organizedRoutes,...(command.unassignedStops ? [{stops:command.unassignedStops}]:[]),
        ]);
        tx.update(target,{organizedRoutes,
          ...(command.unassignedStops ? {unassignedStops:command.unassignedStops}:{}),
          routeNames:Object.fromEntries(organizedRoutes.map(route=>[route.key,route.name])),updatedAt:stamp()});
        changed.push(target);
        break;
      }
      case 'add-manual-stop': {
        if (data.status!=='draft' || data.serviceId) throw new EarningsError(409,'staff_route_conflict');
        manualStop={...command.stop,id:staffManualStopPrefix+randomUUID()};
        tx.create(db.collection('rotaStaffCommands').doc(manualStop.id),{
          kind:command.kind,entityId,draftCreation:staffRouteRevision(snapshot.createTime),
          createdAt:stamp(),
        });
        break;
      }
      case 'edit-service-pool-stop':
      case 'edit-pool-stop': {
        const serviceId=editingService ? snapshot.id : typeof data.serviceId==='string' ? data.serviceId:undefined;
        const service=editingService ? snapshot : serviceId ? await tx.get(db.collection('services').doc(serviceId)):undefined;
        if (service && (!service.exists || service.get('status')==='completed')) {
          throw new EarningsError(409,'staff_service_closed');
        }
        const siblings=serviceId ? (await tx.get(db.collection('routes').where('serviceId','==',serviceId))).docs:[snapshot];
        const {targetPool,members,candidates,mirrors,excluded}=servicePoolState(editingService ? undefined:snapshot,siblings,service,visibility);
        const existing=availableRouteStops(candidates,mirrors.map(row=>row.stops),excluded)
          .find(stop=>getStopIdentityKey(stop)===command.stopKey);
        if (!existing || command.expectedAddress !== undefined && command.expectedAddress !== stopAddressVersion(existing) || (editingService && !members.some(stop=>!stop.unlinkedAt && getStopIdentityKey(stop)===command.stopKey))) {
          throw new EarningsError(409,'staff_route_conflict');
        }
        if (serviceId && existing.orderNumber) {
          const orders=await tx.get(db.collection('orders').where('number','==',existing.orderNumber));
          if (orders.docs.filter(order=>order.get('rotaExataServiceId')===serviceId).length!==1) {
            throw new EarningsError(409,'staff_order_service_conflict');
          }
        }
        const {id:_id,pointCode:_pointCode,orderNumber:_orderNumber,...fields}=command.stop;
        const applyAddressEdit=(stop:PlaceValue)=>{
          const result={...stop,...fields};
          clearEmptyMunicipalityFields(result,result);
          return result;
        };
        const edited=applyAddressEdit(existing);
        if (getStopIdentityKey(edited)!==command.stopKey || !edited.lat || !edited.lng) {
          throw new EarningsError(409,'staff_route_conflict');
        }
        const keys=new Set(poolStopKeys(edited));
        const updateCopies=(copies:PlaceValue[])=>{
          const matches=copies.flatMap((stop,index)=>!stop.unlinkedAt &&
            poolStopKeys(stop).some(key=>keys.has(key)) ? [index]:[]);
          if (matches.length>1) throw new EarningsError(409,'staff_route_conflict');
          const [index]=matches;
          return index===undefined ? [...copies,edited]:copies.map((stop,i)=>index===i ? applyAddressEdit(stop):stop);
        };
        if (!editingService) {
          tx.update(target,{unassignedStops:updateCopies(targetPool),updatedAt:stamp()});
          changed.push(target);
        }
        if (service) {
          const allStops=updateCopies(members);
          tx.update(service.ref,{allStops,'stats.totalDeliveries':allStops.filter(stop=>!stop.unlinkedAt).length,updatedAt:stamp()});
          changed.push(service.ref);
        }
        break;
      }
      case 'route-pool': {
        const assigned=new Set((Array.isArray(data.stops) ? data.stops:[]).map(stop=>String(stop?.id ?? stop?.placeId)));
        if (command.stops.some(stop=>assigned.has(stop.id))) throw new EarningsError(409,'staff_route_conflict');
        tx.update(target,{unassignedStops:command.stops,updatedAt:stamp()});
        changed.push(target);
        break;
      }
      case 'delete-draft': {
        if (data.status!=='draft') throw new EarningsError(409,'staff_route_conflict');
        const serviceId=routeDocumentId.safeParse(data.serviceId);
        if (serviceId.success) {
          const service=await tx.get(db.collection('services').doc(serviceId.data));
          const link=service.get('routeIds');
          if (service.exists && Array.isArray(link)) {
            const routeIds=link.filter(id=>id!==entityId);
            tx.update(service.ref,{routeIds,'stats.totalRoutes':routeIds.length,updatedAt:stamp()});
            changed.push(service.ref);
          }
        }
        tx.delete(target);
        changed.push(target);
        break;
      }
    }
    tx.create(receipt,{fingerprint,actorId:actor.userId,entityId,kind:command.kind,createdAt:stamp(),
      ...(manualStop ? {manualStopId:manualStop.id}:{})});
    tx.create(db.collection('activity_log').doc('staff-'+command.commandId),{
      timestamp:stamp(),userId:actor.sourceUid ?? actor.userId,canonicalUserId:actor.userId,userName:actor.name,
      eventType:command.kind==='delete-draft' ? 'route_deleted':'route_updated',
      entityType:editingService ? 'service' : 'route',entityId,
      action:command.kind,
    });
    recordBoardWrite(db,tx,actor,command.commandId,changed);
    return {ok:true,replayed:false,...(manualStop ? {stop:manualStop}:{})};
  });
}
