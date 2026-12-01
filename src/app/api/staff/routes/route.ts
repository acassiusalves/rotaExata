import { after } from 'next/server';
import { z } from 'zod';
import { requireStaffActor,requireStaffBoardActor } from '@/lib/server/staff/actor';
import { readStaffBoard,readStaffRouteBoard,readStaffRouteBoardOptions } from '@/lib/server/staff/route-board';
import { pruneVerifiedBoardWrites,readStaffBoardPilot } from '@/lib/server/staff/route-board-pilot';
import { compareStaffBoard,shouldCompareStaffBoard } from '@/lib/server/staff/route-board-shadow';
import { staffSourceDb } from '@/lib/server/staff/source';
import { createStaffDraft } from '@/lib/server/staff/route-draft';
import { staffCursorInput } from '@/lib/server/staff/query-page';
import { staffBoardFreshnessHeader,staffBoardQuery,staffRouteDraftSchema } from '@/lib/staff/route-contract';
import { earningsErrorResponse,EarningsError,readJsonBody } from '@/lib/server/earnings/transport';
import { privateJson } from '@/lib/server/earnings/store';

const listQuery=z.object({cursor:staffCursorInput.optional(),view:z.enum(['services','drivers']).optional()}).strict();

export async function GET(request:Request) {
  try {
    const started=performance.now();
    const input=Object.fromEntries(new URL(request.url).searchParams);
    if (input.view==='board') {
      const actor=await requireStaffBoardActor(request,'routes:list');
      const authorized=performance.now();
      const query=staffBoardQuery.safeParse(input);
      if (!query.success) throw new EarningsError(422,'staff_invalid_query');
      const db=staffSourceDb(actor);
      const forceOrigin=request.headers.get(staffBoardFreshnessHeader)==='firestore';
      const pilot=actor.boardPilotActive && actor.boardPilotMember && !forceOrigin ?
        await readStaffBoardPilot(db,actor,query.data,request.signal):undefined;
      const pilotMs=performance.now()-authorized;
      const originStarted=performance.now();
      const source=pilot?.source ?? 'firestore';
      const result=pilot?.source==='supabase' ? pilot.data:await readStaffBoard(db,query.data);
      const firestoreMs=performance.now()-originStarted;
      if (pilot?.verified?.length) {
        const {verified}=pilot;
        after(()=>pruneVerifiedBoardWrites(db,verified));
      }
      if (source==='firestore' && shouldCompareStaffBoard()) {
        const {scopeId,sourceProject}=actor;
        after(()=>compareStaffBoard(db,{scopeId,sourceProject},query.data,result,firestoreMs));
      }
      const response=privateJson(result);
      const timings=[`auth;dur=${Math.round(authorized-started)}`];
      if (pilot) timings.push(`supabase;dur=${Math.round(pilotMs)}`);
      if (source==='firestore') timings.push(`firestore;dur=${Math.round(firestoreMs)}`);
      response.headers.set('Server-Timing',timings.join(', '));
      response.headers.set('X-Rota-Board-Source',source);
      if (actor.boardPilotMember || actor.boardPilotTrack) {
        const reason=pilot?.source==='firestore' ? pilot.reason:forceOrigin ? 'source_requested':
          !actor.boardPilotMember ? 'pilot_control_unavailable':!pilot ? 'pilot_disabled':undefined;
        if (reason) response.headers.set('X-Rota-Board-Fallback',reason);
        console.info('rota_board_pilot',{source,reason,part:query.data.part,pageSize:query.data.pageSize,
          search:Boolean(query.data.q),durationMs:Math.round(performance.now()-started)});
      }
      return response;
    }
    const actor=await requireStaffActor(request,'routes:list');
    const query=listQuery.safeParse(input);
    if (!query.success) throw new EarningsError(422,'staff_invalid_query');
    const db=staffSourceDb(actor);
    return privateJson(query.data.view ? await readStaffRouteBoardOptions(db,query.data.view,query.data.cursor):await readStaffRouteBoard(db,query.data.cursor));
  } catch(error) {return earningsErrorResponse(error);}
}

export async function POST(request:Request) {
  try {
    const actor=await requireStaffBoardActor(request,'route:create');
    const body=staffRouteDraftSchema.safeParse(await readJsonBody(request,512*1024));
    if (!body.success) throw new EarningsError(422,'staff_invalid_draft');
    return privateJson(await createStaffDraft(staffSourceDb(actor),actor,body.data));
  } catch(error) {return earningsErrorResponse(error);}
}
