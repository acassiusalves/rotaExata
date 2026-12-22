import { test as baseTest, expect } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { fakeGoogleMaps } from './google-maps.mjs';
import { base, pages, publishableKey, seedLunnaPlanningStop, seedPlanningData, source } from './planning-data.mjs';

const test = baseTest.extend({
  planning: async ({ context, request }, use) => {
    const data = await seedPlanningData();
    const response = await request.post(source+'/auth/v1/token?grant_type=password',{headers:{apikey:publishableKey}});
    expect(response.ok()).toBeTruthy();
    const session = await response.json();
    await context.addInitScript(({ value, origin }) => {
      if (location.origin === origin) localStorage.setItem('rotaexata-platform-auth',JSON.stringify(value));
    }, { value:session, origin:base });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === base && url.pathname === '/api/compute-optimized-route') {
        return route.fulfill({json:{distanceMeters:1234,duration:'625s',encodedPolyline:'_p~iF~ps|U_ulLnnqC_mqNvxq~@'}});
      }
      return url.origin === base || url.origin === source ? route.continue() : route.abort();
    });
    await use({...data,accessToken:session.access_token});
  },
});

const tab = (page, name) => page.getByRole('tab',{name,exact:true});
const stop = (page, name) => page.getByTitle(new RegExp('^Parada [0-9]+: '+name));
const available = (page, name) => page.getByTitle(name+' - Arraste para uma rota',{exact:true});
const planResponse = (page, kind) => page.waitForResponse(response =>
  response.url().endsWith('/api/staff/routes/plan') && response.request().postDataJSON().body.poolMove?.kind === kind);
const writes = page => {
  const requests = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'PATCH' || path === '/api/staff/routes/plan' || path.startsWith('/api/staff/routes/notices/')) requests.push(request);
  });
  return requests;
};

async function drag(page, source, target) {
  await expect(source).toBeVisible();
  await expect(target).toBeVisible();
  const from = await source.boundingBox(), to = await target.boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  try {
    const draggable = source.locator('xpath=ancestor-or-self::*[@aria-roledescription][1]');
    await expect(draggable).toHaveAttribute('aria-pressed','true',{timeout:3000});
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2,{steps:12});
  } finally {
    await page.mouse.up();
  }
  // The pointer sensor suppresses document clicks for 50 ms after a drop.
  await page.waitForTimeout(70);
}

const queuedPoint = (page, item) => page.getByRole('button',{name:'Arrastar pedido '+item.stop.orderNumber,exact:true});
const editQueuedPoint = (page, item) => page.getByRole('button',{name:'Editar endereço do pedido '+item.stop.orderNumber,exact:true});
const applyPlanning = (page) => page.waitForResponse(response=>response.url().endsWith('/api/staff/routes/plan') &&
  response.request().postDataJSON().body.planningAllocations?.length);
const editorCall = (request, planning, surface, body, options={}) => request.fetch(base+'/api/staff/routes/editor',{
  method:options.method ?? 'POST',headers:{Authorization:'Bearer '+planning.accessToken},
  data:{surface,body,...(options.cursor ? {cursor:options.cursor}:{})},
});

