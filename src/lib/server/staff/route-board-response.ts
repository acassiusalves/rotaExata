import { createHash } from 'node:crypto';
import { after } from 'next/server';
import { privateJson } from '../earnings/store';
import { staffBoardFreshnessHeader,type StaffBoardQuery } from '../../staff/route-contract';
import { isStaffBoardChrome,parseStaffBoardOpening,staffBoardOpeningHeader } from '../../staff/route-board-timing';
import type { StaffActor } from './actor';
import { readStaffBoard } from './route-board';
import { pruneVerifiedBoardWrites,readStaffBoardPilot } from './route-board-pilot';
import { compareStaffBoard,shouldCompareStaffBoard } from './route-board-shadow';
import { staffSourceDb } from './source';

type BoardData=Awaited<ReturnType<typeof readStaffBoard>>;

export async function staffBoardResponse(
  request:Request,actor:StaffActor,query:StaffBoardQuery,started:number,
  wrapInitialPage?:(data:BoardData|undefined)=>unknown,
) {
  request.signal.throwIfAborted();
  const opening=request.headers.get(staffBoardOpeningHeader);
  let openingMeasured=false;
  if (opening && (query.part==='independent' || query.part==='refresh') && !query.q && actor.boardPilotMember && actor.boardPilotActive &&
      isStaffBoardChrome(request.headers.get('user-agent') ?? '',request.headers.get('sec-ch-ua'))) {
    const sample=parseStaffBoardOpening(opening);
    if (sample) {
      const operator=createHash('sha256').update(actor.scopeId+'/'+actor.userId).digest('hex').slice(0,16);
      console.info('rota_board_chrome_open',JSON.stringify({operator,...sample}));
      openingMeasured=true;
    }
  }
  const authorized=performance.now();
  const db=staffSourceDb(actor);
  const forceOrigin=request.headers.get(staffBoardFreshnessHeader)==='firestore';
  const pilot=actor.boardPilotActive && actor.boardPilotMember && !forceOrigin ?
    await readStaffBoardPilot(db,actor,query,request.signal):undefined;
  const pilotMs=performance.now()-authorized;
  const originStarted=performance.now();
  const source=pilot?.source ?? 'firestore';
  const deferOrigin=Boolean(wrapInitialPage) && source==='firestore';
  const result=pilot?.source==='supabase' ? pilot.data:deferOrigin ? undefined:await readStaffBoard(db,query);
  request.signal.throwIfAborted();
  const firestoreMs=performance.now()-originStarted;
  if (pilot?.verified?.length) {
    const {verified}=pilot;
    after(()=>pruneVerifiedBoardWrites(db,verified));
  }
  if (source==='firestore' && result && shouldCompareStaffBoard()) {
    const {scopeId,sourceProject}=actor;
    if ('page' in result) {
      after(async()=>{
        await Promise.all([
          compareStaffBoard(db,{scopeId,sourceProject},{...query,part:'services'},result.page,firestoreMs),
          compareStaffBoard(db,{scopeId,sourceProject},{...query,part:'independent'},result.independent,firestoreMs),
        ]);
      });
    } else {
      after(()=>compareStaffBoard(db,{scopeId,sourceProject},query,result,firestoreMs));
    }
  }
  const response=privateJson(wrapInitialPage ? wrapInitialPage(result):openingMeasured ? {...result,openingMeasured}:result);
  const timings=[`auth;dur=${Math.round(authorized-started)}`];
  if (pilot) timings.push(`supabase;dur=${Math.round(pilotMs)}`);
  if (source==='firestore' && !deferOrigin) timings.push(`firestore;dur=${Math.round(firestoreMs)}`);
  response.headers.set('Server-Timing',timings.join(', '));
  if (!deferOrigin) response.headers.set('X-Rota-Board-Source',source);
  if (forceOrigin || actor.boardPilotMember || actor.boardPilotTrack) {
    const reason=pilot?.source==='firestore' ? pilot.reason:forceOrigin ? 'source_requested':
      !actor.boardPilotMember ? 'pilot_control_unavailable':!pilot ? 'pilot_disabled':undefined;
    if (reason) response.headers.set('X-Rota-Board-Fallback',reason);
    console.info('rota_board_pilot',{source:deferOrigin ? 'deferred_to_firestore':source,reason,part:query.part,pageSize:query.pageSize,
      search:Boolean(query.q),...(wrapInitialPage ? {initial:true}:{}),durationMs:Math.round(performance.now()-started)});
  }
  return response;
}
