import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cepDigits, formatDestination, measureAddressDistance, routeOptions, shortestRouteMeters, traceRoute, type DistanceAddress } from '../src/lib/server/earnings/distance.ts';

const address: DistanceAddress = {
  street: 'Rua 1027', number: '45', neighborhood: 'Setor Pedro Ludovico', city: 'Goiânia', state: 'GO', cep: '74823-120',
};

type Call = { url: string; init?: RequestInit };
function fakeFetch(responses: { ok?: boolean; status?: number; body: unknown }[]) {
  const calls: Call[] = [];
  const impl = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch ' + url);
    return new Response(JSON.stringify(next.body), { status: next.status ?? (next.ok === false ? 400 : 200) });
  };
  return { impl, calls };
}
const geocodeOk = (postal: string) => ({ body: { status: 'OK', results: [{
  geometry: { location: { lat: -16.71, lng: -49.26 } },
  address_components: [{ long_name: postal, types: ['postal_code'] }],
}] } });

test('cep e endereço de destino', () => {
  assert.equal(cepDigits('74.823-120'), '74823120');
  assert.equal(cepDigits('7482'), null);
  assert.equal(formatDestination(address), 'Rua 1027, 45, Setor Pedro Ludovico, Goiânia - GO, 74823-120, Brasil');
});

test('menor distância entre as rotas sugeridas', () => {
  assert.equal(shortestRouteMeters({ routes: [{ distanceMeters: 9100 }, { distanceMeters: 8650 }, { distanceMeters: 12000 }] }), 8650);
  assert.equal(shortestRouteMeters({ routes: [] }), null);
  assert.equal(shortestRouteMeters({}), null);
  assert.equal(shortestRouteMeters({ routes: [{ distanceMeters: -1 }, { distanceMeters: 'x' }] }), null);
});

test('mede em moto com alternativas, sem CEP divergente', async () => {
  const fake = fakeFetch([geocodeOk('74823-120'), { body: { routes: [{ distanceMeters: 7400 }, { distanceMeters: 6900 }] } }]);
  const result = await measureAddressDistance(address, 'test-key', fake.impl);
  assert.deepEqual(result, { status: 'measured', distanceMeters: 6900, travelMode: 'TWO_WHEELER', geocodedCep: '74823120', cepDivergent: false, failure: null });
  assert.match(fake.calls[0].url, /^https:\/\/maps\.googleapis\.com\/maps\/api\/geocode\/json\?/);
  const body = JSON.parse(String(fake.calls[1].init?.body));
  assert.equal(body.travelMode, 'TWO_WHEELER');
  assert.equal(body.computeAlternativeRoutes, true);
  assert.equal(body.origin.address, 'Av. Circular, 1028, Setor Pedro Ludovico, Goiânia - GO, 74823-020');
  assert.equal((fake.calls[1].init?.headers as Record<string, string>)['X-Goog-FieldMask'], 'routes.distanceMeters');
});

test('CEP divergente é sinalizado e moto indisponível cai para carro', async () => {
  const fake = fakeFetch([geocodeOk('74000-000'), { ok: false, body: { error: 'unsupported' } }, { body: { routes: [{ distanceMeters: 15200 }] } }]);
  const result = await measureAddressDistance(address, 'test-key', fake.impl);
  assert.deepEqual(result, { status: 'measured', distanceMeters: 15200, travelMode: 'DRIVE', geocodedCep: '74000000', cepDivergent: true, failure: null });
});

test('endereço não encontrado e falha de rede viram falha', async () => {
  const notFound = fakeFetch([{ body: { status: 'ZERO_RESULTS', results: [] } }]);
  assert.equal((await measureAddressDistance(address, 'k', notFound.impl)).failure, 'geocode_not_found');
  const broken = async () => { throw new Error('offline'); };
  assert.equal((await measureAddressDistance(address, 'k', broken)).failure, 'maps_unavailable');
});

