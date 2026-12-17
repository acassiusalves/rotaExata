// Ciclo Iniciar -> Confirmar -> Finalizar do motorista contra o emulador do Firestore.
// Rodar com:
//   PATH=/opt/homebrew/opt/openjdk@21/bin:$PATH firebase emulators:exec --project demo-rotaexata-driver \
//     --only firestore --config firebase.test.json "node --import tsx --test test/driver-route-lifecycle.emulator.mjs"
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { createRequire } from 'node:module';

assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8181');
process.env.FIREBASE_PROJECT_ID='demo-rotaexata-driver';
const require=createRequire(import.meta.url);
const { factsHash }=require('../functions/src/earnings-source-adapter.ts');
const { serializeDriverRoute }=require('../src/lib/driver/runtime-contract.ts');
const { adminDb:db }=require('../src/lib/firebase/admin.ts');
const { performDriverRouteAction }=require('../src/lib/server/earnings/firestore-route-actions.ts');
assert.ok(db,'Firestore emulator is required');
after(()=>db.terminate());

const CUSTOMER='Cliente Sigiloso da Silva';
const ADDRESS='Rua Reservada 123';
const stop=(id,deliveryStatus)=>({id,customerName:CUSTOMER,address:ADDRESS,phone:'62999990000',lat:-16.6,lng:-49.2,
  ...(deliveryStatus ? {deliveryStatus,completedAt:Timestamp.now()}:{})});
const stops=(done,open)=>[...Array.from({length:done},(_,i)=>stop('done-'+i,'completed')),...Array.from({length:open},(_,i)=>stop('open-'+i))];

async function fixture(t,route) {
  const driver=db.collection('users').doc('driver-'+randomUUID());
  const ref=db.collection('routes').doc('route-'+randomUUID());
  const evidence=db.collection('rotaEarningRouteEvidence').doc(ref.id);
  await driver.set({role:'driver',active:true,name:'Motorista de teste'});
  await ref.set({name:'Rota de teste',code:'LNS-TEST',driverId:driver.id,plannedDate:Timestamp.now(),...route});
  t.after(()=>Promise.all([driver.delete(),ref.delete(),evidence.delete()]));
  return {driver,ref,evidence};
}
const send=(uid,command,authority={canonical:true,bindMedia:true})=>performDriverRouteAction(
  new Request('http://localhost/api/driver/runtime',{method:'POST',body:JSON.stringify(command)}),uid,authority);
async function expectResponse(response,status,code) {
  const body=await response.json();
  assert.equal(response.status,status,'server returned '+JSON.stringify(body));
  if (code) assert.equal(body.code,code);
  return body;
}
const logged=mock=>mock.mock.calls.map(call=>call.arguments.join(' '));

test('iniciar uma rota despachada a coloca em andamento e cria a evidência de início',async t=>{
  const f=await fixture(t,{status:'dispatched',stops:stops(0,3)});
  await expectResponse(await send(f.driver.id,{action:'start',routeId:f.ref.id}),200);
  const route=await f.ref.get();
  assert.equal(route.get('status'),'in_progress');
  assert.equal(route.get('currentStopIndex'),0);
  assert.ok(route.get('startedAt') instanceof Timestamp);
  assert.equal((await f.evidence.get()).get('start.driverUid'),f.driver.id);

  // Toque repetido em "Iniciar" não reinicia a rota.
  await expectResponse(await send(f.driver.id,{action:'start',routeId:f.ref.id}),200);
  assert.deepEqual((await f.ref.get()).get('startedAt'),route.get('startedAt'));
});

test('finalizar uma rota que nunca foi iniciada é recusado com o motivo e fica registrado em log',async t=>{
  const warn=t.mock.method(console,'warn',()=>{});
  const f=await fixture(t,{status:'dispatched',stops:stops(0,6)});
  const body=await expectResponse(await send(f.driver.id,{action:'finish',routeId:f.ref.id}),409,'route_not_ready');
  assert.deepEqual(body,{code:'route_not_ready',routeStatus:'dispatched',activeStops:6,resolvedStops:0});
  assert.equal((await f.ref.get()).get('status'),'dispatched');
  const lines=logged(warn);
  assert.equal(lines.length,1);
  assert.match(lines[0],/"action":"finish"/);
  assert.match(lines[0],/"code":"route_not_ready"/);
  assert.match(lines[0],/"routeStatus":"dispatched"/);
  assert.ok(lines[0].includes(f.ref.id));
  assert.ok(!lines[0].includes(CUSTOMER) && !lines[0].includes(ADDRESS) && !lines[0].includes('62999990000'),'log não leva dados do cliente');
});