test('the editor projects planning stops for their authorized route or service', async ({ request, planning }) => {
  const { active, closed, draft, service } = planning;
  const standalone = await draft.get();
  await Promise.all([
    draft.set({name:standalone.get('name'),origin:standalone.get('origin'),status:'dispatched',driverId:planning.driverId,stops:[planning.first]}),
    closed.update({ status:'dispatched',driverId:planning.driverId }),
  ]);
  const items = await Promise.all([
    seedLunnaPlanningStop(planning,'01'),seedLunnaPlanningStop(planning,'02',closed),seedLunnaPlanningStop(planning,'03',draft,null),
  ]);
  const read = async (view, scope, anchor, id=anchor) => editorCall(request,planning,{view,anchor},{kind:'planning-stops',scope,id});
  const longIds = Array.from({length:25},(_,index)=>'zz-web-planning-paged-'+'a'.repeat(150)+index.toString().padStart(2,'0'));
  const more = longIds.map(id=>planning.db.doc('lunnaPlanningStops/'+id));
  const hiddenRows=Array.from({length:24},(_,index)=>planning.db.doc('lunnaPlanningStops/zz-restricted-fixture-'+index));
  try {
    for (const [scope,view,anchor,indexes] of [
      ['route','route-follow',active.id,[0]],['service','service-follow',service.id,[0,1]],['route','route-follow',draft.id,[2]],
    ]) {
      const response=await read(view,scope,anchor);
      expect(response.status(),await response.text()).toBe(200);
      const {planningStops}=await response.json();
      expect(planningStops.map(item=>item.stopId)).toEqual(indexes.map(index=>items[index].stop.id));
      expect(Object.keys(planningStops[0]).sort()).toEqual(['addressVersion','orderId','requestedRouteId','serviceId','stop','stopId']);
    }
    expect((await read('route-follow','route',active.id,draft.id)).status()).toBe(403);
    expect((await read('route-follow','service',active.id,service.id)).status()).toBe(403);
    expect((await read('service-follow','route',service.id,draft.id)).status()).toBe(403);
    const limitedLogin = await request.post(source+'/auth/v1/token?grant_type=password',{headers:{
      apikey:publishableKey,'x-planning-limited':'1',
    }});
    const limited={...planning,accessToken:(await limitedLogin.json()).access_token};
    const surface={view:'service-follow',anchor:service.id};
    const limitedRead=await editorCall(request,limited,surface,{kind:'planning-stops',scope:'service',id:service.id});
    expect(limitedRead.status(),await limitedRead.text()).toBe(200);
    expect((await limitedRead.json()).planningStops.map(item=>item.stopId)).toEqual([items[0].stop.id]);
    const fullRead = await read('service-follow','service',service.id);
    const hidden = (await fullRead.json()).planningStops.find(item=>item.requestedRouteId===closed.id);
    const forbiddenEdit=await editorCall(request,limited,surface,{kind:'edit_planning_stop',routeId:closed.id,
      orderId:hidden.orderId,stopId:hidden.stopId,expectedAddress:hidden.addressVersion,commandId:randomUUID(),
      address:{address:'Rua autorizada, 123',placeId:'another-place',lat:-16.6,lng:-49.2}}, {method:'PATCH'});
    expect(forbiddenEdit.status(),await forbiddenEdit.text()).toBe(403);
    expect((await items[1].queued.get()).get('stop.address')).toBe(items[1].stop.address);
    const {id,placeId,address,lat,lng}=planning.old;
    const old={id,placeId,address,lat,lng};
    const payload={
      commandId:randomUUID(),
      existingPlans:[{routeId:closed.id,baseStops:[old],plannedStops:[old,{
        id:hidden.stopId,orderNumber:hidden.stop.orderNumber,address:hidden.stop.address,lat:hidden.stop.lat,lng:hidden.stop.lng,
      }]}],
      planningAllocations:[{orderId:hidden.orderId,stopId:hidden.stopId,targetRouteId:closed.id,
        expectedDriverId:planning.driverId,expectedAddress:hidden.addressVersion}],
    };
    const forbiddenApply=await request.post(base+'/api/staff/routes/plan',{
      headers:{Authorization:'Bearer '+limited.accessToken},data:{surface,body:payload},
    });
    expect(forbiddenApply.status(),await forbiddenApply.text()).toBe(403);
    expect((await closed.get()).get('stops')).toEqual([planning.old]);
    expect((await items[1].queued.get()).exists).toBe(true);

    const sample=(await items[2].queued.get()).data();
    const hiddenSample=(await items[1].queued.get()).data();
    const batch=planning.db.batch();
    for (const [documents,entry] of [[more,sample],[hiddenRows,hiddenSample]]) for (const document of documents) {
      const stopId='lunna-'+createHash('sha256').update(document.id).digest('hex');
      batch.set(document,{...entry,orderId:document.id,stopId,stop:{...entry.stop,id:stopId}});
    }
    await batch.commit();
    const first=await read('route-follow','route',draft.id);
    const nextSurface={view:'route-follow',anchor:draft.id};
    const {planningStops:firstPage,cursor}=await first.json();
    expect(firstPage).toHaveLength(24);
    expect(cursor).toBeTruthy();
    const next=await editorCall(request,planning,nextSurface,{kind:'planning-stops',scope:'route',id:draft.id},{cursor});
    expect(next.status(),await next.text()).toBe(200);
    const {planningStops:lastPage,cursor:end}=await next.json();
    expect([...firstPage,...lastPage].map(item=>item.orderId)).toEqual([items[2].order.id,...longIds]);
    expect(end).toBeNull();
    const serviceQuery={kind:'planning-stops',scope:'service',id:service.id};
    const scopedPage=await editorCall(request,limited,surface,serviceQuery);
    expect(scopedPage.status(),await scopedPage.text()).toBe(200);
    const {planningStops:visible,cursor:scopedCursor}=await scopedPage.json();
    expect(visible.map(item=>item.orderId)).toEqual([items[0].order.id]);
    expect(scopedCursor).toBeTruthy();
    expect(Buffer.from(scopedCursor,'base64url').includes(Buffer.from('zz-restricted-fixture-'))).toBe(false);
    const remaining=await editorCall(request,limited,surface,serviceQuery,{cursor:scopedCursor});
    expect(await remaining.json()).toEqual({planningStops:[],cursor:null});
    expect((await editorCall(request,planning,surface,serviceQuery,{cursor:scopedCursor})).status()).toBe(422);
    expect((await active.get()).get('unassignedStops')).toEqual([planning.pool]);
    expect((await draft.get()).get('unassignedStops')).toBeUndefined();
    expect((await service.get()).get('allStops')).toHaveLength(4);
  } finally {
    await Promise.all([...items.map(item=>item.queued),...more,...hiddenRows].map(document=>document.delete()));
  }
});

