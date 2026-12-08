// Distância da loja até a parada (Google Routes API; Geocoding só sem ponto da rota). Só no servidor: a chave nunca vai ao navegador.
import { WEEKLY_POLICY_V1 } from '../../earnings/weekly.ts';

export type DistanceAddress = {
  street: string;
  number: string | null;
  neighborhood: string | null;
  city: string;
  state: string | null;
  cep: string;
  // Ponto do mapa que a rota já usou para a parada (onde o entregador foi). Com ele não há geocodificação do texto.
  point?: { lat: number; lng: number } | null;
};

export type DistanceMeasurement = {
  status: 'measured' | 'failed';
  distanceMeters: number | null;
  travelMode: 'TWO_WHEELER' | 'DRIVE';
  geocodedCep: string | null;
  cepDivergent: boolean;
  failure: string | null;
};

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';
const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';

export function cepDigits(value: string | null | undefined): string | null {
  const digits = (value ?? '').replace(/\D/g, '');
  return digits.length === 8 ? digits : null;
}

export function formatDestination(address: DistanceAddress): string {
  const street = [address.street, address.number].filter(Boolean).join(', ');
  const cep = cepDigits(address.cep);
  return [street, address.neighborhood, address.city + (address.state ? ' - ' + address.state : ''), cep ? cep.slice(0, 5) + '-' + cep.slice(5) : null, 'Brasil']
    .filter(Boolean).join(', ');
}

export function shortestRouteMeters(body: unknown): number | null {
  const routes = (body as { routes?: { distanceMeters?: unknown }[] } | null)?.routes;
  if (!Array.isArray(routes)) return null;
  const meters = routes.map(route => route?.distanceMeters).filter((value): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1000000);
  return meters.length ? Math.min(...meters) : null;
}

// Erro de configuração, cota ou rede do Maps: temporário, não diz nada sobre o endereço e nunca deve virar falha gravada.
class MapsUnavailable extends Error {}

async function geocode(address: DistanceAddress, apiKey: string, fetchImpl: FetchLike) {
  const url = GEOCODE_URL + '?' + new URLSearchParams({ address: formatDestination(address), region: 'br', language: 'pt-BR', key: apiKey });
  const response = await fetchImpl(url, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new MapsUnavailable();
  const body = await response.json() as {
    status?: string;
    results?: { geometry?: { location?: { lat?: number; lng?: number } }; address_components?: { long_name?: string; types?: string[] }[] }[];
  };
  // Só estes dois dizem que o endereço não existe; REQUEST_DENIED, OVER_QUERY_LIMIT, UNKNOWN_ERROR etc. são do Maps.
  if (body.status === 'ZERO_RESULTS' || body.status === 'INVALID_REQUEST') return null;
  if (body.status !== 'OK') throw new MapsUnavailable();
  const first = body.results?.[0];
  const lat = first?.geometry?.location?.lat;
  const lng = first?.geometry?.location?.lng;
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  const postal = first?.address_components?.find(part => part.types?.includes('postal_code'))?.long_name;
  return { lat, lng, cep: cepDigits(postal) };
}

async function keyRejected(response: Response): Promise<boolean> {
  const body = await response.json().catch(() => null) as { error?: { details?: { reason?: unknown }[] } } | null;
  const details = body?.error?.details;
  return Array.isArray(details) && details.some(detail => detail?.reason === 'API_KEY_INVALID');
}

async function routeMeters(destination: { lat: number; lng: number }, travelMode: 'TWO_WHEELER' | 'DRIVE', apiKey: string, fetchImpl: FetchLike) {
  const response = await fetchImpl(ROUTES_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': 'routes.distanceMeters' },
    body: JSON.stringify({
      origin: { address: WEEKLY_POLICY_V1.originAddress },
      destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lng } } },
      travelMode,
      computeAlternativeRoutes: true,
      languageCode: 'pt-BR',
      regionCode: 'BR',
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    // 400 = o modo não serve para este destino (moto cai para carro; no carro é "sem rota"), exceto chave inválida.
    // 401, 403, 429, 5xx e qualquer outro: chave, cota ou serviço, e nenhuma tentativa seguinte adianta.
    if (response.status === 400 && !(await keyRejected(response))) return null;
    throw new MapsUnavailable();
  }
  return shortestRouteMeters(await response.json());
}

function validPoint(point: { lat: number; lng: number }) {
  return Number.isFinite(point.lat) && Number.isFinite(point.lng) && Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180
    && !(point.lat === 0 && point.lng === 0);
}

export async function measureAddressDistance(address: DistanceAddress, apiKey: string, fetchImpl: FetchLike = fetch): Promise<DistanceMeasurement> {
  const failed = (failure: string, geocodedCep: string | null = null): DistanceMeasurement =>
    ({ status: 'failed', distanceMeters: null, travelMode: 'TWO_WHEELER', geocodedCep, cepDivergent: false, failure });
  try {
    // Com o ponto da rota, o destino é exatamente onde a parada foi planejada (inclusive pino corrigido no painel);
    // sem ele, cai na geocodificação do texto do endereço, com a conferência do CEP.
    const routePoint = address.point && validPoint(address.point) ? address.point : null;
    const place = routePoint ? { ...routePoint, cep: null } : await geocode(address, apiKey, fetchImpl);
    if (!place) return failed('geocode_not_found');
    const expected = cepDigits(address.cep);
    const cepDivergent = routePoint ? false : !!(expected && place.cep && expected !== place.cep) || !place.cep;
    const twoWheeler = await routeMeters(place, 'TWO_WHEELER', apiKey, fetchImpl);
    if (twoWheeler !== null) {
      return { status: 'measured', distanceMeters: twoWheeler, travelMode: 'TWO_WHEELER', geocodedCep: place.cep, cepDivergent, failure: null };
    }
    const drive = await routeMeters(place, 'DRIVE', apiKey, fetchImpl);
    if (drive !== null) {
      return { status: 'measured', distanceMeters: drive, travelMode: 'DRIVE', geocodedCep: place.cep, cepDivergent, failure: null };
    }
    return failed('route_not_found', place.cep);
  } catch {
    return failed('maps_unavailable');
  }
}
