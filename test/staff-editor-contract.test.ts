import assert from 'node:assert/strict';
import test from 'node:test';
import { staffEditorReadSchema,staffEditorCommandSchema } from '../src/lib/staff/editor-contract.ts';

test('editor only accepts operational selections with bounded parameters',()=>{
  assert.equal(staffEditorReadSchema.safeParse({kind:'orders',numbers:['LNS-01']}).success,true);
  assert.equal(staffEditorReadSchema.safeParse({kind:'orders',numbers:['LNS-01'],collection:'users'}).success,false);
  assert.equal(staffEditorReadSchema.safeParse({kind:'orders',numbers:Array(31).fill('LNS-01')}).success,false);
  assert.equal(staffEditorReadSchema.safeParse({kind:'scheduled',date:'2026-11-19'}).success,true);
  assert.equal(staffEditorReadSchema.safeParse({kind:'scheduled',date:'2026-02-30'}).success,false);
});

test('editor rejects execution fields in a saved arrangement and unknown mutations',()=>{
  const write={kind:'arrange',routeId:'draft-1',revision:'001795000111.000000001',commandId:'b35d9a15-1455-4147-9359-70cfb8761cc7',routes:[]};
  assert.equal(staffEditorCommandSchema.safeParse(write).success,true);
  assert.equal(staffEditorCommandSchema.safeParse({...write,driverId:'employee'}).success,false);
  assert.equal(staffEditorCommandSchema.safeParse({...write,kind:'deleteOrder'}).success,false);
});

test('planning queue reads only refer to one route or service',()=>{
  const query={kind:'planning-stops',scope:'route',id:'route-a'};
  assert.equal(staffEditorReadSchema.safeParse(query).success,true);
  assert.equal(staffEditorReadSchema.safeParse({...query,scope:'service'}).success,true);
  assert.equal(staffEditorReadSchema.safeParse({...query,scope:'orders'}).success,false);
  assert.equal(staffEditorReadSchema.safeParse({...query,orderId:'order-b'}).success,false);
});

test('planning address correction requires queue identity and accepts only address fields',()=>{
  const write={kind:'edit_planning_stop',routeId:'route-a',orderId:'order-a',stopId:'stop-a',
    commandId:'b35d9a15-1455-4147-9359-70cfb8761cc7',expectedAddress:'["Endereço anterior"]',
    address:{address:'Rua Teste, 123',placeId:'place-a',lat:-16.6,lng:-49.2,rua:'Rua Teste'}};
  assert.equal(staffEditorCommandSchema.safeParse(write).success,true);
  assert.equal(staffEditorCommandSchema.safeParse({...write,expectedAddress:undefined}).success,false);
  assert.equal(staffEditorCommandSchema.safeParse({...write,address:{...write.address,lat:0}}).success,false);
  assert.equal(staffEditorCommandSchema.safeParse({...write,address:{...write.address,orderNumber:'P9001'}}).success,false);
  assert.equal(staffEditorCommandSchema.safeParse({...write,address:{...write.address,deliveryStatus:'completed'}}).success,false);
});
