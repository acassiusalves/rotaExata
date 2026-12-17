import { z } from 'zod';
import { assertEditorResources,editorCanReadRoute,editorCanReadService,editorRouteTarget,planningEditorVisibility,requireStaffEditor } from '@/lib/server/staff/editor-access';
import { staffCursorInput } from '@/lib/server/staff/query-page';
import { readPlanningStops,readStaffEditor } from '@/lib/server/staff/editor-read';
import { planningCursor } from '@/lib/server/staff/planning-cursor';
import { applyStaffEditorCommand } from '@/lib/server/staff/editor-commands';
import { staffEditorReadSchema,staffEditorCommandSchema } from '@/lib/staff/editor-contract';
import { staffEditorSurfaceSchema,staffOperationAllowed } from '@/lib/staff/access';
import type { PoolVisibility } from '@/lib/server/staff/pool-state';
import { privateJson } from '@/lib/server/earnings/store';
import { EarningsError,earningsErrorResponse,readJsonBody } from '@/lib/server/earnings/transport';

const input=z.object({surface:staffEditorSurfaceSchema,body:staffEditorReadSchema,cursor:staffCursorInput.optional()}).strict();
const mutation=z.object({surface:staffEditorSurfaceSchema,body:staffEditorCommandSchema}).strict();

export async function POST(request:Request) {
  try {
    const parsed=input.safeParse(await readJsonBody(request,8192));
    if (!parsed.success) throw new EarningsError(422,'staff_invalid_editor_selection');
    const {surface,body}=parsed.data;
    const {actor,db}=await requireStaffEditor(request,surface);
    if (body.kind==='route') await assertEditorResources(db,actor,surface,{routeIds:[body.id]});
    if (body.kind==='service' || body.kind==='service-routes') await assertEditorResources(db,actor,surface,{serviceId:body.id});
    const visibility:PoolVisibility={
      service:id=>editorCanReadService(actor,surface,id),
      route:document=>editorCanReadRoute(actor,surface,editorRouteTarget(document)),
    };
    if (body.kind==='planning-stops') {
      if (!('anchor' in surface) || surface.view!==`${body.scope}-follow` || surface.anchor!==body.id) {
        throw new EarningsError(403,'staff_access_denied');
      }
      if (body.scope==='route') await assertEditorResources(db,actor,surface,{routeIds:[body.id]});
      else await assertEditorResources(db,actor,surface,{serviceId:body.id});
      const cursor=planningCursor(actor,body);
      const page=await readPlanningStops(db,body,cursor.open(parsed.data.cursor),planningEditorVisibility(actor,surface));
      return privateJson({...page,cursor:cursor.seal(page.cursor)});
    }
    const result=await readStaffEditor(db,body,parsed.data.cursor,visibility);
    if ((body.kind==='service-routes'||body.kind==='active'||body.kind==='scheduled') && 'records' in result) {
      return privateJson({...result,records:result.records?.filter(route=>route && editorCanReadRoute(actor,surface,route))});
    }
    if (body.kind==='orders' && 'records' in result && !staffOperationAllowed(actor,'route:read')) {
      return privateJson({...result,records:result.records?.filter(row=>row && (
        surface.view==='route-follow' && 'rotaExataRouteId' in row && row.rotaExataRouteId===surface.anchor ||
        (surface.view==='service-follow'||surface.view==='service-organize') &&
          'rotaExataServiceId' in row && row.rotaExataServiceId===surface.anchor))});
    }
    return privateJson(result);
  } catch(error) {return earningsErrorResponse(error);}
}

export async function PATCH(request:Request) {
  try {
    const parsed=mutation.safeParse(await readJsonBody(request,1024*1024));
    if (!parsed.success) throw new EarningsError(422,'staff_invalid_editor_command');
    const {surface,body}=parsed.data;
    const {actor,db}=await requireStaffEditor(request,surface,true);
    if (body.kind==='edit-service-pool-stop') {
      if ((surface.view!=='service-organize' && surface.view!=='service-follow') || surface.anchor!==body.serviceId) {
        throw new EarningsError(403,'staff_access_denied');
      }
      await assertEditorResources(db,actor,surface,{serviceId:body.serviceId});
    } else {
      await assertEditorResources(db,actor,surface,{routeIds:[body.routeId]});
    }
    const visibility:PoolVisibility={
      service:id=>editorCanReadService(actor,surface,id),
      route:document=>editorCanReadRoute(actor,surface,editorRouteTarget(document)),
    };
    return privateJson(await applyStaffEditorCommand(db,actor,body,
      body.kind==='edit_planning_stop' ? planningEditorVisibility(actor,surface):visibility));
  } catch(error) {return earningsErrorResponse(error);}
}
