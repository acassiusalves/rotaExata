// Textos do fechamento de caixa: a tela do financeiro e o app do entregador. Funções puras, sem React nem servidor
// (o node --test importa); datas como texto AAAA-MM-DD (dia da rota em São Paulo), valores em centavos inteiros.
import { displayCents } from '../driver-statement.ts';
import type { CashCollection, CashCredit, CashLedger, CashStaffReceipt } from './cash-contract.ts';
import { weekdayName } from './weekly.ts';

export type CashTone = 'green' | 'amber' | 'gray';

// '2026-12-08' -> '08/12'
export function cashShortDay(day: string): string {
  return day.slice(8, 10) + '/' + day.slice(5, 7);
}

// '2 entregas', '1 entrega'.
export function cashCount(n: number, one: string, many: string): string {
  return n + ' ' + (n === 1 ? one : many);
}

// '2026-12-08' -> 'Terça, 08/12'
export function cashDayLabel(day: string): string {
  return weekdayName(day) + ', ' + cashShortDay(day);
}

// Situação de uma entrega em dinheiro: repassada por inteiro, em parte ou ainda nada.
export function collectionState(c: Pick<CashCollection, 'cents' | 'coveredCents' | 'settledOn'>): { label: string; tone: CashTone } {
  if (c.coveredCents >= c.cents) return { label: c.settledOn ? 'Repassada em ' + cashShortDay(c.settledOn) : 'Repassada', tone: 'green' };
  if (c.coveredCents > 0) return { label: 'Falta ' + displayCents(c.cents - c.coveredCents), tone: 'amber' };
  return { label: 'A repassar', tone: 'gray' };
}

// '6 entregas em dinheiro desde terça, 08/12' ('1 entrega' no singular).
export function pendingSummary(count: number, oldestDay: string | null): string {
  const deliveries = count + (count === 1 ? ' entrega' : ' entregas') + ' em dinheiro';
  return oldestDay ? deliveries + ' desde ' + weekdayName(oldestDay).toLowerCase() + ', ' + cashShortDay(oldestDay) : deliveries;
}

export function driverCashCreditLabel(pendingCents: number): string {
  return 'Você repassou ' + displayCents(Math.abs(pendingCents)) + ' a mais';
}

// Aviso do entregador sem conta vinculada: o dinheiro dele não fica guardado até a conta ser vinculada.
export function cashUnlinkedText(item: { name: string; count: number; cents: number }): string {
  return item.name + ' recebeu ' + displayCents(item.cents) + ' em dinheiro em ' + item.count + (item.count === 1 ? ' entrega' : ' entregas')
    + ', mas não tem conta vinculada.';
}

// Dias entre o dia da rota e hoje (as duas datas em AAAA-MM-DD).
export function cashDaysSince(day: string, today: string): number {
  return Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(day + 'T00:00:00Z')) / 86_400_000);
}

export function cashAgeLabel(days: number): string {
  return days <= 0 ? 'hoje' : days === 1 ? 'há 1 dia' : 'há ' + days + ' dias';
}

const clock = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });

// Hora (HH:MM em São Paulo) de um instante ISO.
export function cashClock(iso: string): string {
  return clock.format(new Date(iso));
}

// Coluna "Confirmado por" da aba Recebidas: "Carla às 18:40" (ou "Carla em 09/12 às 18:40"; sem nome, "Às 18:40").
export function cashReceiptBy(receipt: { receivedOn: string; createdAt: string; createdByName: string | null }): string {
  const who = receipt.createdByName?.trim();
  const day = localDay.format(new Date(receipt.createdAt));
  const when = (day === receipt.receivedOn ? '' : 'em ' + cashShortDay(day) + ' ') + 'às ' + cashClock(receipt.createdAt);
  return who ? who + ' ' + when : when.charAt(0).toUpperCase() + when.slice(1);
}