test('finalizar abaixo de 80% devolve quantas paradas faltam',async t=>{
  t.mock.method(console,'warn',()=>{});
  const f=await fixture(t,{status:'in_progress',startedAt:Timestamp.now(),stops:stops(3,2)});
  const body=await expectResponse(await send(f.driver.id,{action:'finish',routeId:f.ref.id}),409,'route_not_ready');
  assert.deepEqual(body,{code:'route_not_ready',routeStatus:'in_progress',activeStops:5,resolvedStops:3});
  assert.equal((await f.ref.get()).get('status'),'in_progress');
});

test('finalizar com 80% conclui a rota',async t=>{
  const warn=t.mock.method(console,'warn',()=>{});
  const f=await fixture(t,{status:'in_progress',startedAt:Timestamp.now(),stops:stops(4,1)});
  await expectResponse(await send(f.driver.id,{action:'finish',routeId:f.ref.id}),200);
  const route=await f.ref.get();
  assert.equal(route.get('status'),'completed');
  assert.ok(route.get('completedAt') instanceof Timestamp);
  assert.equal(logged(warn).length,0,'sucesso não gera log de recusa');
});

test('rota iniciada, confirmada e finalizada pelo app gera evidência de conclusão para a remuneração',async t=>{
  const f=await fixture(t,{status:'dispatched',stops:stops(0,5)});
  const legacy={canonical:true};
  await expectResponse(await send(f.driver.id,{action:'start',routeId:f.ref.id},legacy),200);
  for (const id of ['open-0','open-1','open-2','open-3']) {
    await expectResponse(await send(f.driver.id,{action:'confirm',routeId:f.ref.id,targetStop:{id},patch:{
      deliveryStatus:'completed',notes:null,failureReason:null,wentToLocation:null,payments:[],deliveredItemIds:[],
      photoUrl:'https://cdn.example.test/'+id+'.jpg',attemptPhotoUrl:null}},legacy),200);
  }
  await expectResponse(await send(f.driver.id,{action:'finish',routeId:f.ref.id},legacy),200);
  assert.equal((await f.ref.get()).get('status'),'completed');
  assert.equal((await f.evidence.get()).get('completion.kind'),'driver-server-v1');
});