for (const view of ['route','service']) {
  test('a Lunna planning stop stays local until Apply on '+view, async ({ page, planning }) => {
    const item = await seedLunnaPlanningStop(planning,view === 'route' ? '11':'12');
    const {active,first,second}=planning;
    await active.update({driverId:planning.driverId,currentStopIndex:1,stops:[{...first,deliveryStatus:'completed'},second]});
    try {
      await page.goto(pages[view]);
      const mutations = writes(page);
      const queued = queuedPoint(page,item);
      await expect(queued).toBeVisible();
      const unassigned = page.getByRole('group',{name:'Não alocados',exact:true});
      await expect(unassigned).toHaveCount(1);
      await expect(unassigned.getByTitle(planning.pool.customerName+' - Arraste para uma rota',{exact:true})).toHaveText('1');
      await expect(queuedPoint(unassigned,item)).toHaveText('2');
      await queued.click();
      const details = page.getByRole('dialog',{name:'Pedido '+item.stop.orderNumber});
      await expect(details).toContainText(item.stop.address);
      await expect(details).toContainText('LNS-TESTE-A');
      await page.keyboard.press('Escape');
      await expect(details).toHaveCount(0);
      await drag(page,queued,stop(page,second.customerName));
      await expect(stop(page,item.stop.customerName)).toBeVisible();
      await expect(queued).toHaveCount(0);
      expect(mutations).toHaveLength(0);
      expect((await active.get()).get('stops').map(row=>row.id)).toEqual([first.id,second.id]);
      expect((await item.queued.get()).exists).toBe(true);
      await drag(page,available(page,planning.pool.customerName),stop(page,second.customerName));
      await expect(page.getByText('Aplique ou cancele as edições pendentes antes de alterar esta rota.',{exact:true})).toBeVisible();
      expect(mutations).toHaveLength(0);
      await page.getByRole('button',{name:'Cancelar Todas',exact:true}).click();
      await expect(queued).toBeVisible();
      await expect(stop(page,item.stop.customerName)).toHaveCount(0);

      const end = page.getByRole('row').filter({hasText:'Planejamento A'})
        .getByRole('group',{name:'Linha do tempo da rota',exact:true});
      await drag(page,queued,end);
      await expect(stop(page,item.stop.customerName)).toHaveAttribute('title',new RegExp('^Parada 3:'));
      await drag(page,stop(page,item.stop.customerName),stop(page,second.customerName));
      await expect(stop(page,item.stop.customerName)).toHaveAttribute('title',new RegExp('^Parada 2:'));
      expect(mutations).toHaveLength(0);
      await page.reload();
      await expect(queued).toBeVisible();
      await expect(stop(page,item.stop.customerName)).toHaveCount(0);
      await drag(page,queued,stop(page,second.customerName));
      await expect(stop(page,item.stop.customerName)).toBeVisible();
      const result = applyPlanning(page);
      await page.getByRole('button',{name:'Aplicar Todas as Edições',exact:true}).click();
      const applied = await result;
      expect(applied.status(),await applied.text()).toBe(200);
      expect(applied.request().postDataJSON().body.existingPlans[0].plannedStops.map(row=>row.id)).toEqual([first.id,item.stop.id,second.id]);
      expect((await active.get()).get('stops').map(row=>row.id)).toEqual([first.id,item.stop.id,second.id]);
      expect((await item.queued.get()).exists).toBe(false);
      await expect(queued).toHaveCount(0);
    } finally { await item.queued.delete(); }
  });
}

