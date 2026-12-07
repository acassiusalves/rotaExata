import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cepDigits, formatDestination, measureAddressDistance, shortestRouteMeters, type DistanceAddress } from '../src/lib/server/earnings/distance.ts';

const address: DistanceAddress = {
  street: 'Rua 1027', number: '45', neighborhood: 'Setor Pedro Ludovico', city: 'Goiânia', state: 'GO', cep: '74823-120',
};

type Call = { url: string; init?: RequestInit };
function fakeFetch(responses: { ok?: boolean; body: unknown }[]) {
  const calls: Call[] = [];
  const impl = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch ' + url);
    return new Response(JSON.stringify(next.body), { status: next.ok === false ? 400 : 200 });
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
