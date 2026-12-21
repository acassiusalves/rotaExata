import { z } from 'zod';
import { routeDocumentId,routeRevisionSchema,staffPlannedPlaceSchema,stopAddressVersionSchema } from './route-contract.ts';

const optionalDate=z.string().datetime({offset:true}).optional();
const color=z.string().regex(/^#[a-f0-9]{3,8}$/i).optional();
export const staffRouteMetricsSchema=z.object({
  encodedPolyline:z.string().max(120_000),distanceMeters:z.number().min(0).max(10_000_000),duration:z.string().regex(/^\d+(?:\.\d+)?s$/),
}).strict();
const planningPatch=z.object({
  name:z.string().trim().min(1).max(150).optional(),
  plannedDate:optionalDate,origin:staffPlannedPlaceSchema.strict().optional(),
  status:z.literal('dispatched').optional(),driverId:routeDocumentId.optional(),
  period:z.string().max(30).optional(),color,
}).strict();
const placeIdentity=staffPlannedPlaceSchema.pick({id:true,placeId:true,orderNumber:true,address:true,lat:true,lng:true})
  .partial().extend({pointCode:z.string().max(150).optional()}).strict();
const plannedStop=staffPlannedPlaceSchema.partial().extend({
  pointCode:z.string().max(150).optional(),
  _originalStopKey:z.string().max(400).optional(),
}).strict();
const existing=z.object({
  routeId:routeDocumentId,expectedStatus:z.enum(['draft','pending','dispatched','in_progress']).optional(),
  manualAddition:z.literal(true).optional(),
  baseStops:z.array(placeIdentity).max(400),plannedStops:z.array(plannedStop).max(400),metrics:staffRouteMetricsSchema.optional(),
  unassignedStops:z.array(plannedStop).max(400).optional(),
  metadata:planningPatch.optional(),
  addressEdit:z.object({
    stopKey:z.string().min(1).max(400),expectedAddress:stopAddressVersionSchema,
    expectedServiceAddress:stopAddressVersionSchema.nullable(),
  }).strict().optional(),
}).strict();
const newRoute=z.object({
  routeId:routeDocumentId,
  data:planningPatch.extend({status:z.enum(['draft','dispatched']),name:z.string().trim().min(1).max(150),
    plannedDate:z.string().datetime({offset:true}),origin:staffPlannedPlaceSchema.strict(),
    encodedPolyline:staffRouteMetricsSchema.shape.encodedPolyline,distanceMeters:staffRouteMetricsSchema.shape.distanceMeters,
    duration:staffRouteMetricsSchema.shape.duration,routeKey:z.string().regex(/^[A-Z]{1,3}$/).optional(),
  }).strict(),
  plannedStops:z.array(plannedStop).min(1).max(400),
}).strict();
export const lunnaPlanningOrderIdSchema=z.string().min(1).max(256)
  .refine(id=>id!=='.' && id!=='..' && !/[\/\u0000-\u001f\u007f]/.test(id));
const planningAllocation=z.object({
  orderId:lunnaPlanningOrderIdSchema,stopId:routeDocumentId,targetRouteId:routeDocumentId,
  requestedRouteId:routeDocumentId.optional(),
  expectedDriverId:routeDocumentId,expectedAddress:stopAddressVersionSchema,
}).strict();
export type PlanningAllocation=z.infer<typeof planningAllocation>;

export const staffPlanBatchSchema=z.object({
  commandId:z.string().uuid(),existingPlans:z.array(existing).max(40),newRoutes:z.array(newRoute).max(40).optional(),
  transferIntents:z.array(z.object({sourceRouteId:routeDocumentId,targetRouteId:routeDocumentId,stopKey:z.string().max(400)}).strict()).optional(),
  poolMove:z.object({kind:z.enum(['allocate','return']),routeId:routeDocumentId,stopKey:z.string().min(1).max(400)}).strict().optional(),
  planningAllocations:z.array(planningAllocation).min(1).max(200).optional(),
  unlink:z.object({
    routeId:routeDocumentId.optional(),routeRevision:routeRevisionSchema.optional(),
    serviceId:routeDocumentId.optional(),serviceRevision:routeRevisionSchema.optional(),
    stopKey:z.string().min(1).max(400),
  }).strict().optional(),
  draftDispatch:z.object({routeId:routeDocumentId,revision:routeRevisionSchema,key:z.string().regex(/^[A-Z]{1,3}$/)}).strict().optional(),
  serviceLink:z.object({serviceId:routeDocumentId,routeIds:z.array(routeDocumentId).min(1),requireUnplanned:z.literal(true).optional()}).strict().optional(),
}).strict().superRefine((batch,ctx)=>{
  const created=batch.newRoutes ?? [];
  const ids=[...batch.existingPlans.map(plan=>plan.routeId),...created.map(route=>route.routeId)];
  const issue=(message:string)=>ctx.addIssue({code:z.ZodIssueCode.custom,message});
  if ((!ids.length && !batch.unlink) || new Set(ids).size!==ids.length) issue('duplicate_or_empty_route_plan');
  if (batch.existingPlans.some(plan=>plan.metadata?.status==='dispatched' &&
      (!plan.metadata.driverId || !['draft','pending'].includes(plan.expectedStatus ?? '')))) issue('invalid_dispatch_plan');
  if (created.some(route=>route.data.status==='dispatched' && !route.data.driverId)) issue('unassigned_dispatch');
  if (batch.existingPlans.some(plan=>plan.manualAddition) &&
      (batch.existingPlans.length!==1 || created.length || batch.transferIntents?.length || batch.poolMove ||
        batch.unlink || batch.draftDispatch || batch.serviceLink || batch.existingPlans[0].addressEdit ||
        batch.existingPlans[0].metadata || batch.existingPlans[0].unassignedStops || !batch.existingPlans[0].expectedStatus)) {
    issue('invalid_manual_addition');
  }
  if (batch.existingPlans.some(plan=>plan.addressEdit) &&
      (batch.existingPlans.length!==1 || created.length || batch.transferIntents?.length || batch.poolMove ||
        batch.unlink || batch.draftDispatch || batch.serviceLink || batch.existingPlans[0].metadata || batch.existingPlans[0].unassignedStops)) {
    issue('invalid_stop_address_edit');
  }
  const transfers=batch.transferIntents ?? [];
  if (new Set(transfers.map(move=>JSON.stringify([move.sourceRouteId,move.stopKey]))).size!==transfers.length ||
      new Set(transfers.map(move=>JSON.stringify([move.targetRouteId,move.stopKey]))).size!==transfers.length) {
    issue('duplicate_stop_transfer');
  }
  if (batch.planningAllocations) {
    const allocations=batch.planningAllocations;
    const targets=new Set(allocations.map(item=>item.targetRouteId));
    const plannedRoutes=new Map(batch.existingPlans.map(plan=>[plan.routeId,plan]));
    if (new Set(allocations.map(item=>item.orderId)).size!==allocations.length ||
        new Set(allocations.map(item=>item.stopId)).size!==allocations.length ||
        batch.poolMove || batch.unlink ||
        transfers.some(move=>targets.has(move.sourceRouteId) || targets.has(move.targetRouteId)) ||
        allocations.some(item=>{
          const plan=plannedRoutes.get(item.targetRouteId);
          return !plan || plan.metadata || plan.addressEdit || plan.manualAddition || plan.unassignedStops ||
            plan.plannedStops.filter(stop=>stop.id===item.stopId).length!==1;
        })) issue('invalid_planning_allocation');
  }
  if (batch.poolMove) {
    const [plan]=batch.existingPlans;
    if (ids.length!==1 || plan?.routeId!==batch.poolMove.routeId || !plan.expectedStatus ||
        plan.metadata || plan.unassignedStops || created.length || transfers.length || batch.unlink || batch.draftDispatch || batch.serviceLink) {
      issue('invalid_pool_move');
    }
  }
  if (batch.unlink) {
    const {routeId,routeRevision,serviceId,serviceRevision}=batch.unlink;
    if ((!routeId && !serviceId) || Boolean(routeId)!==Boolean(routeRevision) || Boolean(serviceId)!==Boolean(serviceRevision) ||
        ids.length!==(routeId ? 1:0) || (routeId && !batch.existingPlans.some(plan=>plan.routeId===routeId)) ||
        batch.transferIntents?.length || batch.draftDispatch || batch.serviceLink) issue('invalid_unlink');
  }
  if (batch.draftDispatch && (created.length!==1 || created[0].data.status!=='dispatched' ||
      batch.serviceLink || ids.includes(batch.draftDispatch.routeId))) issue('invalid_draft_dispatch');
  if (batch.serviceLink && (new Set(batch.serviceLink.routeIds).size!==created.length ||
      batch.serviceLink.routeIds.some(id=>!created.some(route=>route.routeId===id)))) issue('invalid_service_link');
});

export type StaffPlanBatch=z.infer<typeof staffPlanBatchSchema>;