test('Geocoding recusado ou sem cota é indisponibilidade do Maps, não endereço inexistente', async () => {
  const denied = fakeFetch([{ body: { status: 'REQUEST_DENIED', error_message: 'API key invalid', results: [] } }]);
  assert.equal((await measureAddressDistance(address, 'k', denied.impl)).failure, 'maps_unavailable');
  assert.equal(denied.calls.length, 1);
  const quota = fakeFetch([{ body: { status: 'OVER_QUERY_LIMIT', results: [] } }]);
  assert.equal((await measureAddressDistance(address, 'k', quota.impl)).failure, 'maps_unavailable');
  for (const status of ['OVER_DAILY_LIMIT', 'UNKNOWN_ERROR']) {
    const other = fakeFetch([{ body: { status, results: [] } }]);
    assert.equal((await measureAddressDistance(address, 'k', other.impl)).failure, 'maps_unavailable', status);
  }
  const http = fakeFetch([{ status: 500, body: {} }]);
  assert.equal((await measureAddressDistance(address, 'k', http.impl)).failure, 'maps_unavailable');
});

test('Geocoding sem resultado continua falha permanente do endereço', async () => {
  for (const status of ['ZERO_RESULTS', 'INVALID_REQUEST']) {
    const fake = fakeFetch([{ body: { status, results: [] } }]);
    const result = await measureAddressDistance(address, 'k', fake.impl);
    assert.equal(result.status, 'failed');
    assert.equal(result.failure, 'geocode_not_found', status);
    assert.equal(fake.calls.length, 1);
  }
});

test('Routes 401, 403, 429 e 5xx são indisponibilidade imediata, sem tentar o carro', async () => {
  for (const status of [401, 403, 429, 500, 503]) {
    const fake = fakeFetch([geocodeOk('74823-120'), { status, body: { error: { status: 'DENIED' } } }]);
    const result = await measureAddressDistance(address, 'k', fake.impl);
    assert.equal(result.status, 'failed');
    assert.equal(result.failure, 'maps_unavailable', String(status));
    assert.equal(fake.calls.length, 2, 'só geocode e moto, status ' + status);
  }
});

test('Routes 403 no carro, depois de a moto dar 400, também é indisponibilidade', async () => {
  const fake = fakeFetch([geocodeOk('74823-120'), { status: 400, body: {} }, { status: 403, body: {} }]);
  assert.equal((await measureAddressDistance(address, 'k', fake.impl)).failure, 'maps_unavailable');
  assert.equal(fake.calls.length, 3);
});

test('sem rota é falha permanente: 200 vazio nos dois modos ou 400 no carro', async () => {
  const empty = fakeFetch([geocodeOk('74823-120'), { body: {} }, { body: { routes: [] } }]);
  const none = await measureAddressDistance(address, 'k', empty.impl);
  assert.equal(none.failure, 'route_not_found');
  assert.equal(none.geocodedCep, '74823120');
  assert.equal(empty.calls.length, 3);
  const refused = fakeFetch([geocodeOk('74823-120'), { status: 400, body: {} }, { status: 400, body: {} }]);
  assert.equal((await measureAddressDistance(address, 'k', refused.impl)).failure, 'route_not_found');
  const fallback = fakeFetch([geocodeOk('74823-120'), { body: {} }, { body: { routes: [{ distanceMeters: 8100 }] } }]);
  const drive = await measureAddressDistance(address, 'k', fallback.impl);
  assert.equal(drive.travelMode, 'DRIVE');
  assert.equal(drive.distanceMeters, 8100);
});

test('Routes 400 por chave inválida é indisponibilidade, não "sem rota"', async () => {
  const body = { error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] } };
  const fake = fakeFetch([geocodeOk('74823-120'), { status: 400, body }]);
  assert.equal((await measureAddressDistance(address, 'k', fake.impl)).failure, 'maps_unavailable');
  assert.equal(fake.calls.length, 2);
});

