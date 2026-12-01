import { after } from 'next/server';
import { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { earningsScopeId } from '@/lib/server/earnings/actor';
import { privateJson } from '@/lib/server/earnings/store';
import { EarningsError,earningsErrorResponse,readJsonBody } from '@/lib/server/earnings/transport';
import { boardDocumentId,boardKinds,boardRpc,drainBoardQueue,type BoardBinding } from '@/lib/server/staff/route-board-store';
import type { BoardHealth } from '@/lib/server/staff/route-board-shadow';
import { staffSourceDb } from '@/lib/server/staff/source';

export const runtime='nodejs';
export const maxDuration=60;

const verifier=new OAuth2Client();
const projectSchema=z.string().regex(/^[a-z0-9-]{3,63}$/);
const captureSchema=z.object({
  sourceProject:projectSchema,
  eventId:z.string().min(1).max(2048).refine(id=>Buffer.byteLength(id)<=2048 && !id.includes('\u0000')),
  kind:z.enum(boardKinds),
  documentId:boardDocumentId,
  occurredAt:z.string().datetime({offset:true}),
}).strict();

function boardAudience() {
  const raw=process.env.ROTA_EARNINGS_EVENTS_URL;
  const url=raw && URL.canParse(raw) ? new URL(raw):null;
  if (!url || url.protocol!=='https:' || url.username || url.password || url.search || url.hash ||
      url.pathname!=='/api/internal/earnings/events') throw new EarningsError(503,'rota_board_capture_unavailable');
  url.pathname='/api/internal/rota-board/events';
  return url.href;
}

async function verifyBoardBridge(request:Request):Promise<BoardBinding> {
  const email=process.env.ROTA_EARNINGS_BRIDGE_EMAIL;
  const subject=process.env.ROTA_EARNINGS_BRIDGE_SUBJECT;
  const source=projectSchema.safeParse(process.env.ROTA_EARNINGS_SOURCE_PROJECT);
  if (!email || !subject || !source.success) throw new EarningsError(503,'rota_board_capture_unavailable');
  const token=request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token || token.length>16384) throw new EarningsError(401,'rota_board_unauthorized');
  const audience=boardAudience();
  try {
    const payload=(await verifier.verifyIdToken({idToken:token,audience})).getPayload();
    if (payload?.sub===subject && payload.email===email && payload.email_verified &&
        ['accounts.google.com','https://accounts.google.com'].includes(payload.iss)) {
      return {scopeId:earningsScopeId(),sourceProject:source.data};
    }
  } catch { /* Unverifiable identity. */ }
  throw new EarningsError(401,'rota_board_unauthorized');
}

export async function GET(request:Request) {
  try {
    const binding=await verifyBoardBridge(request);
    staffSourceDb(binding);
    return privateJson(await boardRpc<BoardHealth>(binding,'health',{p_heartbeat:false}));
  } catch (error) { return earningsErrorResponse(error); }
}

export async function POST(request:Request) {
  try {
    const binding=await verifyBoardBridge(request);
    const parsed=captureSchema.safeParse(await readJsonBody(request,8192));
    if (!parsed.success) throw new EarningsError(422,'rota_board_invalid_event');
    const {sourceProject,...event}=parsed.data;
    if (sourceProject!==binding.sourceProject) throw new EarningsError(403,'rota_board_wrong_source');
    const db=staffSourceDb(binding);
    const queued=await boardRpc<{accepted:number}>(binding,'enqueue',{p_events:[event]});
    if (queued.accepted!==1) throw new EarningsError(503,'rota_board_enqueue_unavailable');
    after(async()=>{
      try {
        const result=await drainBoardQueue(db,binding);
        if (result.failed>0) console.warn('rota_board_projection_failed',{failed:result.failed});
        if (result.superseded>0) {
          const newer=await drainBoardQueue(db,binding);
          if (newer.failed>0) console.warn('rota_board_projection_failed',{failed:newer.failed});
        }
      } catch { console.warn('rota_board_drain_unavailable'); }
    });
    return privateJson({accepted:queued.accepted},202);
  } catch (error) { return earningsErrorResponse(error); }
}

export async function PUT(request:Request) {
  try {
    const binding=await verifyBoardBridge(request);
    const db=staffSourceDb(binding);
    const deadline=Date.now()+35000;
    let applied=0;
    let claimed=0;
    for (let batch=0;batch<6 && Date.now()<deadline;batch++) {
      const result=await drainBoardQueue(db,binding,40);
      applied+=result.applied;
      claimed+=result.claimed;
      if (result.claimed<40) break;
    }
    if (!claimed) await db.getAll(db.doc('settings/app'),{fieldMask:[]});
    const health=await boardRpc<BoardHealth>(binding,'health',{p_heartbeat:true});
    console.info('rota_board_heartbeat',{applied,...health});
    return privateJson({applied,...health});
  } catch (error) { return earningsErrorResponse(error); }
}
