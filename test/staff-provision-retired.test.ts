import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { lunaAppUrl } from '../src/lib/staff/luna-links.ts';
import { assertProvisionCommandAllowed } from '../src/lib/server/staff/provision-retired.ts';

test('luna link only for a clean https origin',()=>{
  assert.equal(lunaAppUrl('/configuracoes/usuarios',{NEXT_PUBLIC_LUNA_APP_URL:'https://luna.example.test'}),'https://luna.example.test/configuracoes/usuarios');
  assert.equal(lunaAppUrl('/esqueceu-senha',{}),null);
  assert.equal(lunaAppUrl('/esqueceu-senha',{NEXT_PUBLIC_LUNA_APP_URL:'http://luna.example.test'}),null);
  assert.equal(lunaAppUrl('/esqueceu-senha',{NEXT_PUBLIC_LUNA_APP_URL:'https://luna.example.test/x?y=1'}),null);
});
test('new staff reservations are retired, resume still allowed',()=>{
  assert.throws(()=>assertProvisionCommandAllowed({action:'reserve'}),(e:any)=>e.status===410 && e.code==='staff_provision_retired');
  assert.doesNotThrow(()=>assertProvisionCommandAllowed({action:'resume'}));
  const server=readFileSync('src/lib/server/staff/provision.ts','utf8');
  assert.ok(server.indexOf('assertProvisionCommandAllowed(command)')>0 && server.indexOf('assertProvisionCommandAllowed(command)')<server.indexOf("run('reserve'"));
});
test('provisioning screen no longer creates accounts and points to Luna',()=>{
  const ui=readFileSync('src/components/staff/staff-provisioning.tsx','utf8');
  assert.doesNotMatch(ui,/action:'reserve'/);
  assert.match(ui,/O cadastro de equipe agora é feito no Luna\./);
  assert.match(ui,/Abrir usuários do Luna/);
  assert.match(ui,/lunaAppUrl\('\/configuracoes\/usuarios'\)/);
});