test('pedido reincluído permite confirmar a rota com foto e finalizar só a partir de 12 de 14',async t=>{
  const orderNumber='P-TESTE';
  const archived={...stop('antigo'),orderNumber,unlinkedAt:Timestamp.now(),notes:'Preservar'};
  const current={...stop('novo'),orderNumber,deliveryStatus:'pending'};
  const f=await fixture(t,{status:'dispatched',source:'lunna',stops:[archived,current,...stops(0,13)]});
  const routeId=f.ref.id;
  const uid=f.driver.id;
  const media=db.collection('driverDeliveryMedia').doc(randomUUID());
  const url='/api/driver/media/'+media.id;
  const receipts=[];
  t.after(async()=>{
    const audit=await db.collection('activity_log').where('routeId','==',routeId).get();
    await Promise.all([media.delete(),...receipts.map(ref=>ref.delete()),...audit.docs.map(doc=>doc.ref.delete())]);
  });
  await media.create({uid,routeId,stopKey:'order:p-teste',kind:'delivery',url});
  await expectResponse(await send(uid,{action:'start',routeId}),200);
  const initial=await f.ref.get();
  const visible=serializeDriverRoute(routeId,initial.data(),factsHash).stops;
  assert.equal(visible.length,14);
  const command=({id,orderNumber,driverRevision},delivery=false)=>{
    const requestId=randomUUID();
    receipts.push(db.doc('driverRouteCommands/'+factsHash([uid,routeId,requestId])));
    return {action:'confirm',routeId,targetStop:{id,orderNumber},requestId,expectedRevision:driverRevision,
      media:delivery ? {delivery:media.id}:{},patch:{
        deliveryStatus:delivery?'completed':'failed',failureReason:delivery?null:'Recusa',wentToLocation:delivery?null:false,
        payments:delivery?[]:null,deliveredItemIds:delivery?[]:null,photoUrl:delivery?url:null,attemptPhotoUrl:null,
      }};
  };
  for (const item of visible.slice(1,12)) await expectResponse(await send(uid,command(item)),200);
  const blocked=await expectResponse(await send(uid,{action:'finish',routeId}),409,'route_not_ready');
  assert.deepEqual([blocked.resolvedStops,blocked.activeStops],[11,14]);
  const delivery=command(visible[0],true);
  await expectResponse(await send(uid,{...delivery,expectedRevision:'0'.repeat(64)}),409,'route_stop_changed');
  await expectResponse(await send(uid,delivery),200);
  await expectResponse(await send(uid,delivery),200);
  const saved=await f.ref.get();
  assert.deepEqual(saved.get('stops')[0],initial.get('stops')[0]);
  assert.equal(saved.get('stops')[1].photoUrl,url);
  assert.equal(saved.get('currentStopIndex'),2);
  assert.equal((await f.driver.get()).get('totalDeliveries'),1);
  assert.equal((await db.collection('activity_log').where('routeId','==',routeId).get()).size,12);
  await expectResponse(await send(uid,{action:'finish',routeId}),200);
  assert.equal((await f.ref.get()).get('status'),'completed');
  assert.equal((await f.evidence.get()).get('completion.kind'),'driver-server-v1');
});

test('entrega e falha em rota avulsa sincronizam o pedido publicado pelo seu ID', async t => {
  const order = db.collection('orders').doc();
  const sameNumber = db.collection('orders').doc();
  const manualOrder = db.collection('orders').doc();
  const integrated = { ...stop('via-lunna'), orderNumber: 'P-' + order.id, lunnaOrderId: order.id };
  const manual = { ...stop('manual'), orderNumber: 'P-' + manualOrder.id };
  const { driver, ref } = await fixture(t, { status: 'in_progress', source: 'rota-exata', stops: [manual, integrated] });
  const routeId = ref.id;
  const photo = db.collection('driverDeliveryMedia').doc(randomUUID());
  const url = '/api/driver/media/' + photo.id;
  const receipts = [];
  t.after(async () => {
    const audit = await db.collection('activity_log').where('routeId', '==', routeId).get();
    const notifications = await db.collection('notifications').where('routeId', '==', routeId).get();
    await Promise.all([order, sameNumber, manualOrder, photo, ...receipts,
      ...audit.docs.map(doc => doc.ref), ...notifications.docs.map(doc => doc.ref)].map(doc => doc.delete()));
  });
  await Promise.all([
    order.create({ number: integrated.orderNumber, rotaExataRouteId: routeId, logisticsStatus: 'em_rota' }),
    sameNumber.create({ number: integrated.orderNumber, rotaExataRouteId: routeId, logisticsStatus: 'em_rota' }),
    manualOrder.create({ number: manual.orderNumber, rotaExataRouteId: routeId, logisticsStatus: 'em_rota' }),
    photo.create({ uid: driver.id, routeId, stopKey: 'order:' + integrated.orderNumber.toLowerCase(), kind: 'delivery', url }),
  ]);
  const confirm = async (index, completed = false) => {
    const current = (await ref.get()).get('stops')[index];
    const { id, orderNumber } = current;
    const requestId = randomUUID();
    receipts.push(db.doc('driverRouteCommands/' + factsHash([driver.id, routeId, requestId])));
    const command = { action: 'confirm', routeId, targetStop: { id, orderNumber }, requestId, expectedRevision: factsHash(current),
      media: completed ? { delivery: photo.id } : {}, patch: {
        deliveryStatus: completed ? 'completed' : 'failed', failureReason: completed ? null : 'Recusa',
        wentToLocation: completed ? null : false, payments: completed ? [] : null, deliveredItemIds: completed ? [] : null,
        photoUrl: completed ? url : null, attemptPhotoUrl: null,
      },
    };
    const first = await expectResponse(await send(driver.id, command), 200);
    const replay = await expectResponse(await send(driver.id, command), 200);
    assert.deepEqual(replay.updatedStop, first.updatedStop);
    assert.equal(Object.hasOwn(first.updatedStop, 'lunnaOrderId'), false);
    return first;
  };

  assert.equal((await confirm(0)).updatedStop.deliveryStatus, 'failed');
  assert.equal((await manualOrder.get()).get('logisticsStatus'), 'em_rota');
  assert.equal((await confirm(1)).updatedStop.deliveryStatus, 'failed');
  assert.equal((await order.get()).get('logisticsStatus'), 'falha');
  assert.equal((await confirm(1, true)).updatedStop.deliveryStatus, 'completed');
  assert.equal((await order.get()).get('logisticsStatus'), 'entregue');
  assert.equal((await sameNumber.get()).get('logisticsStatus'), 'em_rota');
  assert.equal((await ref.get()).get('stops')[1].lunnaOrderId, order.id);
  assert.equal((await driver.get()).get('totalDeliveries'), 1);
});

