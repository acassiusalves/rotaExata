// Dinheiro recebido do cliente numa parada (puro; vale no servidor e no navegador).
// Soma os pagamentos em dinheiro de stops[].payments, cada um arredondado em centavos; valor inválido ou negativo conta zero.
export function cashCentsOf(payments: unknown): number {
  if (!Array.isArray(payments)) return 0;
  let cents = 0;
  for (const payment of payments) {
    if (!payment || typeof payment !== 'object') continue;
    const { method, value } = payment as { method?: unknown; value?: unknown };
    if (method !== 'dinheiro' || typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue;
    // toPrecision tira o ruído de ponto flutuante (45.905 * 100 = 4590.4999...) antes de arredondar.
    cents += Math.round(Number((value * 100).toPrecision(12)));
  }
  return cents;
}
