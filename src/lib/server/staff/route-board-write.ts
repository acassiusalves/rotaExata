import type { DocumentReference, Firestore, Transaction } from 'firebase-admin/firestore';
import type { BoardKind } from './route-board-store';

export type BoardWriteActor={userId:string;boardPilotTrack?:boolean};
export type BoardWriteTarget={kind:BoardKind;documentId:string};
export const boardWriteTargetLimit=600;

export function boardWriteCollection(db:Firestore,userId:string) {
  return db.collection('rotaBoardStaffWrites').doc(userId).collection('commands');
}

export function recordBoardWrite(
  db:Firestore,tx:Transaction,actor:BoardWriteActor,commandId:string,refs:DocumentReference[],
) {
  if (!actor.boardPilotTrack) return;
  const targets=new Map<string,BoardWriteTarget>();
  for (const ref of refs) {
    const kind=ref.parent.id;
    if (ref.parent.parent===null && (kind==='routes' || kind==='services' || kind==='routeChangeNotifications')) {
      targets.set(ref.path,{kind,documentId:ref.id});
    }
  }
  if (!targets.size) return;
  const collection=boardWriteCollection(db,actor.userId);
  const affected=[...targets.values()];
  for (let start=0;start<affected.length;start+=boardWriteTargetLimit) {
    const id=start===0 ? commandId:commandId+'-part-'+(start/boardWriteTargetLimit+1);
    // Each marker's updateTime is the commit watermark for its targets.
    tx.create(collection.doc(id),{targets:affected.slice(start,start+boardWriteTargetLimit)});
  }
}