test('a confirmação de uma parada publicada recusa vínculo ou número divergente sem gravar', async t => {
  const order = db.collection('orders').doc();
  const sameNumber = db.collection('orders').doc();
  const point = { ...stop('via-lunna'), orderNumber: 'P-' + order.id, lunnaOrderId: order.id };
  const { driver, ref } = await fixture(t, { status: 'in_progress', source: 'rota-exata', stops: [point] });
  const routeId = ref.id;
  const receipts = [];
  t.after(async () => {
    const audit = await db.collection('activity_log').where('routeId', '==', routeId).get();
    await Promise.all([order, sameNumber, ...receipts, ...audit.docs.map(doc => doc.ref)].map(doc => doc.delete()));
  });
  await sameNumber.create({ number: point.orderNumber, rotaExataRouteId: routeId, logisticsStatus: 'em_rota' });
  const before = await ref.get();
  for (const orderData of [
    { number: point.orderNumber, rotaExataRouteId: 'other-route' },
    { number: 'other-number', rotaExataRouteId: routeId },
  ]) {
    await order.set({ ...orderData, logisticsStatus: 'em_rota' });
    const requestId = randomUUID();
    const receipt = db.doc('driverRouteCommands/' + factsHash([driver.id, routeId, requestId]));
    receipts.push(receipt);
    const command = { action: 'confirm', routeId, targetStop: { id: point.id, orderNumber: point.orderNumber },
      requestId, expectedRevision: factsHash(point), patch: {
        deliveryStatus: 'failed', failureReason: 'Recusa', wentToLocation: false, payments: null, deliveredItemIds: null,
        photoUrl: null, attemptPhotoUrl: null,
      },
    };
    await expectResponse(await send(driver.id, command), 409, 'route_stop_changed');
    assert.deepEqual((await ref.get()).updateTime, before.updateTime);
    assert.equal((await receipt.get()).exists, false);
    assert.equal((await order.get()).get('logisticsStatus'), 'em_rota');
    assert.equal((await sameNumber.get()).get('logisticsStatus'), 'em_rota');
  }
});

test('duplicidade ativa é diferente de uma parada removida e não grava uma confirmação',async t=>{
  const a={...stop('a'),orderNumber:'P-TESTE'};
  const f=await fixture(t,{status:'in_progress',stops:[a,{...a,id:'b'}]});
  const before=await f.ref.get();
  const command={action:'confirm',routeId:f.ref.id,targetStop:{id:a.id,orderNumber:a.orderNumber},
    requestId:randomUUID(),expectedRevision:factsHash(a),patch:{
      deliveryStatus:'failed',failureReason:'Recusa',wentToLocation:false,payments:null,deliveredItemIds:null,
      photoUrl:null,attemptPhotoUrl:null,
    }};
  await expectResponse(await send(f.driver.id,command),409,'route_stop_conflict');
  assert.deepEqual((await f.ref.get()).updateTime,before.updateTime);
});

