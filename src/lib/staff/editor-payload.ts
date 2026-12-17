import { staffPlannedPlaceSchema } from './route-contract.ts';
import { staffPlanBatchSchema,type StaffPlanBatch } from './route-plan-contract.ts';
import type { RoutePlanBatchInput } from '../route-stop-mutations.ts';
import { driverTimestamp } from '../driver/runtime-contract.ts';

export const editorPlannedStop=staffPlannedPlaceSchema.partial().extend({
  pointCode:staffPlannedPlaceSchema.shape.id.optional(),
  _originalStopKey:staffPlannedPlaceSchema.shape.placeId.optional(),
});

export function editorStop(value:unknown) {
  return editorPlannedStop.parse(value);
}

function metadata(data:Record<string,unknown>) {
  return {
    name:data.name,origin:data.origin ? staffPlannedPlaceSchema.parse(data.origin):undefined,
    plannedDate:driverTimestamp(data.plannedDate) ?? undefined,color:data.color,period:data.period,
    driverId:typeof data.driverId==='string' && data.driverId ? data.driverId:undefined,
    status:data.status,
  };
}

export function staffPlanPayload(commandId:string,input:RoutePlanBatchInput & {draftDispatch?:unknown;unlink?:unknown;poolMove?:StaffPlanBatch['poolMove']}) {
  const plannedRoutes=new Map(input.planningAllocations?.map(item=>[item.stopId,item.targetRouteId]));
  return staffPlanBatchSchema.parse({
    commandId,
    existingPlans:input.existingPlans.map(plan=>({
      routeId:plan.routeId,expectedStatus:plan.expectedStatus,metrics:plan.metrics,addressEdit:plan.addressEdit,manualAddition:plan.manualAddition,
      baseStops:plan.baseStops.map(({id,placeId,pointCode,orderNumber,address,lat,lng})=>({
        id:typeof id==='number' ? String(id):id,placeId,pointCode,orderNumber,address,lat,lng,
      })),
      plannedStops:plan.plannedStops.map(stop=>{
        const id=stop.id!=null ? String(stop.id):undefined;
        if (id && plannedRoutes.get(id)===plan.routeId) {
          return editorStop({id,orderNumber:stop.orderNumber,lat:stop.lat,lng:stop.lng});
        }
        return editorStop({...stop,id});
      }),
      metadata:plan.metadata && Object.keys(plan.metadata).length ? metadata(plan.metadata):undefined,
      unassignedStops:Array.isArray(plan.metadata?.unassignedStops) ? plan.metadata!.unassignedStops.map(editorStop):undefined,
    })),
    newRoutes:input.newRoutes?.map(route=>({
      routeId:route.routeId,plannedStops:route.plannedStops.map(editorStop),
      data:{...metadata(route.data),routeKey:route.data.routeKey,encodedPolyline:route.data.encodedPolyline,
        distanceMeters:route.data.distanceMeters,duration:route.data.duration},
    })),
    poolMove:input.poolMove,planningAllocations:input.planningAllocations,transferIntents:input.transferIntents,
    serviceLink:input.serviceLink,draftDispatch:input.draftDispatch,unlink:input.unlink,
  });
}
