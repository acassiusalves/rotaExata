import { allowedStaffPaths,staffOperationAllowed,staffPathAllowed } from '@/lib/staff/access';
import { staffBoardQuery } from '@/lib/staff/route-contract';
import { requireStaffActor,requireStaffBoardActor } from '@/lib/server/staff/actor';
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
    const actor=await (wantsInitialBoard ? requireStaffBoardActor(request,'session'):requireStaffActor(request,'session'));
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
      try {
        const {staffBoardResponse}=await import('@/lib/server/staff/route-board-response');
        return await staffBoardResponse(request,actor,firstRoutesPage,started,page=>({...boardSession,initialRoutesBoard:page ?? 'firestore'}));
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
