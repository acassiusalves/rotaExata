import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {staffAccountSchema} from '../src/lib/staff/directory-contract.ts';

test('accounts default to not linked and accept the flag',()=>{
  const base={userId:'10000000-0000-4000-8000-000000000001',name:'N',email:null,emailVerified:true,role:'gestor',active:true,
    legacyDisabled:false,mustChangePassword:false,revision:1,createdAt:'2026-12-08T00:00:00Z',lastSignInAt:null,phoneRevision:0,sourceRevision:null};
  assert.equal(staffAccountSchema.parse(base).lunaLinked,false);
  assert.equal(staffAccountSchema.parse({...base,lunaLinked:true}).lunaLinked,true);
});
test('linked staff see the Luna notice instead of the password-change button',()=>{
  const page=readFileSync('src/app/(admin)/permissions/page.tsx','utf8');
  assert.match(page,/user\.lunaLinked \?/);
  assert.match(page,/A senha desta pessoa é a do Luna\. Para trocar, ela usa o Luna\./);
  const server=readFileSync('src/lib/server/staff/directory.ts','utf8');
  assert.match(server,/lunaLinked:Boolean\(sourceIdentity\.sourceUid\)/);
});
test('the server refuses a password change for Luna-linked staff before the security command',async()=>{
  const {assertPasswordCommandAllowed}=await import('../src/lib/server/staff/password-managed.ts');
  assert.throws(()=>assertPasswordCommandAllowed('require_password_change',{sourceUid:'firebaseUidSintetico01'}),
    (e:any)=>e.status===409 && e.code==='staff_password_managed_by_luna');
  assert.doesNotThrow(()=>assertPasswordCommandAllowed('require_password_change',{}));
  for (const action of ['revoke_sessions','set_active','set_inactive']) {
    assert.doesNotThrow(()=>assertPasswordCommandAllowed(action,{sourceUid:'firebaseUidSintetico01'}));
  }
  const server=readFileSync('src/lib/server/staff/directory.ts','utf8');
  const lookup=server.indexOf("input.action==='require_password_change'");
  const check=server.indexOf('assertPasswordCommandAllowed(input.action,');
  const command=server.indexOf("earningsRpc('rota_staff_security_command'");
  assert.ok(lookup>0 && lookup<check && check<command);
  assert.match(server.slice(lookup,check),/earningsRpc\('rota_staff_directory_target'/);
});
test('the page shows the Luna notice when the server refuses the password change',()=>{
  const page=readFileSync('src/app/(admin)/permissions/page.tsx','utf8');
  assert.match(page,/error\.code==='staff_password_managed_by_luna'/);
  assert.match(page,/const lunaPasswordNotice='A senha desta pessoa é a do Luna\. Para trocar, ela usa o Luna\.'/);
  assert.match(page,/description:lunaManaged \? lunaPasswordNotice/);
});