test('com o ponto da rota mede direto até ele, sem geocodificar o texto do endereço', async () => {
  const fake = fakeFetch([{ body: { routes: [{ distanceMeters: 5200 }, { distanceMeters: 4800 }] } }]);
  const result = await measureAddressDistance({ ...address, point: { lat: -16.7301, lng: -49.2489 } }, 'test-key', fake.impl);
  assert.deepEqual(result, { status: 'measured', distanceMeters: 4800, travelMode: 'TWO_WHEELER', geocodedCep: null, cepDivergent: false, failure: null });
  assert.equal(fake.calls.length, 1);
  assert.match(fake.calls[0].url, /^https:\/\/routes\.googleapis\.com\//);
  const body = JSON.parse(String(fake.calls[0].init?.body));
  assert.deepEqual(body.destination, { location: { latLng: { latitude: -16.7301, longitude: -49.2489 } } });
});

test('ponto da rota inválido (0,0) volta para a geocodificação do endereço', async () => {
  const fake = fakeFetch([geocodeOk('74823-120'), { body: { routes: [{ distanceMeters: 6900 }] } }]);
  const result = await measureAddressDistance({ ...address, point: { lat: 0, lng: 0 } }, 'test-key', fake.impl);
  assert.equal(result.geocodedCep, '74823120');
  assert.match(fake.calls[0].url, /geocode/);
});

test('com o ponto da rota, moto sem rota cai para carro e erro do Maps continua indisponibilidade', async () => {
  const drive = fakeFetch([{ ok: false, body: {} }, { body: { routes: [{ distanceMeters: 8100 }] } }]);
  assert.deepEqual(await measureAddressDistance({ ...address, point: { lat: -16.73, lng: -49.25 } }, 'test-key', drive.impl),
    { status: 'measured', distanceMeters: 8100, travelMode: 'DRIVE', geocodedCep: null, cepDivergent: false, failure: null });
  const down = fakeFetch([{ status: 403, body: {} }]);
  assert.equal((await measureAddressDistance({ ...address, point: { lat: -16.73, lng: -49.25 } }, 'test-key', down.impl)).failure, 'maps_unavailable');
});

test('trajeto: rotas na ordem do Google, com tempo e desenho, sem geocodificar quando há ponto da rota', async () => {
  const fake = fakeFetch([{ body: { routes: [
    { distanceMeters: 15300, duration: '1560s', polyline: { encodedPolyline: 'abc' } },
    { distanceMeters: 14800, duration: '1710.4s', polyline: { encodedPolyline: 'def' } },
  ] } }]);
  const trace = await traceRoute({ ...address, point: { lat: -16.7378, lng: -49.3707 } }, 'test-key', fake.impl);
  assert.deepEqual(trace, { status: 'traced', travelMode: 'TWO_WHEELER', destination: { lat: -16.7378, lng: -49.3707 }, destinationSource: 'route_point',
    routes: [{ distanceMeters: 15300, durationSeconds: 1560, encodedPolyline: 'abc' }, { distanceMeters: 14800, durationSeconds: 1710, encodedPolyline: 'def' }], failure: null });
  assert.equal(fake.calls.length, 1);
  assert.equal((fake.calls[0].init?.headers as Record<string, string>)['X-Goog-FieldMask'], 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline');
});

test('trajeto: sem ponto geocodifica; moto sem rota cai para carro; Maps fora do ar é indisponibilidade', async () => {
  const drive = fakeFetch([geocodeOk('74823-120'), { ok: false, body: {} }, { body: { routes: [{ distanceMeters: 8100, duration: '900s' }] } }]);
  const trace = await traceRoute(address, 'test-key', drive.impl);
  assert.equal(trace.destinationSource, 'address');
  assert.equal(trace.travelMode, 'DRIVE');
  assert.deepEqual(trace.routes, [{ distanceMeters: 8100, durationSeconds: 900, encodedPolyline: null }]);
  const down = fakeFetch([{ status: 429, body: {} }]);
  assert.equal((await traceRoute({ ...address, point: { lat: -16.73, lng: -49.25 } }, 'test-key', down.impl)).failure, 'maps_unavailable');
  assert.deepEqual(routeOptions({ routes: [{ distanceMeters: -5 }, { distanceMeters: 1200, duration: 'x' }] }), [{ distanceMeters: 1200, durationSeconds: null, encodedPolyline: null }]);
});
