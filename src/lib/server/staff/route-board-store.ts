import { Timestamp,type DocumentSnapshot,type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { earningsRpc } from '../earnings/transport';
import {
  activeRouteStatuses,activeServiceStatuses,boardRouteCard,boardRouteSearchValues,boardServiceCard,
  boardServiceSearchValues,routeCardFields,serviceCardFields,
} from './route-board';
import { staffRouteRevision } from './route-commands';

export const boardKinds=['routes','services','routeChangeNotifications'] as const;
export type BoardKind=typeof boardKinds[number];
export type BoardBinding={scopeId:string;sourceProject:string};

export const boardDocumentId=z.string().min(1).max(1500).refine(id=>
  Buffer.byteLength(id)<=1500 && !/[\/\u0000]/u.test(id) && id!=='.' && id!=='..');

const leaseSchema=z.object({kind:z.enum(boardKinds),documentId:boardDocumentId,leaseToken:z.string().uuid()});
type Lease=z.infer<typeof leaseSchema>;

export function boardRpc<T>(binding:BoardBinding,operation:string,params:Record<string,unknown>={},signal?:AbortSignal) {
  return earningsRpc<T>('rota_board_'+operation,{
    ...params,p_scope_id:binding.scopeId,p_source_project:binding.sourceProject,
  },signal);
}

function timestampOrder(value:Timestamp) {
  const nanosPerSecond=BigInt(1000000000);
  const total=BigInt(value.seconds)*nanosPerSecond+BigInt(value.nanoseconds);
  const negative=total<BigInt(0);
  const magnitude=negative ? -total:total;
  const whole=magnitude/nanosPerSecond;
  const fraction=(magnitude%nanosPerSecond).toString().padStart(9,'0');
  return (negative ? '-':'')+whole+'.'+fraction;
}

function firestoreOrder(value:unknown) {
  const empty={sortType:null,sortNumber:null,sortText:null};
  if (value===undefined) return empty;
  if (value===null) return {...empty,sortType:0};
  if (typeof value==='boolean') return {...empty,sortType:1,sortNumber:value ? '1':'0'};
  if (typeof value==='number') return {...empty,sortType:2,sortNumber:String(value)};
  if (value instanceof Timestamp) return {...empty,sortType:3,sortNumber:timestampOrder(value)};
  if (typeof value==='string') return {...empty,sortType:4,sortText:value};
  throw new Error('Unsupported order field in a Firestore board document');
}

const projectFields:Record<BoardKind,string[]>={
  routes:routeCardFields,services:serviceCardFields,routeChangeNotifications:['acknowledged'],
};

export function projectBoardDocument(kind:BoardKind,snapshot:DocumentSnapshot) {
  const revision=staffRouteRevision(snapshot.updateTime) ?? null;
  const observedRevision=staffRouteRevision(snapshot.readTime);
  const empty={
    revision,observedRevision,deleted:!snapshot.exists,status:null,serviceId:null,independent:false,
    ...firestoreOrder(undefined),card:null,searchValues:[],acknowledged:false,
  };
  const data=snapshot.data();
  if (!data) return empty;
  if (!revision) throw new Error('Firestore board document is missing a source revision');
  if (kind==='routeChangeNotifications') return {...empty,acknowledged:Boolean(data.acknowledged)};

  const status=typeof data.status==='string' ? data.status:null;
  if (kind==='services') {
    if (!status || !activeServiceStatuses.includes(status)) return {...empty,status};
    const order=firestoreOrder(data.createdAt);
    if (order.sortType===null) return {...empty,status};
    return {
      ...empty,...order,status,card:boardServiceCard(snapshot,data),
      searchValues:[...new Set(boardServiceSearchValues(data))],
    };
  }

  if (!status || !activeRouteStatuses.includes(status)) return {...empty,status};
  const order=firestoreOrder(data.plannedDate);
  if (order.sortType===null) return {...empty,status};
  const card=boardRouteCard(snapshot,data);
  const independent=!data.serviceId;
  return {
    ...empty,...order,status,independent,serviceId:typeof data.serviceId==='string' && data.serviceId ? data.serviceId:null,
    card:card.plannedDate ? card:null,
    searchValues:independent && card.plannedDate ? [...new Set(boardRouteSearchValues(data))]:[],
  };
}

async function projectLeases(db:Firestore,kind:BoardKind,leases:Lease[]) {
  if (!leases.length) return [];
  const refs=leases.map(lease=>db.collection(kind).doc(lease.documentId));
  let snapshots:DocumentSnapshot[];
  try {
    snapshots=await db.getAll(...refs,{fieldMask:projectFields[kind]});
  } catch {
    return leases.map(lease=>({...lease,error:true}));
  }
  const byId=new Map(snapshots.map(snapshot=>[snapshot.id,snapshot]));
  return leases.map(lease=>{
    const snapshot=byId.get(lease.documentId);
    if (!snapshot) return {...lease,error:true};
    try {
      const doc=projectBoardDocument(kind,snapshot);
      // PostgreSQL text and JSONB reject embedded U+0000. Keep an unrepresentable
      // document in retry without blocking the other documents in this batch.
      JSON.stringify(doc,(_key,value:unknown)=>{
        if (typeof value==='string' && value.includes('\u0000')) throw new Error('Unsupported character in board document');
        return value;
      });
      return {...lease,doc};
    } catch {
      return {...lease,error:true};
    }
  });
}

const finishSchema=z.object({applied:z.number(),superseded:z.number(),failed:z.number()});
export async function drainBoardQueue(db:Firestore,binding:BoardBinding,limit=24) {
  const leases=leaseSchema.array().parse(await boardRpc(binding,'claim',{p_limit:limit}));
  if (!leases.length) return {claimed:0,applied:0,superseded:0,failed:0};
  const projections=await Promise.all(boardKinds.map(kind=>
    projectLeases(db,kind,leases.filter(lease=>lease.kind===kind))));
  const committed=finishSchema.parse(await boardRpc(binding,'finish',{p_results:projections.flat()}));
  return {claimed:leases.length,...committed};
}
