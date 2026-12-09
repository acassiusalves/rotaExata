// Municípios do IBGE para escolher cidades nas regras (sem I/O: o download fica no componente da tela).
import { foldText } from './weekly.ts';
import type { WeeklyCity } from './weekly-rule.ts';

export const BRAZIL_UFS: [string, string][] = [
  ['AC', 'Acre'], ['AL', 'Alagoas'], ['AP', 'Amapá'], ['AM', 'Amazonas'], ['BA', 'Bahia'], ['CE', 'Ceará'], ['DF', 'Distrito Federal'],
  ['ES', 'Espírito Santo'], ['GO', 'Goiás'], ['MA', 'Maranhão'], ['MT', 'Mato Grosso'], ['MS', 'Mato Grosso do Sul'], ['MG', 'Minas Gerais'],
  ['PA', 'Pará'], ['PB', 'Paraíba'], ['PR', 'Paraná'], ['PE', 'Pernambuco'], ['PI', 'Piauí'], ['RJ', 'Rio de Janeiro'],
  ['RN', 'Rio Grande do Norte'], ['RS', 'Rio Grande do Sul'], ['RO', 'Rondônia'], ['RR', 'Roraima'], ['SC', 'Santa Catarina'],
  ['SP', 'São Paulo'], ['SE', 'Sergipe'], ['TO', 'Tocantins'],
];

// Linhas do IBGE (view=nivelado) para municípios; linha fora do formato é ignorada.
export function parseIbgeCities(rows: unknown, uf: string): WeeklyCity[] {
  if (!Array.isArray(rows)) throw new Error('ibge_invalid');
  return rows.flatMap(row => {
    const item = row as Record<string, unknown>;
    const code = String(item['municipio-id'] ?? '');
    const name = typeof item['municipio-nome'] === 'string' ? item['municipio-nome'].trim() : '';
    return /^\d{7}$/.test(code) && name ? [{ code, name, uf }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

// Busca sem acento nem maiúscula; nomes que começam com o texto vêm primeiro.
export function searchCities(cities: WeeklyCity[], query: string, limit = 8) {
  const text = foldText(query);
  if (!text) return [];
  const starts: WeeklyCity[] = [];
  const contains: WeeklyCity[] = [];
  for (const city of cities) {
    const name = foldText(city.name);
    if (name.startsWith(text)) starts.push(city); else if (name.includes(text)) contains.push(city);
  }
  return [...starts, ...contains].slice(0, limit);
}
