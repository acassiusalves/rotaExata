// Regras da tela de recebimento por entrega: o que está em aberto por dia, o que cada marcação recebe e o que sobra.
// Funções puras (o node --test importa; o servidor também usa); valores em centavos inteiros, dias como AAAA-MM-DD.
import { CASH_MAX_CENTS, type CashCollection, type CashMethod, type CashReceiveItem, type CashRest } from './cash-contract.ts';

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
export type CashOpenDay = { day: string; items: CashOpenItem[]; dueCents: number; received: { count: number; cents: number; pix: boolean } };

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
    const day = days.get(c.routeDay) ?? { day: c.routeDay, items: [], dueCents: 0, received: { count: 0, cents: 0, pix: false } };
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
    // Pix só quando todas as quitadas do dia vieram por Pix; a primeira quitada decide o ponto de partida.
    day.received.pix = (day.received.count === 1 || day.received.pix) && c.receivedVia === 'pix';
  }
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
}

export function cashDaySelection(day: CashOpenDay, selected: ReadonlySet<string>): 'none' | 'some' | 'all' {
  const marked = day.items.filter(i => selected.has(i.stopKey)).length;
  return marked === 0 ? 'none' : marked === day.items.length ? 'all' : 'some';
}

const isMarked = (stopKeys: ReadonlySet<string> | 'all', stopKey: string) => stopKeys === 'all' || stopKeys.has(stopKey);

// Digitação do valor recebido, em reais. Com vírgula, os pontos são milhar e a vírgula é o decimal; sem vírgula, um ".d" ou
// ".dd" no fim é o decimal e os outros pontos são milhar. Milhar só em grupos de 3 ("13.50,00" não vale). Vazio, zero,
// negativo, letras, mais de 2 casas ou acima do teto viram null.
const WHOLE = /^(\d+|\d{1,3}(\.\d{3})+)$/;
export function cashParseCents(text: string): number | null {
  const raw = text.trim().replace(/^R\$/i, '').trim();
  let whole: string;
  let fraction = '';
  if (raw.includes(',')) {
    const parts = raw.split(',');
    // Vírgula no fim ("86,") é a pessoa ainda digitando: vale como inteiro, sem piscar "Valor inválido".
    if (parts.length !== 2 || !/^\d{0,2}$/.test(parts[1])) return null;
    [whole, fraction] = parts;
  } else {
    const m = /^(.+)\.(\d{1,2})$/.exec(raw);
    // Com milhar na parte inteira, o decimal precisa de 2 dígitos ("1.350.5" é inválido).
    if (m && WHOLE.test(m[1]) && (!m[1].includes('.') || m[2].length === 2)) [, whole, fraction] = m;
    else whole = raw;
  }
  if (!WHOLE.test(whole)) return null;
  const cents = Number(whole.replace(/\./g, '')) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 && cents <= CASH_MAX_CENTS ? cents : null;
}

