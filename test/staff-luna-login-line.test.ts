import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('login shows the Luna team line for staff and shared login, not for the driver-only screen',()=>{
  const code=readFileSync('src/components/earnings/earnings-shell.tsx','utf8');
  assert.match(code,/Equipe do Luna: use a mesma senha do Luna\. Para trocar, use o Luna\./);
  assert.match(code,/portal && \(staffLogin \|\| !driver\)/);
  assert.match(code,/lunaAppUrl\('\/esqueceu-senha'\)/);
  assert.match(code,/Esqueci minha senha/);
});
