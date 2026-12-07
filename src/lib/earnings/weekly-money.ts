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
