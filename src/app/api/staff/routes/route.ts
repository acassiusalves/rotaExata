import { after } from 'next/server';
import { z } from 'zod';
import { requireStaffActor } from '@/lib/server/staff/actor';
import { readStaffBoard,readStaffRouteBoard,readStaffRouteBoardOptions } from '@/lib/server/staff/route-board';
import { compareStaffBoard,shouldCompareStaffBoard } from '@/lib/server/staff/route-board-shadow';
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
      const result=await readStaffBoard(db,query.data);
      const firestoreMs=performance.now()-authorized;
      if (shouldCompareStaffBoard()) {
        const {scopeId,sourceProject}=actor;
        after(()=>compareStaffBoard(db,{scopeId,sourceProject},query.data,result,firestoreMs));
      }
      const response=privateJson(result);
      response.headers.set('Server-Timing',`auth;dur=${Math.round(authorized-started)}, firestore;dur=${Math.round(firestoreMs)}`);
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
