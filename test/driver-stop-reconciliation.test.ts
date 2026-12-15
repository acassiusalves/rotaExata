import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RouteStopNotFoundError, RouteStructureConflictError, updateStopByIdentity,
} from '../src/lib/route-stop-reconciliation.ts';
import { serializeDriverRoute } from '../src/lib/driver/runtime-contract.ts';
import { finishReadiness } from '../src/lib/driver/route-lifecycle.ts';
import type { PlaceValue } from '../src/lib/types.ts';

const stop = (id: string, orderNumber = ''): PlaceValue => ({
  id, orderNumber, placeId: id, address: 'Destino de teste', lat: 0, lng: 0,
});
const archived = {
  ...stop('original', 'P-TESTE'), unlinkedAt: '2026-01-01T12:00:00Z', notes: 'Histórico',
};
const current = { ...stop('novo', 'p-teste'), deliveryStatus: 'pending' as const };
const manual = stop('manual');

test('reincluir um pedido não bloqueia a confirmação de outra parada da rota', () => {
  const stops = [current, manual, archived];
  const visible = serializeDriverRoute('rota', { stops }).stops;
  assert.deepEqual(visible.map(item => item.id), ['novo', 'manual']);
  const result = updateStopByIdentity(stops, visible[1], { deliveryStatus: 'failed' });
  assert.deepEqual(result.stops, [current, { ...manual, deliveryStatus: 'failed' }, archived]);
  assert.equal(finishReadiness('in_progress', result.stops).resolvedStops, 1);
});

test('a confirmação usa o índice original da parada ativa mesmo com histórico antes dela', () => {
  const history = structuredClone(archived);
  const stops = [history, current, manual];
  const result = updateStopByIdentity(stops, current, { deliveryStatus: 'completed' });
  assert.equal(result.index, 1);
  assert.equal(result.previousStop.id, 'novo');
  assert.deepEqual(result.stops, [archived, { ...current, deliveryStatus: 'completed' }, manual]);
  assert.deepEqual(stops, [archived, current, manual]);
});

test('uma confirmação antiga não pode alterar a parada desvinculada nem sua substituta', () => {
  for (const stops of [[archived], [archived, current]]) {
    assert.throws(() => updateStopByIdentity(stops, { id: 'original', orderNumber: 'P-TESTE' },
      { deliveryStatus: 'completed' }), RouteStopNotFoundError);
  }
});

test('duas paradas ativas com o mesmo pedido continuam bloqueando a operação', () => {
  assert.throws(() => updateStopByIdentity([archived, current, stop('outra', 'P-TESTE'), manual],
    manual, { deliveryStatus: 'completed' }), RouteStructureConflictError);
});
