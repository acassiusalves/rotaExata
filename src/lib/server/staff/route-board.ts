import { FieldPath,type DocumentData,type DocumentReference,type DocumentSnapshot,type Firestore,type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { projectDispatchChoice,projectStaffRoute,projectStaffService } from './route-projection';
import type { StaffBoardQuery } from '../../staff/route-contract';
import { staffRouteRevision } from './route-commands';
import { staffQueryPage } from './query-page';
import { EarningsError } from '../earnings/transport';
import { activeRouteStatuses,activeServiceStatuses } from './route-board-status.ts';

export { activeRouteStatuses,activeServiceStatuses } from './route-board-status.ts';
export const serviceCardFields=['status','code','name','source','createdAt','plannedDate','stats','allStops'];
export const routeCardFields=['status','code','name','source','plannedDate','serviceId','driverId','driverInfo',
  'distanceMeters','duration','color','stops'];
const serviceStopSearchFields=['customerName','address','phone','orderNumber'];
const routeStopSearchFields=[...serviceStopSearchFields,'notes','complemento'];
const firstServiceCandidateLimit=25;

function activeRoutes(db:Firestore) {
  return db.collection('routes').where('status','in',activeRouteStatuses);
}

function readRouteLinks(db:Firestore) {
  return activeRoutes(db).orderBy('plannedDate').orderBy(FieldPath.documentId()).select('serviceId').get();
}

function activeServices(db:Firestore) {
  return db.collection('services').where('status','in',activeServiceStatuses)
    .orderBy('createdAt','desc').orderBy(FieldPath.documentId(),'desc');
}

function linkedServiceIds(routes:QueryDocumentSnapshot[]) {
  return new Set(routes.map(route=>route.get('serviceId')).filter((id):id is string=>typeof id==='string' && id.length>0));
}

function serviceIsVisible(service:DocumentSnapshot,linked:Set<string>) {
  return service.get('status')==='organizing' || linked.has(service.id);
}

function* searchValues(values:unknown[]) {
  for (const value of values) {
    if (typeof value==='string' || typeof value==='number') yield String(value).toLowerCase();
  }
}

export function* boardServiceSearchValues(data:DocumentData) {
  yield* searchValues([data.code]);
  if (!Array.isArray(data.allStops)) return;
  for (const stop of data.allStops) {
    if (stop && !stop.unlinkedAt) yield* searchValues(serviceStopSearchFields.map(field=>stop[field]));
  }
}

export function* boardRouteSearchValues(data:DocumentData) {
  const name=typeof data.name==='string' ? data.name:'Rota';
  yield* searchValues([name,data.driverInfo?.name,data.driverInfo?.vehicle?.plate]);
  if (!Array.isArray(data.stops)) return;
  for (const stop of data.stops) {
    if (stop) yield* searchValues(routeStopSearchFields.map(field=>stop[field]));
  }
}

function searchMatches(values:Iterable<string>,q:string) {
  for (const value of values) {
    if (value.includes(q)) return true;
  }
  return false;
}

export function boardRouteCard(doc:DocumentSnapshot,data:DocumentData) {
  const {stops,...details}=data;
  const {id,revision,name,code,status,source,plannedDate,serviceId,driverId,driverInfo,distanceMeters,duration,color}=
    projectStaffRoute(doc.id,details,staffRouteRevision(doc.updateTime));
  return {id,revision,name,code,status,source,plannedDate,serviceId,driverId,driverInfo,distanceMeters,duration,color,
    stopCount:Array.isArray(stops) ? stops.length : 0};
}

export function boardServiceCard(doc:DocumentSnapshot,data:DocumentData) {
  return projectStaffService(doc.id,data,false,staffRouteRevision(doc.updateTime),false);
}

export type StaffBoardRoute=ReturnType<typeof boardRouteCard>;
export type StaffBoardPage={
  services:{service:ReturnType<typeof projectStaffService>;routes:StaffBoardRoute[]}[];
  hasNext:boolean;
  total?:number;
};
export type StaffBoardIndependent=Awaited<ReturnType<typeof readStaffBoardIndependent>>;
export type StaffBoardRefresh={page:StaffBoardPage;independent:StaffBoardIndependent};

async function readRouteCards(db:Firestore,refs:DocumentReference[],q='') {
  const snapshots=refs.length ? await db.getAll(...refs,{fieldMask:routeCardFields}):[];
  return snapshots.flatMap(doc=>{
    const data=doc.data();
    if (!data || !activeRouteStatuses.includes(data.status) || (q && !searchMatches(boardRouteSearchValues(data),q))) return [];
    const card=boardRouteCard(doc,data);
    return card.plannedDate ? [card]:[];
  });
}

async function readServiceCards(db:Firestore,refs:DocumentReference[],linked:Set<string>) {
  const docs=refs.length ? await db.getAll(...refs,{fieldMask:serviceCardFields}):[];
  return docs.filter(service=>service.exists && activeServiceStatuses.includes(service.get('status')) && serviceIsVisible(service,linked));
}

export async function readStaffBoardPage(
  db:Firestore,{page,pageSize,q}:StaffBoardQuery,routeLinks=readRouteLinks(db),
):Promise<StaffBoardPage> {
  const serviceQuery=activeServices(db);
  let selected:DocumentSnapshot[];
  let total:number|undefined;
  let hasNext:boolean;

  if (page===1 && !q) {
    const query=serviceQuery.select(...serviceCardFields).limit(firstServiceCandidateLimit);
    const [links,first]=await Promise.all([routeLinks,query.get()]);
    const linked=linkedServiceIds(links.docs);
    selected=first.docs.filter(service=>serviceIsVisible(service,linked));
    hasNext=selected.length>pageSize;
    if (!hasNext && first.size===firstServiceCandidateLimit) {
      const headerBatchSize=100;
      const headers=serviceQuery.select('status','createdAt').limit(headerBatchSize);
      const eligible:DocumentReference[]=[];
      let last=first.docs[first.size-1];
      while (selected.length+eligible.length<=pageSize) {
        const batch=await headers.startAfter(last).get();
        eligible.push(...batch.docs.filter(service=>serviceIsVisible(service,linked)).map(doc=>doc.ref));
        if (batch.size<headerBatchSize || selected.length+eligible.length>pageSize) break;
        last=batch.docs[batch.size-1];
      }
      hasNext=selected.length+eligible.length>pageSize;
      if (!hasNext) total=selected.length+eligible.length;
      const refs=eligible.slice(0,pageSize-selected.length);
      selected.push(...await readServiceCards(db,refs,linked));
    }
    if (!hasNext && total===undefined) total=selected.length;
    selected=selected.slice(0,pageSize);
  } else {
    const headers=q ? serviceQuery.select('status','code','allStops'):serviceQuery.select('status');
    const [links,services]=await Promise.all([routeLinks,headers.get()]);
    const linked=linkedServiceIds(links.docs);
    const eligible=services.docs.filter(service=>serviceIsVisible(service,linked) &&
      (!q || searchMatches(boardServiceSearchValues(service.data()),q)));
    const start=(page-1)*pageSize;
    const pageRefs=eligible.slice(start,start+pageSize).map(service=>service.ref);
    selected=await readServiceCards(db,pageRefs,linked);
    total=eligible.length;
    hasNext=start+pageSize<total;
  }

  const selectedIds=new Set(selected.map(service=>service.id));
  const links=await routeLinks;
  const routes=await readRouteCards(db,links.docs.filter(link=>selectedIds.has(link.get('serviceId'))).map(link=>link.ref));
  return {services:selected.map(doc=>({
    service:boardServiceCard(doc,doc.data()!),
    routes:routes.filter(route=>route.serviceId===doc.id),
  })),hasNext,total};
}

export async function countStaffBoardServices(db:Firestore,q:string) {
  const services=activeServices(db);
  const [links,candidates]=await Promise.all([
    readRouteLinks(db),
    (q ? services.select('status','code','allStops'):services.select('status')).get(),
  ]);
  const linked=linkedServiceIds(links.docs);
  return {total:candidates.docs.filter(service=>serviceIsVisible(service,linked) &&
    (!q || searchMatches(boardServiceSearchValues(service.data()),q))).length};
}

export async function readStaffBoardIndependent(db:Firestore,q:string,routeLinks=readRouteLinks(db)) {
  const links=await routeLinks;
  const refs=links.docs.filter(route=>!route.get('serviceId')).map(route=>route.ref);
  const routes=(await readRouteCards(db,refs,q)).filter(route=>!route.serviceId);
  const notices=routes.length ? await db.getAll(...routes.map(route=>db.collection('routeChangeNotifications').doc(route.id)),
    {fieldMask:['acknowledged']}):[];
  return {
    routes,
    pendingNotifications:notices.filter(notice=>notice.exists && !notice.get('acknowledged')).map(notice=>notice.id),
  };
}

export function readStaffBoard(db:Firestore,query:StaffBoardQuery) {
  const {part,q}=query;
  if (part==='total') return countStaffBoardServices(db,q);
  if (part==='independent') return readStaffBoardIndependent(db,q);
  if (part==='refresh') {
    const links=readRouteLinks(db);
    return Promise.all([readStaffBoardPage(db,query,links),readStaffBoardIndependent(db,q,links)])
      .then(([page,independent]):StaffBoardRefresh=>({page,independent}));
  }
  return readStaffBoardPage(db,query);
}

export async function readStaffRouteBoard(db:Firestore,cursor?:string) {
  const query=activeRoutes(db);
  const {docs,cursor:next}=await staffQueryPage(query,cursor,{field:'plannedDate'});
  const routes=docs.map(doc=>projectStaffRoute(doc.id,doc.data(),staffRouteRevision(doc.updateTime)));
  const notices=docs.length ? await db.getAll(...docs.map(doc=>db.collection('routeChangeNotifications').doc(doc.id))):[];
  return {
    routes,
    pendingNotifications:notices.filter(notice=>notice.exists && !notice.get('acknowledged')).map(notice=>notice.id),
    cursor:next,
  };
}

export async function readStaffRouteBoardOptions(db:Firestore,view:'services'|'drivers',cursor?:string) {
  if (view==='services') {
    const rows=await staffQueryPage(db.collection('services').where('status','in',activeServiceStatuses),
      cursor,{field:'createdAt',direction:'desc'});
    return {cursor:rows.cursor,services:rows.docs.map(doc=>projectStaffService(doc.id,doc.data(),false,staffRouteRevision(doc.updateTime)))};
  }
  const rows=await staffQueryPage(db.collection('users').where('role','==','driver'),cursor);
  return {cursor:rows.cursor,drivers:rows.docs.map(doc=>projectDispatchChoice(doc.id,doc.data())).filter(choice=>choice!==null)};
}

export async function readStaffService(db:Firestore,serviceId:string,cursor?:string) {
  const service=await db.collection('services').doc(serviceId).get();
  if (!service.exists) throw new EarningsError(404,'staff_service_not_found');
  const related=await staffQueryPage(db.collection('routes').where('serviceId','==',serviceId),cursor);
  return {
    cursor:related.cursor,
    service:projectStaffService(serviceId,service.data()!,true,staffRouteRevision(service.updateTime)),
    routes:related.docs.map(route=>projectStaffRoute(route.id,route.data(),staffRouteRevision(route.updateTime))),
  };
}
