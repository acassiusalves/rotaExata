import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultStaffPolicy, staffPathAllowed } from '../src/lib/staff/access.ts';

test('fechamento semanal herda a permissão de Pagamentos', () => {
  const open = { policy: defaultStaffPolicy, rotaPolicy: defaultStaffPolicy };
  assert.equal(staffPathAllowed({ role: 'gestor', ...open }, '/financeiro/pagamentos/semanal'), true);
  assert.equal(staffPathAllowed({ role: 'admin', ...open }, '/financeiro/pagamentos/semanal/'), true);
  const denied = { pagePermissions: { '/financeiro/pagamentos': ['admin', 'socio'] }, inactivePages: [] };
  assert.equal(staffPathAllowed({ role: 'gestor', policy: denied, rotaPolicy: defaultStaffPolicy }, '/financeiro/pagamentos/semanal'), false);
  const inactive = { pagePermissions: {}, inactivePages: ['/financeiro/pagamentos'] };
  assert.equal(staffPathAllowed({ role: 'admin', policy: inactive, rotaPolicy: defaultStaffPolicy }, '/financeiro/pagamentos/semanal'), false);
});
