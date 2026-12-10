import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cashCentsOf } from '../src/lib/earnings/cash.ts';
import { computeWeeklyStatement } from '../src/lib/earnings/weekly.ts';
import { cashRowsFromDrivers } from '../src/lib/server/earnings/cash-source.ts';
import { applyWeeklyOverrides, weeklySourceFromRoutes, type WeeklyRouteDoc } from '../src/lib/server/earnings/weekly-source.ts';

test('cashCentsOf soma só o dinheiro, arredondando cada pagamento em centavos', () => {
  assert.equal(cashCentsOf([{ method: 'dinheiro', value: 45.905 }]), 4591);
  assert.equal(cashCentsOf([{ method: 'dinheiro', value: 0.1 }, { method: 'dinheiro', value: 0.2 }]), 30);
  assert.equal(cashCentsOf([{ method: 'pix', value: 10 }, { method: 'cartao_credito', value: 10 }, { method: 'cartao_debito', value: 5 }, { method: 'pago_na_loja', value: 7 }]), 0);
  assert.equal(cashCentsOf([{ method: 'pix', value: 10 }, { method: 'dinheiro', value: 20 }]), 2000);
});

test('cashCentsOf ignora valor inválido e lista ausente', () => {
  assert.equal(cashCentsOf([{ method: 'dinheiro', value: -5 }]), 0);
  assert.equal(cashCentsOf([{ method: 'dinheiro', value: NaN }]), 0);
  assert.equal(cashCentsOf([{ method: 'dinheiro', value: '12,50' }]), 0);
  assert.equal(cashCentsOf([null, 3, { method: 'dinheiro' }]), 0);
  assert.equal(cashCentsOf(undefined), 0);
  assert.equal(cashCentsOf('dinheiro'), 0);
  assert.equal(cashCentsOf({ method: 'dinheiro', value: 10 }), 0);
});

function route(id: string, stops: Record<string, unknown>[]): WeeklyRouteDoc {
  return { id, data: { status: 'completed', driverId: 'uid-1', driverInfo: { name: 'Rafael' }, plannedDate: '2026-12-01', code: 'LNS-1', stops } };
}
const cash = [{ id: 'p1', method: 'dinheiro', value: 45.905 }];
function stops(withPayments: boolean) {
  const pay = (payments: unknown) => withPayments ? { payments } : {};
  return [
    { id: 's1', orderNumber: 'P1', customerName: 'Ana', cidade: 'Goiânia', deliveryStatus: 'completed', completedAt: '2026-12-01T15:00:00.000Z', ...pay(cash) },
    { id: 's2', orderNumber: 'P2', customerName: 'Bia', cidade: 'Goiânia', deliveryStatus: 'completed', unlinkedAt: '2026-12-01T18:00:00.000Z', completedAt: '2026-12-01T16:00:00.000Z', ...pay(cash) },
    { id: 's3', orderNumber: 'P3', cidade: 'Goiânia', deliveryStatus: 'failed', failureReason: 'ausente', wentToLocation: true, ...pay(cash) },
    { id: 's4', orderNumber: 'P4', cidade: 'Goiânia', deliveryStatus: 'completed', ...pay([{ id: 'p', method: 'pix', value: 30 }]) },
  ];
}

test('só parada entregue com dinheiro vira linha do caixa, inclusive a tirada da rota', () => {
  const drivers = weeklySourceFromRoutes([route('R1', stops(true))], '2026-11-30');
  const rows = cashRowsFromDrivers(drivers);
  assert.deepEqual(rows.map(row => row.orderNumber), ['P1', 'P2']);
  assert.deepEqual(rows[0], {
    sourceUid: 'uid-1', name: 'Rafael', stopKey: 'R1|id:s1', routeId: 'R1', routeCode: 'LNS-1', routeDay: '2026-12-01',
    orderNumber: 'P1', customerName: 'Ana', deliveredAt: '2026-12-01T15:00:00.000Z', cents: 4591,
  });
  assert.equal(drivers[0].stops.find(stop => stop.orderNumber === 'P3')?.cashCents, 4591);
});

test('stopKey do caixa é o mesmo do extrato semanal', () => {
  const drivers = weeklySourceFromRoutes([route('R1', stops(true))], '2026-11-30');
  const statement = computeWeeklyStatement({ weekStart: '2026-11-30', stops: applyWeeklyOverrides(drivers[0].stops, [], []), advances: [], paidBefore: [] });
  const keys = JSON.stringify(statement);
  for (const row of cashRowsFromDrivers(drivers)) assert.ok(keys.includes(row.stopKey), row.stopKey);
});

test('o extrato semanal não muda com o dinheiro nas paradas', () => {
  const build = (withPayments: boolean) => {
    const drivers = weeklySourceFromRoutes([route('R1', stops(withPayments))], '2026-11-30');
    const applied = applyWeeklyOverrides(drivers[0].stops, [], []);
    for (const stop of applied) assert.equal('cashCents' in stop, false);
    return computeWeeklyStatement({ weekStart: '2026-11-30', stops: applied, advances: [], paidBefore: [] });
  };
  assert.deepEqual(build(true), build(false));
});
