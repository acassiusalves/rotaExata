// Valor digitado em reais, no formato brasileiro, para centavos inteiros. Null quando o texto não é um valor claro.
// "R$" opcional na frente; ponto só como separador de milhar bem formado e só junto da vírgula decimal ("1.250,00"),
// porque "1.250" sozinho poderia ser milhar brasileiro ou decimal americano.
const REAIS = /^(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+,\d{1,2}|\d+(?:,\d{1,2})?)$/i;

export function parseReaisToCents(text: string): number | null {
  const match = REAIS.exec(text.trim());
  if (!match) return null;
  const [whole, fraction = ''] = match[1].replace(/\./g, '').split(',');
  if (whole.length > 12) return null;
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

// Distância digitada em km (vírgula ou ponto decimal, até 3 casas, " km" opcional) para metros inteiros, de 0 a 1.000 km.
// Null quando o texto não é uma distância clara: separador de milhar ("1.234,5"), negativo, vazio ou acima do limite.
const KM = /^(\d{1,4})(?:[.,](\d{1,3}))?(?:\s*km)?$/i;
export const MAX_DISTANCE_METERS = 1_000_000;

export function parseKmToMeters(text: string): number | null {
  const match = KM.exec(text.trim());
  if (!match) return null;
  const meters = Number(match[1]) * 1000 + Number((match[2] ?? '').padEnd(3, '0'));
  return meters <= MAX_DISTANCE_METERS ? meters : null;
}