test('applies a numbered Lunna point to the route chosen in the panel', async ({ page, planning }) => {
  const item = await seedLunnaPlanningStop(planning,'21');
  const { active,closed,driverId,first,second,db } = planning;
  const alternateDriver = 'web-planning-other-driver';
  const driver = db.doc('users/'+alternateDriver);
  const last = {id:'alternate-last',placeId:'alternate-last',customerName:'Última parada da outra rota',
    address:'Rua da segunda rota',lat:-16.69,lng:-49.24};
  await Promise.all([
    active.update({driverId}),
    closed.update({status:'dispatched',driverId:alternateDriver,stops:[last]}),
    driver.set({active:true,role:'driver',name:'Outro motorista'}),
  ]);
  try {
    await page.goto(pages.route);
    const queued = queuedPoint(page.getByRole('group',{name:'Não alocados',exact:true}),item);
    const destination = stop(page,last.customerName).first();
    await drag(page,queued,destination);
    await expect(stop(page,item.stop.customerName)).toBeVisible();
    expect((await item.order.get()).get('rotaExataRouteId')).toBeUndefined();
    expect((await active.get()).get('stops')).toEqual([first,second]);
    expect((await closed.get()).get('stops')).toEqual([last]);

    const result = applyPlanning(page);
    await page.getByRole('button',{name:'Aplicar Todas as Edições',exact:true}).click();
    const response = await result;
    expect(response.status(),await response.text()).toBe(200);
    expect(response.request().postDataJSON().body.planningAllocations[0]).toMatchObject({
      requestedRouteId:active.id,targetRouteId:closed.id,expectedDriverId:alternateDriver,
    });
    expect((await active.get()).get('stops')).toEqual([first,second]);
    expect((await closed.get()).get('stops').map(row=>row.id)).toEqual([item.stop.id,last.id]);
    expect((await item.order.get()).data()).toMatchObject({rotaExataRouteId:closed.id,
      rotaExataRouteCode:'LNS-TESTE-B',rotaExataServiceId:planning.service.id,logisticsStatus:'em_rota'});
    expect((await item.queued.get()).exists).toBe(false);
  } finally {
    await Promise.all([item.queued.delete(),item.order.delete(),driver.delete()]);
  }
});

test('another tab can edit a queued address while a draft holds its original version', async ({ page, context, planning }) => {
  const item = await seedLunnaPlanningStop(planning,'13');
  await planning.active.update({driverId:planning.driverId});
  try {
    await page.goto(pages.route);
    await drag(page,queuedPoint(page,item),stop(page,planning.second.customerName));
    await expect(stop(page,item.stop.customerName)).toBeVisible();

    const other = await context.newPage();
    await other.goto(pages.service);
    await expect(queuedPoint(other,item)).toBeVisible();
    await queuedPoint(other,item).click();
    await editQueuedPoint(other,item).click();
    const dialog = other.getByRole('dialog',{name:'Editar endereço'});
    await dialog.getByLabel('Complemento').fill('Entrada lateral');
    const edited = other.waitForResponse(response=>response.url().endsWith('/api/staff/routes/editor') &&
      response.request().method() === 'PATCH');
    await dialog.getByRole('button',{name:'Salvar Alterações',exact:true}).click();
    const response = await edited;
    expect(response.status(),await response.text()).toBe(200);
    expect((await item.queued.get()).get('stop.complemento')).toBe('Entrada lateral');
    const {body:command} = response.request().postDataJSON();
    expect(command.kind).toBe('edit_planning_stop');
    await expect(dialog).toHaveCount(0);
    expect((await planning.active.get()).get('stops')).toEqual([planning.first,planning.second]);

    await page.bringToFront();
    const stale = applyPlanning(page);
    await page.getByRole('button',{name:'Aplicar Todas as Edições',exact:true}).click();
    const rejected = await stale;
    expect(rejected.status(),await rejected.text()).toBe(409);
    expect((await rejected.json()).code).toBe('staff_planning_stale');
    await expect(stop(page,item.stop.customerName)).toBeVisible();
    await page.getByRole('button',{name:'Cancelar Todas',exact:true}).click();
    await expect(queuedPoint(page,item)).toBeVisible();
    await queuedPoint(page,item).click();
    await editQueuedPoint(page,item).click();
    await expect(page.getByRole('dialog').getByLabel('Complemento')).toHaveValue('Entrada lateral');
  } finally { await item.queued.delete(); }
});

test('a queued drop keeps an overlapping transfer draft intact', async ({ page, planning }) => {
  const item = await seedLunnaPlanningStop(planning,'15');
  await Promise.all([
    planning.active.update({driverId:planning.driverId}),
    planning.closed.update({status:'dispatched',driverId:planning.driverId}),
  ]);
  try {
    await page.goto(pages.service);
    const mutations = writes(page);
    const source = page.getByRole('row').filter({hasText:'Planejamento A'});
    const destination = page.getByRole('row').filter({hasText:'Planejamento B'});
    await drag(page,stop(page,planning.second.customerName),stop(page,planning.old.customerName));
    await expect(destination.getByTitle(new RegExp(planning.second.customerName))).toBeVisible();
    await expect(source.getByTitle(new RegExp(planning.second.customerName))).toHaveCount(0);
    await drag(page,queuedPoint(page,item),stop(page,planning.first.customerName));
    await expect(page.getByText('Aplique ou cancele a transferência pendente antes de incluir o pedido.',{exact:true})).toBeVisible();
    await expect(queuedPoint(page,item)).toBeVisible();
    await expect(destination.getByTitle(new RegExp(planning.second.customerName))).toBeVisible();
    expect(mutations).toHaveLength(0);
  } finally { await item.queued.delete(); }
});

