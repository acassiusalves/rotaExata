import { allowedStaffPaths,staffOperationAllowed,staffPathAllowed } from '@/lib/staff/access';
import { staffBoardQuery } from '@/lib/staff/route-contract';
import { requireStaffActor,requireStaffBoardActor } from '@/lib/server/staff/actor';
import type { StaffAuthorizationTimings } from '@/lib/server/staff/authorization-timing';
import { privateJson } from '@/lib/server/earnings/store';
import { earningsErrorResponse } from '@/lib/server/earnings/transport';

export const dynamic='force-dynamic';
const firstRoutesPage=staffBoardQuery.parse({view:'board'});

export async function GET(request:Request) {
  try {
    const started=performance.now();
    const params=new URL(request.url).searchParams;
    const path=params.get('path');
    const wantsInitialBoard=path==='/routes' && params.get('include')==='routes-board';
    const authorization:StaffAuthorizationTimings={};
    const actor=await (wantsInitialBoard ? requireStaffBoardActor(request,'session',authorization):requireStaffActor(request,'session'));
    const authMs=Math.round(performance.now()-started);
    const summary={
      userId:actor.userId,scopeId:actor.scopeId,name:actor.name,role:actor.role,
      revision:actor.revision,policyRevision:actor.policyRevision,
      paths:allowedStaffPaths(actor),rotaPolicyRevision:actor.rotaPolicyRevision ?? null,
      ...(path ? {pathAllowed:staffPathAllowed(actor,path)}:{}),
    };
    const pilotActive=actor.boardPilotActive && actor.boardPilotMember;
    const pilotControlUnavailable=actor.boardPilotTrack && actor.boardPilotMember===undefined;
    if (wantsInitialBoard && summary.pathAllowed && (pilotActive || pilotControlUnavailable) &&
        staffOperationAllowed(actor,'routes:list')) {
      const boardSession={...summary,...(pilotActive ? {routesBoardRefresh:true}:{})};
      console.info('rota_board_auth_timing',JSON.stringify({authMs,directoryInProjection:authorization.directory===undefined,
        pilotControlUnavailable,...authorization}));
      try {
        const {staffBoardResponse}=await import('@/lib/server/staff/route-board-response');
        const response=await staffBoardResponse(request,actor,firstRoutesPage,started,page=>({...boardSession,initialRoutesBoard:page ?? 'firestore'}));
        for (const [stage,ms] of Object.entries(authorization)) {
          response.headers.append('Server-Timing',`auth-${stage};dur=${ms}`);
        }
        return response;
      } catch (error) {
        request.signal.throwIfAborted();
        console.warn('rota_board_initial_unavailable');
        return privateJson({...boardSession,initialRoutesBoard:'firestore'});
      }
    }
    return privateJson(summary);
  } catch (error) {
    return earningsErrorResponse(error);
  }
}
