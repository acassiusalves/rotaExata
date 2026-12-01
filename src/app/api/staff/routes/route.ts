import { z } from 'zod';
import { requireStaffActor } from '@/lib/server/staff/actor';
import { countStaffBoardServices,readStaffBoardIndependent,readStaffBoardPage,readStaffRouteBoard,readStaffRouteBoardOptions } from '@/lib/server/staff/route-board';
import { staffSourceDb } from '@/lib/server/staff/source';
import { createStaffDraft } from '@/lib/server/staff/route-draft';
import { staffCursorInput } from '@/lib/server/staff/query-page';
import { staffBoardQuery,staffRouteDraftSchema } from '@/lib/staff/route-contract';
import { earningsErrorResponse,EarningsError,readJsonBody } from '@/lib/server/earnings/transport';
import { privateJson } from '@/lib/server/earnings/store';

const listQuery=z.object({cursor:staffCursorInput.optional(),view:z.enum(['services','drivers']).optional()}).strict();

export async function GET(request:Request) {
  try {
    const started=performance.now();
    const actor=await requireStaffActor(request,'routes:list');
    const authorized=performance.now();
    const input=Object.fromEntries(new URL(request.url).searchParams);
    if (input.view==='board') {
      const query=staffBoardQuery.safeParse(input);
      if (!query.success) throw new EarningsError(422,'staff_invalid_query');
      const db=staffSourceDb(actor);
      const {part,q}=query.data;
      const result=part==='total' ? await countStaffBoardServices(db,q):
        part==='independent' ? await readStaffBoardIndependent(db,q):await readStaffBoardPage(db,query.data);
      const response=privateJson(result);
      response.headers.set('Server-Timing',`auth;dur=${Math.round(authorized-started)}, firestore;dur=${Math.round(performance.now()-authorized)}`);
      return response;
    }
    const query=listQuery.safeParse(input);
    if (!query.success) throw new EarningsError(422,'staff_invalid_query');
    const db=staffSourceDb(actor);
    return privateJson(query.data.view ? await readStaffRouteBoardOptions(db,query.data.view,query.data.cursor):await readStaffRouteBoard(db,query.data.cursor));
  } catch(error) {return earningsErrorResponse(error);}
}

export async function POST(request:Request) {
  try {
    const actor=await requireStaffActor(request,'route:create');
    const body=staffRouteDraftSchema.safeParse(await readJsonBody(request,512*1024));
    if (!body.success) throw new EarningsError(422,'staff_invalid_draft');
    return privateJson(await createStaffDraft(staffSourceDb(actor),actor,body.data));
  } catch(error) {return earningsErrorResponse(error);}
}
