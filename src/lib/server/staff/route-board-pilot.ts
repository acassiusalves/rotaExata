import { FieldPath,type Firestore,type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';
import { routeRevisionSchema,type StaffBoardQuery } from '../../staff/route-contract';
import type { StaffActor } from './actor';
import { activeRouteStatuses,activeServiceStatuses,type StaffBoardIndependent,type StaffBoardPage,type readStaffBoard } from './route-board';
import { boardDocumentId,boardKinds,boardRpc } from './route-board-store';
import { boardWriteCollection,boardWriteTargetLimit } from './route-board-write';
import { staffRouteRevision } from './route-commands';

const maxWriteReceipts=12;
const maxAffected=boardWriteTargetLimit;
const readerDeadlineMs=1000;
const targetSchema=z.object({kind:z.enum(boardKinds),documentId:boardDocumentId});
const writeSchema=z.object({targets:targetSchema.array().min(1).max(maxAffected)});
const safeCount=z.number().int().nonnegative().safe();
const dateString=z.string().refine(value=>Number.isFinite(Date.parse(value)));
const vehicle=z.object({type:z.string(),plate:z.string(),model:z.string().optional(),color:z.string().optional()}).strict();
const routeCard=z.object({
  id:boardDocumentId,revision:routeRevisionSchema,status:z.string().refine(status=>activeRouteStatuses.includes(status)),
  plannedDate:dateString,name:z.string(),code:z.string().optional(),source:z.string().optional(),
  serviceId:z.string().optional(),driverId:z.string().optional(),driverInfo:z.object({name:z.string(),vehicle}).strict().optional(),
  distanceMeters:z.number().finite(),duration:z.string(),color:z.string().optional(),stopCount:safeCount,
}).strict();
const serviceStats=z.object({
  totalRoutes:safeCount,completedRoutes:safeCount,totalDeliveries:safeCount,completedDeliveries:safeCount,failedDeliveries:safeCount,
}).strict();
const serviceCard=z.object({
  id:boardDocumentId,revision:routeRevisionSchema,status:z.string().refine(status=>activeServiceStatuses.includes(status)),
  code:z.string(),name:z.string(),source:z.string(),plannedDate:dateString.nullish(),createdAt:dateString.nullish(),
  origin:z.object({}).strict(),routeIds:z.array(z.string()),lunnaOrderIds:z.array(z.string()),stats:serviceStats.optional(),
}).strict();
const servicesPage=z.object({
  services:z.array(z.object({service:serviceCard,routes:routeCard.array()}).strict().refine(
    entry=>entry.routes.every(route=>route.serviceId===entry.service.id))),
  total:safeCount,hasNext:z.boolean(),
}).strict();
const totalResult=z.object({total:safeCount}).strict();
const independentResult=z.object({routes:routeCard.array(),pendingNotifications:boardDocumentId.array()}).strict()
  .refine(value=>{
    const routes=new Set(value.routes.map(route=>route.id));
    return value.routes.every(route=>!route.serviceId) && value.pendingNotifications.every(id=>routes.has(id));
  });
const mirrorResponse=z.discriminatedUnion('source',[
  z.object({source:z.literal('supabase'),data:z.unknown()}),
  z.object({source:z.literal('firestore'),reason:z.enum([
    'pilot_disabled','operator_not_enrolled','heartbeat_missing','queue_delayed','queue_failed','write_pending',
  ])}),
]);

type BoardData=Awaited<ReturnType<typeof readStaffBoard>>;
type BoardPartQuery=StaffBoardQuery & {part:'services'|'total'|'independent'};
type BoardActor=Pick<StaffActor,'userId'|'scopeId'|'sourceProject'>;
type WriteReceipt=QueryDocumentSnapshot;
type BoardReason=Extract<z.infer<typeof mirrorResponse>,{source:'firestore'}>['reason'];
type PilotFallback={source:'firestore';reason:BoardReason|'reader_timeout'|'reader_unavailable'|'invalid_mirror'|
  'guard_unavailable'|'guard_backlog';verified?:WriteReceipt[]};
type MirrorResult={source:'supabase';data:BoardData}|PilotFallback;
type PilotResult={source:'supabase';data:BoardData;verified:WriteReceipt[]}|PilotFallback;

async function readFences(db:Firestore,userId:string,signal:AbortSignal) {
  const writes=await boardWriteCollection(db,userId).orderBy(FieldPath.documentId()).limit(maxWriteReceipts+1).get();
  signal.throwIfAborted();
  const receipts:WriteReceipt[]=[];
  const affected=new Map<string,z.infer<typeof targetSchema>&{committedRevision:string}>();
  for (const write of writes.docs.slice(0,maxWriteReceipts)) {
    const committedRevision=staffRouteRevision(write.updateTime);
    if (!committedRevision) throw new Error('Missing board write commit revision');
    const {targets}=writeSchema.parse(write.data());
    const keys=new Set(targets.map(t=>t.kind+'/'+t.documentId));
    if (affected.size+[...keys].filter(key=>!affected.has(key)).length>maxAffected) break;
    for (const target of targets) {
      const path=target.kind+'/'+target.documentId;
      const previous=affected.get(path);
      if (!previous || previous.committedRevision<committedRevision) affected.set(path,{...target,committedRevision});
    }
    receipts.push(write);
  }
  const snapshots=affected.size ? await db.getAll(...[...affected.keys()].map(path=>db.doc(path)),{fieldMask:[]}):[];
  signal.throwIfAborted();
  if (snapshots.length!==affected.size) throw new Error('Incomplete board write source check');
  const fences=snapshots.map(doc=>{
    const target=affected.get(doc.ref.path);
    const revision=staffRouteRevision(doc.updateTime) ?? null;
    if (!target || (doc.exists && revision===null)) throw new Error('Missing board document revision');
    return {...target,revision};
  });
  return {receipts,fences,hasMore:receipts.length<writes.size};
}

function readBoardPayload(value:unknown,query:BoardPartQuery):BoardData|null {
  if (query.part!=='services') {
    const parsed=(query.part==='total' ? totalResult:independentResult).safeParse(value);
    return parsed.success ? parsed.data as BoardData:null;
  }
  const parsed=servicesPage.safeParse(value);
  if (!parsed.success) return null;
  const {services,total,hasNext}=parsed.data;
  const offset=(query.page-1)*query.pageSize;
  if (services.length!==Math.min(query.pageSize,Math.max(0,total-offset)) ||
      hasNext!==(offset+query.pageSize<total)) return null;
  return parsed.data as BoardData;
}

async function readMirrorPart(
  actor:BoardActor,query:BoardPartQuery,fences:Awaited<ReturnType<typeof readFences>>['fences'],signal:AbortSignal,
):Promise<MirrorResult> {
  const raw=await boardRpc(actor,'pilot_read',{
    p_user_id:actor.userId,p_part:query.part,p_page:query.page,p_page_size:query.pageSize,p_q:query.q,p_fences:fences,
  },signal);
  const result=mirrorResponse.safeParse(raw);
  if (!result.success) return {source:'firestore',reason:'invalid_mirror'};
  if (result.data.source==='firestore') return result.data;
  const payload=readBoardPayload(result.data.data,query);
  if (!payload) return {source:'firestore',reason:'invalid_mirror'};
  return {source:'supabase',data:payload};
}

async function readMirror(db:Firestore,actor:BoardActor,query:StaffBoardQuery,signal:AbortSignal):Promise<PilotResult> {
  let source:Awaited<ReturnType<typeof readFences>>;
  try { source=await readFences(db,actor.userId,signal); }
  catch (error) {
    if (signal.aborted) throw error;
    return {source:'firestore',reason:'guard_unavailable'};
  }
  let result:MirrorResult;
  if (query.part==='refresh') {
    const [page,independent]=await Promise.all([
      readMirrorPart(actor,{...query,part:'services'},source.fences,signal),
      readMirrorPart(actor,{...query,part:'independent'},source.fences,signal),
    ]);
    if (page.source==='firestore') return page;
    if (independent.source==='firestore') return independent;
    result={source:'supabase',data:{page:page.data as StaffBoardPage,independent:independent.data as StaffBoardIndependent}};
  } else {
    result=await readMirrorPart(actor,{...query,part:query.part},source.fences,signal);
  }
  if (result.source==='firestore') return result;
  if (source.hasMore) return {source:'firestore',reason:'guard_backlog',verified:source.receipts};
  return {...result,verified:source.receipts};
}

export async function readStaffBoardPilot(
  db:Firestore,actor:BoardActor,query:StaffBoardQuery,requestSignal:AbortSignal,
):Promise<PilotResult> {
  const timeout=AbortSignal.timeout(readerDeadlineMs);
  const signal=AbortSignal.any([requestSignal,timeout]);
  let rejectOnAbort:()=>void=()=>{};
  try {
    signal.throwIfAborted();
    const aborted=new Promise<never>((_,reject)=>{
      rejectOnAbort=()=>reject(signal.reason);
      signal.addEventListener('abort',rejectOnAbort,{once:true});
    });
    const result=await Promise.race([readMirror(db,actor,query,signal),aborted]);
    signal.throwIfAborted();
    return result;
  } catch {
    requestSignal.throwIfAborted();
    return {source:'firestore',reason:timeout.aborted ? 'reader_timeout':'reader_unavailable'};
  } finally {
    signal.removeEventListener('abort',rejectOnAbort);
  }
}

export async function pruneVerifiedBoardWrites(db:Firestore,receipts:WriteReceipt[]) {
  if (!receipts.length) return;
  const batch=db.batch();
  for (const doc of receipts) batch.delete(doc.ref,{lastUpdateTime:doc.updateTime});
  // A concurrent successful read may have already removed a receipt.
  try { await batch.commit(); } catch { /* A later read can acknowledge it again. */ }
}
