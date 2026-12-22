import { z } from 'zod';
import { assertEditorResources,editorCanReadRoute,editorCanReadService,editorRouteTarget,planningApplyVisibility,requireStaffEditor } from '@/lib/server/staff/editor-access';
import { staffEditorSurfaceSchema } from '@/lib/staff/access';
import { applyStaffPlanBatch,isStaffPlanReplay } from '@/lib/server/staff/route-plan';
import { PlanningOrderChangedError } from '@/lib/server/staff/lunna-planning';
import { projectStaffEvidencePlace,projectStaffPlace } from '@/lib/server/staff/route-projection';
import { staffPlanBatchSchema } from '@/lib/staff/route-plan-contract';
import { EarningsError,earningsErrorResponse,readJsonBody } from '@/lib/server/earnings/transport';
import { privateJson } from '@/lib/server/earnings/store';

const input=z.object({surface:staffEditorSurfaceSchema,body:staffPlanBatchSchema}).strict();

export async function POST(request:Request) {
  let command:z.infer<typeof staffPlanBatchSchema>|undefined;
  try {
    const parsed=input.safeParse(await readJsonBody(request,1024*1024));
    if (!parsed.success) throw new EarningsError(422,'staff_invalid_plan');
    const {surface,body}=parsed.data;
    command=body;
    const {actor,db}=await requireStaffEditor(request,surface,true);
    await assertEditorResources(db,actor,surface,{
      routeIds:body.existingPlans.map(plan=>plan.routeId),serviceId:body.serviceLink?.serviceId ?? body.unlink?.serviceId,
      creating:!!body.newRoutes?.length,draftId:body.draftDispatch?.routeId,
      replayedDraft:()=>isStaffPlanReplay(db,actor,body),
    });
    const result=await applyStaffPlanBatch(db,actor,body,body.planningAllocations ? planningApplyVisibility(actor,surface):{
      service:id=>editorCanReadService(actor,surface,id),
      route:document=>editorCanReadRoute(actor,surface,editorRouteTarget(document)),
    });
    return privateJson({
      ...result,
      ...(result.unassignedStops ? {unassignedStops:result.unassignedStops.map(projectStaffPlace)}:{}),
      existingRoutes:result.existingRoutes.map(route=>({...route,stops:route.stops.map(stop=>projectStaffEvidencePlace(route.routeId,stop)),
        removedStops:route.removedStops.map(stop=>projectStaffEvidencePlace(route.routeId,stop))})),
      createdRoutes:result.createdRoutes.map(route=>({...route,stops:route.stops.map(stop=>projectStaffEvidencePlace(route.routeId,stop))})),
    });
  } catch(error) {
    // Only identifiers and the reason: the response alone does not say later why a save was refused.
    if (error instanceof EarningsError && error.status === 409) {
      console.warn('[staff-plan] refused',JSON.stringify({code:error.code,commandId:command?.commandId,
        routeIds:command?.existingPlans.map(plan=>plan.routeId),poolMove:command?.poolMove?.kind,unlink:!!command?.unlink}));
    }
    if (error instanceof PlanningOrderChangedError) {
      return privateJson({code:error.code,issues:[{code:error.code,stopId:error.stopId}]},error.status);
    }
    return earningsErrorResponse(error);
  }
}