// "Desfeito por Ana: valor digitado errado." (o ponto final só entra se o motivo não termina com pontuação).
export function cashVoidNote(receipt: Pick<CashStaffReceipt, 'voidedByName' | 'voidReason'>): string {
  const who = receipt.voidedByName?.trim();
  const reason = (receipt.voidReason ?? '').trim();
  return 'Desfeito' + (who ? ' por ' + who : '') + (reason ? ': ' + reason + (/[.!?]$/.test(reason) ? '' : '.') : '.');
}

// Dias sem repetir e em ordem crescente: 'Terça, 08/12', '08/12 e 09/12', '08/12 a 10/12'.
export function cashDaysLabel(days: string[]): string {
  const sorted = [...new Set(days)].sort();
  if (sorted.length === 0) return '';
  if (sorted.length === 1) return cashDayLabel(sorted[0]);
  const first = cashShortDay(sorted[0]);
  const last = cashShortDay(sorted[sorted.length - 1]);
  return sorted.length === 2 ? first + ' e ' + last : first + ' a ' + last;
}

// 'Terça, 08/12 · 2 entregas'
export function cashReceiptItemsText(items: { routeDay: string }[]): string {
  return items.length ? cashDaysLabel(items.map(i => i.routeDay)) + ' · ' + cashCount(items.length, 'entrega', 'entregas') : 'Sem entregas ligadas';
}

// Rótulo da caixa de marcar uma entrega: 'Marcar a entrega P5197'. Sem pedido, o cliente e o horário diferenciam as entregas:
// 'Marcar a entrega sem pedido de Helena Prado às 14:10'.
export function cashItemMarkLabel(item: Pick<CashCollection, 'orderNumber' | 'customerName' | 'deliveredAt'>): string {
  if (item.orderNumber) return 'Marcar a entrega ' + item.orderNumber;
  const who = item.customerName?.trim();
  return 'Marcar a entrega sem pedido' + (who ? ' de ' + who : '') + (item.deliveredAt ? ' às ' + cashClock(item.deliveredAt) : '');
}

// Parte do recebimento que não cobre entrega (recebimento antigo maior que as entregas): 'R$ 5,00 sem entrega ligada'.
export function cashReceiptUnlinkedText(cents: number): string {
  return displayCents(cents) + ' sem entrega ligada';
}

// '2 entregas marcadas · R$ 163,80'
export function cashSelectionText(count: number, cents: number): string {
  return cashCount(count, 'entrega', 'entregas') + (count === 1 ? ' marcada' : ' marcadas') + ' · ' + displayCents(cents);
}

export function cashDayReceivedHint(received: { count: number; cents: number }): string {
  return received.count + (received.count === 1 ? ' entrega deste dia já recebida' : ' entregas deste dia já recebidas') + ' (' + displayCents(received.cents) + ')';
}

export function cashRemainingText(rest: { count: number; cents: number; days: string[] }): string {
  return rest.count
    ? 'Depois deste recebimento fica em aberto: ' + cashDaysLabel(rest.days) + ' · ' + cashCount(rest.count, 'entrega', 'entregas') + ' · ' + displayCents(rest.cents)
    : 'Depois deste recebimento não fica nada em aberto.';
}

export function cashCreditChip(cents: number): string {
  return displayCents(cents) + ' a conferir';
}

export function cashCreditNotice(cents: number): string {
  return displayCents(cents) + ' foram recebidos de entregas que mudaram depois do recebimento. Se o dinheiro voltou para o entregador, desfaça o recebimento em Recebidas.';
}

export function cashCreditLine(credit: CashCredit): string {
  return (credit.orderNumber ? 'Pedido ' + credit.orderNumber : 'Recebimento sem entrega') + ' · recebido em ' + cashShortDay(credit.receivedOn) + ' · ' + displayCents(credit.cents);
}

