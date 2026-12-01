import { FieldPath,type DocumentData,type DocumentReference,type DocumentSnapshot,type Firestore,type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { projectDispatchChoice,projectStaffRoute,projectStaffService } from './route-projection';
import type { StaffBoardQuery } from '../../staff/route-contract';
import { staffRouteRevision } from './route-commands';
import { staffQueryPage } from './query-page';
import { EarningsError } from '../earnings/transport';

const activeRouteStatuses=['draft','pending','dispatched','in_progress'];
const activeServiceStatuses=['organizing','dispatched','in_progress','partial'];
const serviceCardFields=['status','code','name','source','createdAt','plannedDate','stats','allStops'];
const routeCardFields=['status','code','name','source','plannedDate','serviceId','driverId','driverInfo',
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

function matches(value:unknown,q:string) {
  return (typeof value==='string' || typeof value==='number') && String(value).toLowerCase().includes(q);
}

function serviceMatches(service:DocumentSnapshot,q:string) {
  const stops:unknown=service.get('allStops');
  return matches(service.get('code'),q) || (Array.isArray(stops) && stops.some(stop=>
    stop && !stop.unlinkedAt && serviceStopSearchFields.some(field=>matches(stop[field],q))));
}

function routeMatches(data:DocumentData,q:string) {
  const name=typeof data.name==='string' ? data.name:'Rota';
  return matches(name,q) || matches(data.driverInfo?.name,q) || matches(data.driverInfo?.vehicle?.plate,q) ||
    (Array.isArray(data.stops) && data.stops.some(stop=>stop &&
      routeStopSearchFields.some(field=>matches(stop[field],q))));
}

function routeCard(doc:DocumentSnapshot,data:DocumentData) {
  const {stops,...details}=data;
  const {id,revision,name,code,status,source,plannedDate,serviceId,driverId,driverInfo,distanceMeters,duration,color}=
    projectStaffRoute(doc.id,details,staffRouteRevision(doc.updateTime));
  return {id,revision,name,code,status,source,plannedDate,serviceId,driverId,driverInfo,distanceMeters,duration,color,
    stopCount:Array.isArray(stops) ? stops.length : 0};
}

export type StaffBoardRoute=ReturnType<typeof routeCard>;
export type StaffBoardPage={
  services:{service:ReturnType<typeof projectStaffService>;routes:StaffBoardRoute[]}[];
  hasNext:boolean;
  total?:number;
};

async function readRouteCards(db:Firestore,refs:DocumentReference[],q='') {
  const snapshots=refs.length ? await db.getAll(...refs,{fieldMask:routeCardFields}):[];
  return snapshots.flatMap(doc=>{
    const data=doc.data();
    if (!data || !activeRouteStatuses.includes(data.status) || (q && !routeMatches(data,q))) return [];
    const card=routeCard(doc,data);
    return card.plannedDate ? [card]:[];
  });
}

async function readServiceCards(db:Firestore,refs:DocumentReference[],linked:Set<string>) {
  const docs=refs.length ? await db.getAll(...refs,{fieldMask:serviceCardFields}):[];
  return docs.filter(service=>service.exists && activeServiceStatuses.includes(service.get('status')) && serviceIsVisible(service,linked));
}

export async function readStaffBoardPage(db:Firestore,{page,pageSize,q}:StaffBoardQuery):Promise<StaffBoardPage> {
  const serviceQuery=activeServices(db);
  const routeLinks=readRouteLinks(db);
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
    const eligible=services.docs.filter(service=>serviceIsVisible(service,linked) && (!q || serviceMatches(service,q)));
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
    service:projectStaffService(doc.id,doc.data()!,false,staffRouteRevision(doc.updateTime),false),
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
  return {total:candidates.docs.filter(service=>serviceIsVisible(service,linked) && (!q || serviceMatches(service,q))).length};
}

export async function readStaffBoardIndependent(db:Firestore,q:string) {
  const links=await readRouteLinks(db);
  const refs=links.docs.filter(route=>!route.get('serviceId')).map(route=>route.ref);
  const routes=(await readRouteCards(db,refs,q)).filter(route=>!route.serviceId);
  const notices=routes.length ? await db.getAll(...routes.map(route=>db.collection('routeChangeNotifications').doc(route.id)),
    {fieldMask:['acknowledged']}):[];
  return {
    routes,
    pendingNotifications:notices.filter(notice=>notice.exists && !notice.get('acknowledged')).map(notice=>notice.id),
  };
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