test('a lost planning Apply response reuses the saved command and sequence', async ({ page, planning }) => {
  const item = await seedLunnaPlanningStop(planning,'14');
  const {active,second}=planning;
  await active.update({driverId:planning.driverId});
  const commands = [];
  try {
    await page.goto(pages.route);
    let distanceMeters=1234;
    await page.route('**/api/compute-optimized-route',route=>route.fulfill({json:{
      distanceMeters:distanceMeters++,duration:'625s',encodedPolyline:'_p~iF~ps|U_ulLnnqC_mqNvxq~@',
    }}));
    await page.route('**/api/staff/routes/plan',async route=>{
      const {body}=route.request().postDataJSON();
      commands.push(body);
      if (commands.length > 1) { await route.continue(); return; }
      const saved=await route.fetch();
      expect(saved.status(),await saved.text()).toBe(200);
      await route.abort('failed');
    });
    await drag(page,queuedPoint(page,item),stop(page,second.customerName));
    await expect(stop(page,item.stop.customerName)).toBeVisible();
    await expect(page.getByText(item.stop.orderNumber,{exact:true})).toHaveCount(0);
    const apply = page.getByRole('button',{name:'Aplicar Todas as Edições',exact:true});
    await apply.click();
    await expect(page.getByText('Gravação pendente de confirmação',{exact:true})).toBeVisible();
    const replay = applyPlanning(page);
    await apply.click();
    const result = await replay;
    expect(result.status(),await result.text()).toBe(200);
    expect((await result.json()).replayed).toBe(true);
    expect(commands[1]).toEqual(commands[0]);
    expect((await active.get()).get('stops').map(row=>row.id)).toEqual([planning.first.id,item.stop.id,second.id]);
  } finally { await item.queued.delete(); }
});

for (const [view,path] of Object.entries(pages)) {
  test('planning tabs retain the current plan by mouse and keyboard on '+view, async ({ page, planning }) => {
    await page.goto(path);
    const firstStop = view === 'completed' ? planning.old : planning.first;
    await expect(stop(page,firstStop.customerName)).toBeVisible();
    const mutations = writes(page);
    await tab(page,'Atribuir').click();
    if (view !== 'completed') {
      const drivers = page.getByRole('tabpanel').getByRole('combobox').first();
      await drivers.click();
      await page.getByRole('option',{name:new RegExp(planning.driverName)}).click();
      await expect(drivers).toContainText(planning.driverName);
    }
    await tab(page,'Atribuir').focus();
    await page.keyboard.press('ArrowRight');
    await expect(tab(page,'Revisar')).toHaveAttribute('aria-selected','true');
    if (view === 'completed') {
      const completed = page.getByRole('group',{name:'Planejamento B',exact:true});
      await expect(completed).toBeVisible();
      await expect(completed.getByRole('button',{name:/Salvar Alterações|Despachar Rota/})).toHaveCount(0);
    } else {
      await expect(page.getByRole('tabpanel')).toContainText(planning.driverName);
    }
    await tab(page,'Organizar').click();
    await expect(stop(page,firstStop.customerName)).toBeVisible();
    await tab(page,'Atribuir').click();
    if (view !== 'completed') await expect(page.getByRole('tabpanel').getByRole('combobox').first()).toContainText(planning.driverName);
    expect(mutations.map(request=>request.url())).toEqual([]);
  });
}