const unavailable = 'O fechamento de caixa ainda não está disponível.';
// Erros do caixa em português. Os demais (sessão, acesso, serviço fora) ficam com a mensagem geral dos ganhos.
export const cashMessages: Record<string, string> = {
  earnings_cash_pending_changed: 'As entregas em aberto mudaram. Feche a janela e confira de novo.',
  earnings_invalid_cash_date: 'Escolha uma data entre o início do controle e hoje.',
  earnings_cash_request_conflict: 'Este recebimento já foi registrado com outros dados. Feche a janela e abra de novo.',
  earnings_invalid_cash_request: 'Confira as entregas marcadas, a data e a observação.',
  earnings_cash_driver_not_found: 'Este entregador não está mais no caixa. Atualize a tela.',
  earnings_cash_receipt_not_found: 'Este recebimento não existe mais. Atualize a tela.',
  earnings_cash_week_too_large: 'Esta semana tem entregas demais para ler de uma vez. Avise o suporte.',
  earnings_cash_not_found: unavailable,
  earnings_cash_paused: unavailable,
};

export function cashErrorText(error: unknown, fallback: (error: unknown) => string): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && Object.hasOwn(cashMessages, code) ? cashMessages[code] : fallback(error);
}

// Aba Recebidas: o pedido só leva a busca e a página, então o pedido recusado fala da busca (o texto de cashMessages vale
// para o diálogo de recebimento). Os demais códigos seguem cashErrorText.
export function cashListErrorText(error: unknown, fallback: (error: unknown) => string): string {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'earnings_invalid_cash_request' ? 'Confira a busca e tente de novo.' : cashErrorText(error, fallback);
}

// App do entregador: caixa desligado ou pausado (404) tem texto próprio; o resto fica com a mensagem geral dos ganhos.
export function driverCashErrorText(error: unknown, fallback: (error: unknown) => string): string {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  return status === 404 && (code === 'earnings_cash_not_found' || code === 'earnings_cash_paused')
    ? 'O controle de dinheiro ainda não está disponível.' : fallback(error);
}

export type CashDay<T extends CashCollection = CashCollection> = { day: string; items: T[] };

// Entregas por dia da rota, do dia mais novo ao mais antigo; dentro do dia, na ordem em que vieram (a do banco: horário,
// com os sem horário por último, e chave).
export function cashByDay<T extends CashCollection>(collections: readonly T[]): CashDay<T>[] {
  const days = new Map<string, T[]>();
  for (const item of collections) days.set(item.routeDay, [...(days.get(item.routeDay) ?? []), item]);
  return [...days].map(([day, items]) => ({ day, items })).sort((a, b) => b.day.localeCompare(a.day));
}

// R7: o cartão do entregador só aparece com pendente diferente de zero ou movimento nos últimos 60 dias.
// O servidor já devolve só esse período, então basta haver entrega ou recebimento na resposta.
export function cashCardVisible(ledger: Pick<CashLedger, 'pendingCents' | 'openCents' | 'creditCents' | 'collections' | 'receipts'>): boolean {
  return ledger.pendingCents !== 0 || ledger.openCents !== 0 || ledger.creditCents !== 0 || ledger.collections.length > 0 || ledger.receipts.length > 0;
}

// Lista de Recebidas: estados vazios e paginação.
export const cashListTexts = {
  noReceipts: 'Nenhum recebimento ainda.',
  noReceiptsFound: 'Nenhum recebimento desse entregador.',
  previous: 'Anterior',
  next: 'Próxima',
  stale: 'Não foi possível ler as rotas agora. Os valores podem estar desatualizados. Tente atualizar em instantes.',
};

// 'Mostrando 51 a 70 de 70 recebimentos': shown é quantas linhas a página trouxe.
export function cashShowing(page: number, pageSize: number, shown: number, total: number, one: string, many: string): string {
  const first = (page - 1) * pageSize + 1;
  return 'Mostrando ' + first + ' a ' + (first + shown - 1) + ' de ' + cashCount(total, one, many);
}

export function cashPageOf(page: number, pages: number): string {
  return 'Página ' + page + ' de ' + pages;
}
