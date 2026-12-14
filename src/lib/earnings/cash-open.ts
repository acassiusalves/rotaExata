// Regras da tela de recebimento por entrega: o que está em aberto por dia, o que cada marcação recebe e o que sobra.
// Funções puras (o node --test importa; o servidor também usa); valores em centavos inteiros, dias como AAAA-MM-DD.
import type { CashCollection } from './cash-contract.ts';

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

// Em aberto e crédito a conferir de uma conta ou de uma linha da visão. Sem o campo (banco ainda sem a migration do
// recebimento por entrega), vale o significado antigo: o pendente positivo está em aberto e o negativo é crédito.
export function cashOpenCents(value: { pendingCents?: unknown; openCents?: unknown }): number {
  return finite(value.openCents) ? value.openCents : Math.max(finite(value.pendingCents) ? value.pendingCents : 0, 0);
}
export function cashCreditCents(value: { pendingCents?: unknown; creditCents?: unknown }): number {
  return finite(value.creditCents) ? value.creditCents : Math.max(finite(value.pendingCents) ? -value.pendingCents : 0, 0);
}

export type CashOpenItem = CashCollection & { dueCents: number };
export type CashOpenDay = { day: string; items: CashOpenItem[]; dueCents: number; received: { count: number; cents: number } };

function byDelivery(a: CashCollection, b: CashCollection): number {
  if (a.deliveredAt !== b.deliveredAt) {
    if (a.deliveredAt === null) return 1;
    if (b.deliveredAt === null) return -1;
    return a.deliveredAt < b.deliveredAt ? -1 : 1;
  }
  return a.stopKey < b.stopKey ? -1 : a.stopKey > b.stopKey ? 1 : 0;
}

// Entregas em aberto por dia da rota, do dia mais novo ao mais antigo. `received` soma as quitadas do mesmo dia.
export function cashOpenDays(collections: readonly CashCollection[]): CashOpenDay[] {
  const days = new Map<string, CashOpenDay>();
  const ordered = [...collections].sort(byDelivery);
  for (const c of ordered) {
    const open = c.coveredCents < c.cents;
    if (!open) continue;
    const day = days.get(c.routeDay) ?? { day: c.routeDay, items: [], dueCents: 0, received: { count: 0, cents: 0 } };
    const dueCents = c.cents - c.coveredCents;
    day.items.push({ ...c, dueCents });
    day.dueCents += dueCents;
    days.set(c.routeDay, day);
  }
  for (const c of ordered) {
    if (c.coveredCents < c.cents) continue;
    const day = days.get(c.routeDay);
    if (!day) continue;
    day.received.count += 1;
    day.received.cents += c.cents;
  }
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
}

export function cashDaySelection(day: CashOpenDay, selected: ReadonlySet<string>): 'none' | 'some' | 'all' {
  const marked = day.items.filter(i => selected.has(i.stopKey)).length;
  return marked === 0 ? 'none' : marked === day.items.length ? 'all' : 'some';
}

const isMarked = (stopKeys: ReadonlySet<string> | 'all', stopKey: string) => stopKeys === 'all' || stopKeys.has(stopKey);

// O que o recebimento paga: cada entrega marcada pelo que falta dela, na ordem dos dias.
export function cashReceiveItems(days: readonly CashOpenDay[], stopKeys: ReadonlySet<string> | 'all'): { stopKey: string; cents: number }[] {
  return days.flatMap(d => d.items.filter(i => isMarked(stopKeys, i.stopKey)).map(i => ({ stopKey: i.stopKey, cents: i.dueCents })));
}

// O que continua em aberto depois de receber as marcadas; `days` em ordem crescente.
export function cashRemainingAfter(days: readonly CashOpenDay[], stopKeys: ReadonlySet<string> | 'all'): { count: number; cents: number; days: string[] } {
  let count = 0;
  let cents = 0;
  const left = new Set<string>();
  for (const d of days) {
    for (const i of d.items) {
      if (isMarked(stopKeys, i.stopKey)) continue;
      count += 1;
      cents += i.dueCents;
      left.add(d.day);
    }
  }
  return { count, cents, days: [...left].sort() };
}
