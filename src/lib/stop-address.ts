import type { PlaceValue } from './types';
import { poolStopKeys } from './route-stop-utils.ts';

export function stopAddressFields(stop: PlaceValue) {
  const { uf } = stop as PlaceValue & { uf?: string };
  return {
    rua: String(stop.rua || stop.street || ''),
    numero: String(stop.numero || stop.number || ''),
    bairro: String(stop.bairro || stop.neighborhood || ''),
    cidade: String(stop.addressCity ?? (stop.cidade || stop.city || '')),
    uf: String(stop.addressState ?? (uf || stop.state || '')),
    cep: String(stop.cep || stop.zipCode || ''),
  };
}

export function displayAddressPatch(
  fields: Omit<ReturnType<typeof stopAddressFields>, 'uf'>,
  formattedAddress: string,
  state: string,
) {
  const { rua, numero, bairro, cidade, cep } = fields;
  return {
    address: formattedAddress,
    addressString: formattedAddress,
    addressCity: cidade,
    addressState: state,
    rua,
    street: [rua, numero].filter(Boolean).join(', '),
    numero,
    number: numero,
    bairro,
    neighborhood: bairro,
    cep,
    zipCode: cep,
  };
}

const addressFields = [
  'address', 'addressString', 'addressCity', 'addressState', 'geocodedAddress', 'placeId', 'lat', 'lng',
  'rua', 'street', 'numero', 'number', 'bairro', 'neighborhood', 'cep', 'zipCode', 'city', 'cidade', 'state', 'uf',
] as const;

export function serviceAddressCopies(members: PlaceValue[], stop: PlaceValue) {
  const keys = new Set(poolStopKeys(stop));
  return members.filter(member => !member.unlinkedAt && poolStopKeys(member).some(key => keys.has(key)));
}

export function stopAddressVersion(stop: PlaceValue, includeComplement = true): string {
  const fields = stop as PlaceValue & Record<string, unknown>;
  const values = addressFields.map(key => fields[key] ?? '');
  if (includeComplement) values.push(stop.complemento ?? '');
  return JSON.stringify(values);
}

export function copyStopAddress(target: PlaceValue, source: PlaceValue): PlaceValue {
  const copy = { ...target } as PlaceValue & Record<string, unknown>;
  const address = source as PlaceValue & Record<string, unknown>;
  for (const key of addressFields) {
    if (Object.hasOwn(address, key)) Object.assign(copy, { [key]: address[key] });
    else delete copy[key];
  }
  return copy;
}