test('service allocation survives reload and can return through the route page', async ({ page, planning }) => {
  const { active, closed, order, pool } = planning;
  const closedBefore = await closed.get();
  await page.goto(pages.service);
  const allocate = planResponse(page,'allocate');
  await drag(page, available(page,pool.customerName), stop(page,planning.first.customerName));
  expect((await allocate).status()).toBe(200);
  await expect(stop(page,pool.customerName)).toBeVisible();
  await expect(available(page,pool.customerName)).toHaveCount(0);
  expect((await order.get()).get('rotaExataRouteId')).toBe(active.id);
  expect((await closed.get()).updateTime.isEqual(closedBefore.updateTime)).toBe(true);

  await page.reload();
  await expect(stop(page,pool.customerName)).toBeVisible();
  await expect(available(page,pool.customerName)).toHaveCount(0);
  await page.goto(pages.route);
  const returned = planResponse(page,'return');
  await stop(page,pool.customerName).click({button:'right'});
  await page.getByRole('button',{name:'Remover da Rota',exact:true}).click();
  expect((await returned).status()).toBe(200);
  await expect(available(page,pool.customerName)).toBeVisible();
  await expect(stop(page,pool.customerName)).toHaveCount(0);
  await page.reload();
  await expect(available(page,pool.customerName)).toBeVisible();
  const linked = await order.get();
  expect(linked.get('rotaExataRouteId')).toBeNull();
  expect(linked.get('rotaExataServiceId')).toBe(planning.service.id);
  expect(linked.get('logisticsStatus')).toBe('programado');
});

for (const view of ['route','service']) {
  test('the map balloon returns a point to the pool on '+view, async ({ page, planning }) => {
    const { active, closed, order, pool, first, second } = planning;
    await Promise.all([
      active.update({stops:[first,second,pool],unassignedStops:[]}),
      closed.update({unassignedStops:[]}),
      order.update({rotaExataRouteId:active.id,rotaExataRouteCode:'LNS-TESTE-A'}),
    ]);
    await page.route('https://maps.googleapis.com/maps/api/js?**',route=>route.fulfill({contentType:'text/javascript',body:fakeGoogleMaps}));
    await page.goto(pages[view]);
    const returned = planResponse(page,'return');
    // The map redraws its markers while the page loads, and that closes the balloon.
    await expect(async () => {
      await page.getByRole('button',{name:'Marcador Parada 3: '+pool.customerName,exact:true}).click({timeout:2000});
      await page.locator('[data-action="remove"][data-stop-id="'+pool.id+'"]').click({timeout:2000});
    }).toPass();
    expect((await returned).status()).toBe(200);
    await expect(available(page,pool.customerName)).toBeVisible();
    await expect(stop(page,pool.customerName)).toHaveCount(0);
    const linked = await order.get();
    expect(linked.get('rotaExataRouteId')).toBeNull();
    expect(linked.get('logisticsStatus')).toBe('programado');
    // The point is available to the whole service without being copied to the other routes.
    expect((await closed.get()).get('unassignedStops')).toEqual([]);
  });
}

test('a new Lunna order with the default checklist stays in the service draft after reload', async ({ page, planning }) => {
  const { service, active, order, first, second, old, pool } = planning;
  const items = [{id:pool.orderNumber+'-item-0', code:'QA', description:'Item fictício', quantity:1, subtotal:10, tipo:'Venda'}];
  const preselected = items.map(item => item.id);
  await Promise.all([
    service.update({source:'lunna', status:'organizing',
      allStops:[first, second, old, {...pool, deliveryStatus:'pending', items, deliveredItemIds:preselected}]}),
    active.update({status:'draft'}),
    order.update({logisticsStatus:'pendente', rotaExataRouteId:null, rotaExataRouteCode:null}),
  ]);

  await page.goto(pages.service);
  const allocated = planResponse(page,'allocate');
  await drag(page, available(page,pool.customerName), stop(page,first.customerName));
  const response = await allocated;
  expect(response.status(), await response.text()).toBe(200);
  await expect(stop(page,pool.customerName)).toBeVisible();
  expect((await active.get()).get('stops').filter(item => item.id === pool.id)).toHaveLength(1);
  expect((await order.get()).get('rotaExataRouteId')).toBeNull();
  expect((await service.get()).get('allStops').find(item => item.id === pool.id).deliveredItemIds).toEqual(preselected);

  await page.reload();
  await expect(stop(page,pool.customerName)).toBeVisible();
  await expect(available(page,pool.customerName)).toHaveCount(0);
});

test('a rejected allocation leaves the point available', async ({ page, planning }) => {
  const { active, order, pool } = planning;
  await order.update({rotaExataServiceId:'another-fixture-service'});
  await page.goto(pages.route);
  const request = planResponse(page,'allocate');
  await drag(page,available(page,pool.customerName),stop(page,planning.first.customerName));
  const response=await request;
  expect(response.status()).toBe(409);
  await expect(page.getByText('O vínculo atual do pedido impede este movimento.',{exact:true})).toBeVisible();
  await expect(available(page,pool.customerName)).toBeVisible();
  await expect(stop(page,pool.customerName)).toHaveCount(0);
  expect((await active.get()).get('stops')).toHaveLength(2);
});

