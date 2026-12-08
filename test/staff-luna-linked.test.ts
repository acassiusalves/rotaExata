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
