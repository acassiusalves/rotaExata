import { z } from 'zod';
import { requireStaffActor } from '@/lib/server/staff/actor';
import { EarningsError,earningsErrorResponse,readJsonBody } from '@/lib/server/earnings/transport';
import { privateJson } from '@/lib/server/earnings/store';
import { resolveStaffMapsLink } from '@/lib/server/maps-link';
import { requireStaffEditor } from '@/lib/server/staff/editor-access';
import { staffEditorSurfaceSchema } from '@/lib/staff/access';

const input=z.object({url:z.string().trim().min(1).max(4096)}).strict();

const planningInput=input.extend({surface:staffEditorSurfaceSchema}).strict();
export async function POST(request:Request) {
  try {
    const view=new URL(request.url).searchParams.get('view');
    if (view==='planning') {
      const body=planningInput.safeParse(await readJsonBody(request,8192));
      if (!body.success) throw new EarningsError(422,'staff_invalid_maps_link');
      const {surface,url}=body.data;
      if (surface.view!=='service-organize' && surface.view!=='service-follow') {
        throw new EarningsError(403,'staff_access_denied');
      }
      await requireStaffEditor(request,surface);
      return privateJson(await resolveStaffMapsLink(url));
    }
    if (view!==null && view!=='settings') throw new EarningsError(422,'staff_invalid_query');
    await requireStaffActor(request,view==='settings'?'settings:manage':'route:create');
    const body=input.safeParse(await readJsonBody(request,8192));
    if (!body.success) throw new EarningsError(422,'staff_invalid_maps_link');
    return privateJson(await resolveStaffMapsLink(body.data.url));
  } catch(error) {return earningsErrorResponse(error);}
}