test('after losing a response the retry confirms the existing command', async ({ page, planning }) => {
  const { active, pool, db } = planning;
  await page.goto(pages.route);
  const requests = [];
  await page.route('**/api/staff/routes/plan', async route => {
    const body = route.request().postDataJSON().body;
    requests.push(body.commandId);
    if (requests.length > 1) { await route.continue(); return; }
    const saved = await route.fetch();
    expect(saved.status()).toBe(200);
    await route.abort('failed');
  });
  await drag(page,available(page,pool.customerName),stop(page,planning.first.customerName));
  await expect(page.getByText('Gravação pendente de confirmação',{exact:true})).toBeVisible();
  const retry = planResponse(page,'allocate');
  await page.getByRole('button',{name:'Tentar novamente',exact:true}).click();
  const receipt = await (await retry).json();
  expect(receipt.replayed).toBe(true);
  expect(requests).toEqual([requests[0],requests[0]]);
  await expect(stop(page,pool.customerName)).toBeVisible();
  expect((await active.get()).get('stops').filter(item=>item.id===pool.id)).toHaveLength(1);
  const audit = await db.collection('activity_log').where('staffAuditOperationId','==',requests[0]).get();
  expect(audit.docs.filter(doc=>doc.get('eventType')==='point_added_to_route')).toHaveLength(1);
});

for (const view of ['route','service']) {
  test('a Luna replacement and removal refresh '+view+' without a reload', async ({ page, planning }) => {
    const { active, first, second, replacement } = planning;
    await page.goto(pages[view]);
    await expect(stop(page,first.customerName)).toBeVisible();
    await active.update({stops:[replacement,second],distanceMeters:2034,duration:'701s'});
    await expect(stop(page,replacement.customerName)).toBeVisible();
    await expect(stop(page,first.customerName)).toHaveCount(0);
    await expect(page.getByText('2.03 km',{exact:true})).toBeVisible();

    await active.update({stops:[replacement],distanceMeters:1110,duration:'300s'});
    await expect(stop(page,second.customerName)).toHaveCount(0);
    await expect(page.getByText('1.11 km',{exact:true})).toBeVisible();
  });
}