test('rota reaberta pelo painel pode ser finalizada de novo pelo motorista',async t=>{
  const startedAt=Timestamp.fromMillis(Date.now()-3600000);
  const f=await fixture(t,{status:'completed',startedAt,completedAt:Timestamp.now(),currentStopIndex:4,stops:stops(4,1)});
  // Mesmo patch que src/lib/server/staff/history-reopen.ts grava na rota.
  await f.ref.update({status:'in_progress',reopenedAt:FieldValue.serverTimestamp(),reopenedBy:'staff',reopenReason:'Correcao de dados',
    reopenCount:FieldValue.increment(1),completedAt:FieldValue.delete(),autoCompletedAt:FieldValue.delete(),completedBy:FieldValue.delete()});
  await expectResponse(await send(f.driver.id,{action:'finish',routeId:f.ref.id}),200);
  const route=await f.ref.get();
  assert.equal(route.get('status'),'completed');
  assert.ok(route.get('completedAt') instanceof Timestamp);
  assert.deepEqual(route.get('startedAt'),startedAt);
});

test('iniciar uma rota já finalizada é recusado e registrado',async t=>{
  const warn=t.mock.method(console,'warn',()=>{});
  const f=await fixture(t,{status:'completed',completedAt:Timestamp.now(),stops:stops(3,0)});
  const body=await expectResponse(await send(f.driver.id,{action:'start',routeId:f.ref.id}),409,'route_invalid_state');
  assert.equal(body.routeStatus,'completed');
  assert.match(logged(warn)[0],/"action":"start".*"code":"route_invalid_state".*"routeStatus":"completed"/);
});

test('motorista não mexe na rota de outro, e a tentativa fica registrada',async t=>{
  const warn=t.mock.method(console,'warn',()=>{});
  const f=await fixture(t,{status:'dispatched',stops:stops(0,2)});
  const intruder=db.collection('users').doc('driver-'+randomUUID());
  await intruder.set({role:'driver',active:true});
  t.after(()=>intruder.delete());
  await expectResponse(await send(intruder.id,{action:'start',routeId:f.ref.id}),403,'route_access_denied');
  assert.equal((await f.ref.get()).get('status'),'dispatched');
  assert.match(logged(warn)[0],/"code":"route_access_denied"/);
  assert.ok(logged(warn)[0].includes(intruder.id));
});

test('comando que o servidor não reconhece é recusado e registrado',async t=>{
  const warn=t.mock.method(console,'warn',()=>{});
  await expectResponse(await send('driver-qualquer',{action:'pausar',routeId:'route-x'}),400,'route_invalid_request');
  assert.match(logged(warn)[0],/"httpStatus":400.*"code":"route_invalid_request"/);
});

test('observação digitada na finalização vai para driverNotes e não apaga a observação do pedido',async t=>{
  const f=await fixture(t,{status:'in_progress',startedAt:Timestamp.now(),
    stops:[{...stop('a'),notes:'ATÉ AS 09H'},{...stop('b'),notes:'TROCA'},{...stop('c'),notes:'CONFIRMAR ENDEREÇO'}]});
  const legacy={canonical:true};
  const confirm=(id,extra)=>send(f.driver.id,{action:'confirm',routeId:f.ref.id,targetStop:{id},patch:{
    deliveryStatus:'completed',failureReason:null,wentToLocation:null,payments:[],deliveredItemIds:[],
    photoUrl:'https://cdn.example.test/'+id+'.jpg',attemptPhotoUrl:null,...extra}},legacy);
  await expectResponse(await confirm('a',{driverNotes:'Deixei com o porteiro'}),200);
  // App antigo, ainda em cache no aparelho, manda a observação em notes: vai para o mesmo campo novo.
  await expectResponse(await confirm('b',{notes:'Cliente pediu para trocar'}),200);
  await expectResponse(await confirm('c',{notes:null}),200);
  const saved=Object.fromEntries((await f.ref.get()).get('stops').map(item=>[item.id,item]));
  assert.equal(saved.a.notes,'ATÉ AS 09H');
  assert.equal(saved.a.driverNotes,'Deixei com o porteiro');
  assert.equal(saved.b.notes,'TROCA');
  assert.equal(saved.b.driverNotes,'Cliente pediu para trocar');
  assert.equal(saved.c.notes,'CONFIRMAR ENDEREÇO');
  assert.equal(saved.c.driverNotes,null);
});
