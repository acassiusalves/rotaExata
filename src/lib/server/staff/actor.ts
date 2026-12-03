import { z } from 'zod';
import { earningsScopeId, verifyNativeSession, type ActorAuthority } from '../earnings/actor.ts';
import { firestoreRevision } from '../../../../functions/src/earnings-source-adapter.ts';
import { EarningsError, earningsRpc, earningsSupabaseUrl, verifySupabaseUser } from '../earnings/transport.ts';
import { refreshStaffSource,staffDirectoryError } from './source-auth.ts';
import { measureStaffAuthorization,type StaffAuthorizationTimings } from './authorization-timing.ts';
import { defaultStaffPolicy, staffOperationAllowed, staffPolicySchema, staffRoles, type StaffOperation, type StaffPolicy } from '../../staff/access.ts';

const uuid=z.string().uuid();
const identitySchema=z.object({
  userId:uuid,
  sessionId:uuid,
  scopeId:uuid,
  name:z.string(),
  role:z.enum(staffRoles),
  application:z.literal('lunna'),
  revision:z.number().int().nonnegative().safe(),
  policyRevision:z.number().int().nonnegative().safe(),
  policy:staffPolicySchema,
  sourceProject:z.string().regex(/^[a-z0-9-]{3,63}$/),
  sourceDocumentId:z.string().min(1).max(128).optional(),
  sourceProvisionId:uuid.optional(),
  sourceUid:z.string().min(1).max(128).refine(value=>!value.includes('/')).optional(),
  boardPilotMember:z.boolean().optional(),
  boardPilotActive:z.boolean().optional(),
  boardPilotTrack:z.boolean().optional(),
});

export type StaffActor = z.infer<typeof identitySchema> & { rotaPolicy: StaffPolicy; rotaPolicyRevision?:string|null };
export type StaffAuthority = Pick<ActorAuthority,'issuer'|'scopeId'|'now'|'verify'> & {
  sourceProject:string;
  resolve:(identity:{ userId:string; sessionId:string; scopeId:string })=>Promise<unknown>;
  readPolicy:()=>Promise<unknown>;
  refreshSource?:(input:{userId:string;sessionId:string;scopeId:string})=>Promise<unknown>;
};

function defaultAuthority():StaffAuthority {
  const sourceProject=process.env.ROTA_EARNINGS_SOURCE_PROJECT;
  if (!sourceProject) throw new EarningsError(503,'staff_unavailable');
  return {
    issuer:earningsSupabaseUrl()+'/auth/v1',
    scopeId:earningsScopeId(),
    sourceProject,
    verify:verifySupabaseUser,
    refreshSource:refreshStaffSource,
    resolve:({userId,sessionId,scopeId})=>earningsRpc('rota_staff_resolve_actor',{
      p_user_id:userId,p_session_id:sessionId,p_scope_id:scopeId,
    }),
    readPolicy:async()=>{
      const {adminDb,adminApp}=await import('../../firebase/admin.ts');
      if (!adminDb || adminApp?.options.projectId!==sourceProject) throw new EarningsError(503,'staff_unavailable');
      const snap=await adminDb.doc('settings/permissions').get();
      const data=snap.data();
      return {policy:data ? {pagePermissions:data.permissions,inactivePages:data.inactivePages ?? []}:defaultStaffPolicy,
        revision:snap.updateTime ? firestoreRevision(snap.updateTime):null};
    },
  };
}

export async function requireStaffActor(request:Request,operation:StaffOperation,authority?:StaffAuthority):Promise<StaffActor> {
  const auth=authority ?? defaultAuthority();
  const identity=await verifyNativeSession(request,auth);
  return resolveStaffActor(identity,operation,auth);
}

export async function requireStaffBoardActor(request:Request,operation:StaffOperation,openingTimings?:StaffAuthorizationTimings) {
  const original=defaultAuthority();
  const auth:StaffAuthority={
    ...original,
    ...(openingTimings && {refreshSource:identity=>refreshStaffSource(identity,undefined,{timings:openingTimings,signal:request.signal})}),
    resolve:async(identity)=>{
      const params={p_user_id:identity.userId,p_session_id:identity.sessionId,p_scope_id:identity.scopeId};
      try {
        const signal=AbortSignal.any([request.signal,AbortSignal.timeout(1000)]);
        const actor=withBoardPilot(await earningsRpc('rota_board_resolve_actor',params,signal));
        if (actor) return actor;
      } catch {
        request.signal.throwIfAborted();
      }
      const actor=await original.resolve(identity);
      // Keep tracking commands if the pilot configuration could not be read.
      return actor && typeof actor==='object' ? {...actor,boardPilotTrack:true}:actor;
    },
  };
  const identity=await measureStaffAuthorization(openingTimings,'session',()=>verifyNativeSession(request,auth));
  return resolveStaffActor(identity,operation,auth,openingTimings);
}

function withBoardPilot(value:unknown) {
  if (!value || typeof value!=='object') return undefined;
  const actor=value as Record<string,unknown>;
  if (actor.errorCode) return actor;
  if (typeof actor.boardPilotMember==='boolean' && typeof actor.boardPilotActive==='boolean') {
    return {...actor,boardPilotTrack:actor.boardPilotMember};
  }
}

export async function resolveStaffActor(
  identity:Awaited<ReturnType<typeof verifyNativeSession>>,operation:StaffOperation,auth:StaffAuthority=defaultAuthority(),
  openingTimings?:StaffAuthorizationTimings,
):Promise<StaffActor> {
  const scope={userId:identity.userId,sessionId:identity.sessionId,scopeId:auth.scopeId};
  const projectedActor=await auth.refreshSource?.(scope);
  const boardActor=openingTimings ? withBoardPilot(projectedActor):undefined;
  const result=boardActor ?? await measureStaffAuthorization(openingTimings,'directory',()=>auth.resolve(scope));
  const code=(result as {errorCode?:unknown}|null)?.errorCode;
  if (code) throw staffDirectoryError(code);

  const parsed=identitySchema.safeParse(result);
  if (!parsed.success) {
    if ((result as {role?:unknown}|null)?.role==='driver') throw new EarningsError(403,'staff_access_denied');
    throw new EarningsError(503,'staff_unavailable');
  }
  const actor=parsed.data;
  if (actor.userId!==identity.userId || actor.sessionId!==identity.sessionId ||
      actor.scopeId!==auth.scopeId || actor.sourceProject!==auth.sourceProject) {
    throw new EarningsError(403,'staff_access_denied');
  }

  const policy=await readCurrentRotaPolicy(auth,openingTimings);
  if (!policy) throw new EarningsError(503,'staff_unavailable');
  const authorized={...actor,...policy};
  if (!staffOperationAllowed(authorized,operation)) throw new EarningsError(403,'staff_access_denied');
  return authorized;
}

function readCurrentRotaPolicy(auth:StaffAuthority,timings?:StaffAuthorizationTimings) {
  return measureStaffAuthorization(timings,'permissions',async()=>{
    try {
      const read=await auth.readPolicy();
      const envelope=z.object({policy:staffPolicySchema,revision:z.string().nullable()}).safeParse(read);
      return envelope.success ? {rotaPolicy:envelope.data.policy,rotaPolicyRevision:envelope.data.revision}:
        {rotaPolicy:staffPolicySchema.parse(read),rotaPolicyRevision:null};
    } catch {
      return undefined;
    }
  });
}
