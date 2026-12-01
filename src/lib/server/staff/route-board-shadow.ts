import type { Firestore } from 'firebase-admin/firestore';
import { canonicalJson } from '../../../../functions/src/earnings-source-adapter';
import type { StaffBoardQuery } from '../../staff/route-contract';
import { readStaffBoard } from './route-board';
import { boardRpc,type BoardBinding } from './route-board-store';

export type BoardHealth={
  pending:number;failed:number;oldestPendingSeconds:number|null;heartbeatAt:string|null;
  shadowEnabled:boolean;recentEvents:number;p95LagMs:number|null;maxLagMs:number|null;
};

export function boardResultsMatch(firestore:unknown,supabase:unknown) {
  if (!firestore || !supabase || typeof firestore!=='object' || typeof supabase!=='object') return false;
  if ('services' in firestore && 'services' in supabase &&
      (!('total' in firestore) || firestore.total===undefined)) {
    const {total:ignored,...page}=supabase as {total?:number;services:unknown};
    void ignored;
    return canonicalJson(firestore)===canonicalJson(page);
  }
  return canonicalJson(firestore)===canonicalJson(supabase);
}

function readinessSignals(health:BoardHealth) {
  const signals=[];
  const heartbeat=health.heartbeatAt ? Date.parse(health.heartbeatAt):NaN;
  if (!Number.isFinite(heartbeat) || Date.now()-heartbeat>150000) signals.push('heartbeat_missing');
  if (health.oldestPendingSeconds!==null && health.oldestPendingSeconds>15) signals.push('queue_delayed');
  if (health.failed>0) signals.push('queue_failed');
  return signals;
}

function resultCounts(result:unknown) {
  if (!result || typeof result!=='object') return {};
  const row=result as Record<string,unknown>;
  return {
    ...(typeof row.total==='number' && {total:row.total}),
    ...(Array.isArray(row.services) && {services:row.services.length}),
    ...(Array.isArray(row.routes) && {routes:row.routes.length}),
    ...(Array.isArray(row.pendingNotifications) && {notices:row.pendingNotifications.length}),
  };
}

export function shouldCompareStaffBoard() {
  const rate=Number(process.env.ROTA_BOARD_SHADOW_SAMPLE_RATE ?? 0.02);
  return process.env.VERCEL_ENV==='production' && Number.isFinite(rate) && rate>0 && Math.random()<Math.min(rate,0.05);
}

export async function compareStaffBoard(
  db:Firestore,binding:BoardBinding,query:StaffBoardQuery,firestore:unknown,firestoreMs:number,
) {
  const tags={part:query.part,search:query.q.length>0,pageSize:query.pageSize,firestoreMs:Math.round(firestoreMs)};
  const read=()=>boardRpc<unknown>(binding,'read',{
    p_part:query.part,p_page:query.page,p_page_size:query.pageSize,p_q:query.q,p_shadow_only:true,
  });
  try {
    const started=performance.now();
    const supabase=await read();
    if (supabase===null) return;
    const supabaseMs=Math.round(performance.now()-started);
    const counts={firestore:resultCounts(firestore),supabase:resultCounts(supabase)};
    if (boardResultsMatch(firestore,supabase)) {
      console.info('rota_board_shadow',{...tags,supabaseMs,counts,result:'match'});
      return;
    }

    await new Promise(resolve=>setTimeout(resolve,1000));
    const [sourceAgain,mirrorAgain,health]=await Promise.all([
      readStaffBoard(db,query),read(),boardRpc<BoardHealth>(binding,'health',{p_heartbeat:false}),
    ]);
    if (mirrorAgain===null) return;
    const signals=readinessSignals(health);
    const stable=boardResultsMatch(firestore,sourceAgain) && boardResultsMatch(supabase,mirrorAgain);
    const result=boardResultsMatch(sourceAgain,mirrorAgain) ? 'match_after_retry':
      stable ? 'mismatch':'freshness';
    console.info('rota_board_shadow',{...tags,supabaseMs,counts,result,signals,pending:health.pending});
  } catch {
    console.warn('rota_board_shadow',{...tags,result:'unavailable'});
  }
}