// 13190 -> '131,90'; 123456 -> '1.234,56' (sem R$, para o campo de digitação).
export function cashInputText(cents: number): string {
  const whole = Math.trunc(cents / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return whole + ',' + String(cents % 100).padStart(2, '0');
}

// O que a tela guarda de cada entrega marcada enquanto a pessoa digita.
export type CashDraft = { text: string; method: CashMethod; rest: CashRest | null };
export type CashDraftLine = {
  item: CashOpenItem;
  cents: number | null;
  method: CashMethod;
  rest: CashRest | null;
  problem: 'invalid' | 'rest' | null;
  tooHigh: boolean;
};

// Aplica uma mudança ao rascunho de uma entrega (sem rascunho, parte do padrão de cashDraftLines). Ao editar o valor, se ele
// é válido e cobre a entrega, a escolha do resto é zerada: senão "Fica em aberto"/"Não cobrar" voltaria já marcado quando o
// valor baixasse de novo, e a pessoa confirmaria sem ter escolhido. Texto inválido no meio da digitação mantém a escolha.
export function cashPatchDraft(drafts: Readonly<Record<string, CashDraft>>, item: CashOpenItem, change: Partial<CashDraft>): Record<string, CashDraft> {
  const base = drafts[item.stopKey] ?? { text: cashInputText(item.dueCents), method: 'dinheiro' as const, rest: null };
  const next: CashDraft = { ...base, ...change };
  if (change.text !== undefined && change.rest === undefined) {
    const cents = cashParseCents(change.text);
    if (cents !== null && cents >= item.dueCents) next.rest = null;
  }
  return { ...drafts, [item.stopKey]: next };
}

// Uma linha por entrega marcada, na ordem dos dias. Sem rascunho vale o valor da entrega em dinheiro. A escolha do resto
// só vale quando veio a menos: se o valor subiu depois, a escolha antiga é ignorada (sem erro).
export function cashDraftLines(days: readonly CashOpenDay[], stopKeys: ReadonlySet<string> | 'all', drafts: Readonly<Record<string, CashDraft>>): CashDraftLine[] {
  return days.flatMap(d => d.items.filter(i => isMarked(stopKeys, i.stopKey)).map((item): CashDraftLine => {
    const draft = drafts[item.stopKey] ?? { text: cashInputText(item.dueCents), method: 'dinheiro', rest: null };
    const cents = cashParseCents(draft.text);
    const short = cents !== null && cents < item.dueCents;
    const rest = short ? draft.rest : null;
    const problem = cents === null ? 'invalid' : short && rest === null ? 'rest' : null;
    return { item, cents, method: draft.method, rest, problem, tooHigh: cents !== null && cents > item.dueCents * 2 };
  }));
}

// Totais do quadro da janela. As somas contam só as linhas com valor; dueCents soma todas.
export function cashDraftTotals(lines: readonly CashDraftLine[]) {
  const totals = { dueCents: 0, cashCents: 0, pixCents: 0, totalCents: 0, extraCents: 0, openRestCents: 0, waivedCents: 0, ready: false };
  for (const line of lines) {
    totals.dueCents += line.item.dueCents;
    if (line.cents === null) continue;
    totals.totalCents += line.cents;
    if (line.method === 'pix') totals.pixCents += line.cents;
    else totals.cashCents += line.cents;
    const diff = line.cents - line.item.dueCents;
    if (diff > 0) totals.extraCents += diff;
    else if (diff < 0 && line.rest === 'open') totals.openRestCents += -diff;
    else if (diff < 0 && line.rest === 'waive') totals.waivedCents += -diff;
  }
  totals.ready = lines.length > 0 && lines.every(l => l.problem === null);
  return totals;
}

// O que o recebimento manda: só as linhas sem problema; rest só quando veio a menos.
export function cashDraftItems(lines: readonly CashDraftLine[]): CashReceiveItem[] {
  return lines.flatMap((line): CashReceiveItem[] => {
    if (line.problem !== null || line.cents === null) return [];
    const base = { stopKey: line.item.stopKey, dueCents: line.item.dueCents, cents: line.cents, method: line.method };
    return [line.cents < line.item.dueCents && line.rest ? { ...base, rest: line.rest } : base];
  });
}

// O que continua em aberto depois de receber as marcadas; `days` em ordem crescente. Entrega recebida a menos com resto
// "em aberto" continua em aberto pelo que faltou, no dia dela.
export function cashRemainingAfter(days: readonly CashOpenDay[], stopKeys: ReadonlySet<string> | 'all', lines: readonly CashDraftLine[] = []): { count: number; cents: number; days: string[] } {
  let count = 0;
  let cents = 0;
  const left = new Set<string>();
  const openRest = new Map(lines.filter(l => l.rest === 'open' && l.cents !== null).map(l => [l.item.stopKey, l.item.dueCents - (l.cents as number)]));
  for (const d of days) {
    for (const i of d.items) {
      const rest = isMarked(stopKeys, i.stopKey) ? openRest.get(i.stopKey) : i.dueCents;
      if (!rest || rest <= 0) continue;
      count += 1;
      cents += rest;
      left.add(d.day);
    }
  }
  return { count, cents, days: [...left].sort() };
}