test('a pending reorder survives tab changes and detects a conflicting Luna edit', async ({ page, planning }) => {
  const { active, first, second, replacement } = planning;
  await page.goto(pages.route);
  await drag(page, stop(page,second.customerName), stop(page,first.customerName));
  await expect(page.getByRole('button',{name:'Aplicar Todas as Edições'})).toBeVisible();
  await tab(page,'Revisar').click();
  await expect(page.getByRole('tabpanel').getByText('Edições pendentes',{exact:true})).toBeVisible();
  await tab(page,'Organizar').click();
  await expect(page.getByRole('button',{name:'Cancelar Todas'})).toBeVisible();
  await active.update({stops:[replacement,second],distanceMeters:2100,duration:'700s'});
  await expect(page.getByText('A rota mudou durante a edição',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Aplicar Todas as Edições'}).click();
  await expect(page.getByText('Recarregue as rotas e tente aplicar as alterações novamente.',{exact:true})).toBeVisible();
  expect((await active.get()).get('stops').map(item=>item.id)).toEqual([replacement.id,second.id]);
  await page.getByRole('button',{name:'Cancelar Todas'}).click();
  await expect(stop(page,replacement.customerName)).toBeVisible();
});

test('draft availability survives a reload and remains after dispatching the arranged route', async ({ page, planning }) => {
  const { draft, first, second, driverName, driverId, db } = planning;
  await page.goto(pages.initial);
  await stop(page,first.customerName).click({button:'right'});
  await page.getByRole('button',{name:'Remover da Rota',exact:true}).click();
  await expect.poll(async () => (await draft.get()).get('unassignedStops')?.map(item=>item.id)).toEqual([first.id]);
  await page.reload();
  await expect(stop(page,second.customerName)).toBeVisible();
  await expect(stop(page,first.customerName)).toHaveCount(0);
  await page.getByRole('button',{name:'Serviços não alocados',exact:true}).click();
  await expect(page.getByText(first.customerName,{exact:true})).toBeVisible();
  await page.keyboard.press('Escape');

  await tab(page,'Atribuir').click();
  await page.getByRole('tabpanel').getByRole('combobox').first().click();
  await page.getByRole('option',{name:new RegExp(driverName)}).click();
  await tab(page,'Revisar').click();
  const published = page.waitForResponse(response => response.url().endsWith('/api/staff/routes/plan') &&
    response.request().postDataJSON().body.draftDispatch?.routeId === draft.id);
  await page.getByRole('button',{name:'Despachar Rota',exact:true}).click();
  const response = await published;
  expect(response.status()).toBe(200);
  const [created] = (await response.json()).createdRoutes;
  const saved = await db.doc('routes/'+created.routeId).get();
  expect(saved.get('driverId')).toBe(driverId);
  expect(saved.get('stops').map(item=>item.id)).toEqual([second.id]);
  expect((await draft.get()).get('unassignedStops').map(item=>item.id)).toEqual([first.id]);

  await page.reload();
  await page.getByRole('button',{name:'Adicionar ao planejamento',exact:true}).click();
  await page.getByRole('menuitem',{name:'Adicionar uma rota',exact:true}).click();
  await page.getByRole('button',{name:'Serviços não alocados',exact:true}).click();
  await drag(page,page.getByText(first.customerName,{exact:true}),page.getByText('Arraste pontos para cá',{exact:true}));
  await expect(stop(page,first.customerName)).toBeVisible();
  await tab(page,'Atribuir').click();
  await page.getByRole('tabpanel').getByRole('combobox').first().click();
  await page.getByRole('option',{name:new RegExp(driverName)}).click();
  await tab(page,'Revisar').click();
  const nextDispatch = page.waitForResponse(response => response.url().endsWith('/api/staff/routes/plan') &&
    response.request().postDataJSON().body.draftDispatch?.key === 'C');
  await page.getByRole('button',{name:'Despachar Rota',exact:true}).click();
  const next = await nextDispatch;
  expect(next.status()).toBe(200);
  const [nextRoute] = (await next.json()).createdRoutes;
  expect(nextRoute.stops.map(item=>item.id)).toEqual([first.id]);
  expect((await draft.get()).exists).toBe(false);
});

test('service assignment only changes the stored driver after the explicit save', async ({ page, planning }) => {
  const { active, driverName, driverId } = planning;
  await page.goto(pages.service);
  await expect(stop(page,planning.first.customerName)).toBeVisible();
  await tab(page,'Atribuir').click();
  await page.getByRole('tabpanel').getByRole('combobox').first().click();
  await page.getByRole('option',{name:new RegExp(driverName)}).click();
  await tab(page,'Revisar').click();
  await expect(page.getByRole('tabpanel')).toContainText(driverName);
  expect((await active.get()).get('driverId')).toBeUndefined();
  await tab(page,'Atribuir').click();
  const saved = page.waitForResponse(response=>response.url().endsWith('/api/staff/routes/plan') &&
    response.request().postDataJSON().body.existingPlans[0]?.metadata?.driverId === driverId);
  await page.getByRole('button',{name:'Salvar Alterações',exact:true}).first().click();
  expect((await saved).status()).toBe(200);
  expect((await active.get()).get('driverId')).toBe(driverId);
});

test('a draft recalculates the latest geometry after cancelling local edits', async ({ page, planning }) => {
  const { active, first, second, replacement } = planning;
  await active.update({status:'draft'});
  await page.goto(pages.route);
  await drag(page,stop(page,second.customerName),stop(page,first.customerName));
  await expect(page.getByRole('button',{name:'Cancelar Todas'})).toBeVisible();
  await active.update({stops:[replacement,second],distanceMeters:0,duration:'0s',encodedPolyline:''});
  await expect(page.getByText('A rota mudou durante a edição',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Cancelar Todas'}).click();
  await expect(stop(page,replacement.customerName)).toBeVisible();
  await expect(page.getByRole('row').filter({hasText:'Planejamento A'}).getByText('1.23 km',{exact:true})).toBeVisible();
});

test('an allocation receipt preserves a later local reorder', async ({ page, planning }) => {
  const { active, first, second, pool } = planning;
  await page.goto(pages.route);
  let committed, release;
  const pendingCommit = new Promise(resolve=>{committed=resolve;});
  const hold = new Promise(resolve=>{release=resolve;});
  await page.route('**/api/staff/routes/plan',async route=>{
    const response=await route.fetch();
    committed(response.status());
    await hold;
    await route.fulfill({response});
  });
  try {
    await drag(page,available(page,pool.customerName),stop(page,first.customerName));
    expect(await pendingCommit).toBe(200);
    await drag(page,stop(page,second.customerName),stop(page,first.customerName));
    await expect(page.getByRole('button',{name:'Cancelar Todas'})).toBeVisible();
  } finally {
    release();
  }
  await expect(page.getByText('Ponto salvo na rota',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Cancelar Todas'})).toBeVisible();
  expect((await active.get()).get('stops').map(item=>item.id)).toEqual([first.id,second.id,pool.id]);
  await page.getByRole('button',{name:'Cancelar Todas'}).click();
  await expect(stop(page,pool.customerName)).toBeVisible();
});
