// Textos do fechamento de caixa: a tela do financeiro e o app do entregador. Funções puras, sem React nem servidor
// (o node --test importa); datas como texto AAAA-MM-DD (dia da rota em São Paulo), valores em centavos inteiros.
import { displayCents } from '../driver-statement.ts';
import type { CashCollection, CashLedger, CashStaffReceipt } from './cash-contract.ts';
import type { CashPreset } from './cash-period.ts';
import { weekdayName } from './weekly.ts';

export type CashTone = 'green' | 'amber' | 'gray';

// '2026-12-08' -> '08/12'
export function cashShortDay(day: string): string {
  return day.slice(8, 10) + '/' + day.slice(5, 7);
}

// '2026-12-08' -> '08/12/2026'
export function cashFullDay(day: string): string {
  return cashShortDay(day) + '/' + day.slice(0, 4);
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
  if (c.coveredCents >= c.cents) return { label: c.settledOn ? 'Repassado em ' + cashShortDay(c.settledOn) : 'Repassado', tone: 'green' };
  if (c.coveredCents > 0) return { label: 'Falta ' + displayCents(c.cents - c.coveredCents), tone: 'amber' };
  return { label: 'A repassar', tone: 'gray' };
}

// '6 entregas em dinheiro desde terça, 08/12' ('1 entrega' no singular).
export function pendingSummary(count: number, oldestDay: string | null): string {
  const deliveries = count + (count === 1 ? ' entrega' : ' entregas') + ' em dinheiro';
  return oldestDay ? deliveries + ' desde ' + weekdayName(oldestDay).toLowerCase() + ', ' + cashShortDay(oldestDay) : deliveries;
}

// Pendente negativo: o entregador repassou mais do que deve (uma entrega mudou depois do repasse).
export function cashCreditLabel(pendingCents: number): string {
  return 'Crédito de ' + displayCents(Math.abs(pendingCents));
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

// "Confirmado por Carla às 18:40" (ou "em 09/12 às 18:40" quando foi registrado em outro dia que o do recebimento).
export function cashReceiptStamp(receipt: { receivedOn: string; createdAt: string; createdByName: string | null }): string {
  const who = receipt.createdByName?.trim();
  const day = localDay.format(new Date(receipt.createdAt));
  return 'Confirmado' + (who ? ' por ' + who : '') + (day === receipt.receivedOn ? '' : ' em ' + cashShortDay(day)) + ' às ' + cashClock(receipt.createdAt);
}

// Coluna "Confirmado por" da aba Recebimentos: "Carla às 18:40" (ou "Carla em 09/12 às 18:40"; sem nome, "Às 18:40").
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

// Resumo ao vivo do diálogo "Confirmar recebimento". As entregas vêm na ordem do abatimento (a do banco): o valor quita da
// mais antiga para a mais nova. "Até DD/MM" só vale para o último dia com todas as entregas em aberto quitadas; quando o valor
// para no meio de um dia, o resumo diz "e parte de DD/MM". Null quando não há o que resumir (valor zero, acima do pendente
// ou nada a repassar).
export function receiveSummary(
  collections: readonly Pick<CashCollection, 'routeDay' | 'cents' | 'coveredCents'>[], pendingCents: number, cents: number,
): { settled: string; remaining: string; full: boolean } | null {
  const open = collections.filter(c => c.coveredCents < c.cents);
  if (!open.length || cents <= 0 || cents > pendingCents) return null;
  const remaining = 'Fica a repassar: ' + displayCents(pendingCents - cents) + '.';
  const due = (c: (typeof open)[number]) => c.cents - c.coveredCents;
  // Quantas entregas em aberto o valor quita por inteiro (sempre as primeiras) e quanto sobra para a seguinte.
  let left = cents;
  let paid = 0;
  while (paid < open.length && left >= due(open[paid])) { left -= due(open[paid]); paid += 1; }
  if (cents === pendingCents || paid === open.length) {
    const first = cashShortDay(open[0].routeDay);
    const last = cashShortDay(open[open.length - 1].routeDay);
    const settled = open.length === 1 ? 'Quita a entrega de ' + first + '.'
      : 'Quita as ' + open.length + ' entregas de ' + (first === last ? first : first + ' a ' + last) + '.';
    return { settled, remaining, full: true };
  }
  const stopDay = open[paid].routeDay;
  const before = open.slice(0, paid).filter(c => c.routeDay < stopDay);
  const lastDay = before.length ? before[before.length - 1].routeDay : null;
  // O dia em que o valor para fica em parte quitado quando sobra valor para a entrega seguinte ou quando outra entrega dele já foi quitada.
  const partDay = left > 0 || open.slice(0, paid).some(c => c.routeDay === stopDay);
  const part = (open.filter(c => c.routeDay === stopDay).length === 1 ? 'parte da entrega de ' : 'parte das entregas de ') + cashShortDay(stopDay);
  const settled = lastDay
    ? 'Quita as entregas até ' + cashShortDay(lastDay) + (partDay ? ' e parte de ' + cashShortDay(stopDay) : '') + '.'
    : 'Quita ' + part + '.';
  return { settled, remaining, full: false };
}

const unavailable = 'O fechamento de caixa ainda não está disponível.';
// Erros do caixa em português. Os demais (sessão, acesso, serviço fora) ficam com a mensagem geral dos ganhos.
export const cashMessages: Record<string, string> = {
  earnings_cash_pending_changed: 'O valor a repassar mudou. Atualize a tela e confira de novo.',
  earnings_cash_amount_too_high: 'O valor é maior que o que falta repassar.',
  earnings_invalid_cash_date: 'Escolha uma data entre o início do controle e hoje.',
  earnings_cash_request_conflict: 'Este recebimento já foi registrado com outros dados. Feche a janela e abra de novo.',
  earnings_invalid_cash_request: 'Confira o valor, a data e a observação.',
  earnings_cash_driver_not_found: 'Este entregador não está mais no caixa. Atualize a tela.',
  earnings_cash_receipt_not_found: 'Este recebimento não existe mais. Atualize a tela.',
  earnings_cash_week_too_large: 'Esta semana tem entregas demais para ler de uma vez. Avise o suporte.',
  earnings_cash_period_too_long: 'Escolha um período de até 93 dias.',
  earnings_cash_not_found: unavailable,
  earnings_cash_paused: unavailable,
};

export function cashErrorText(error: unknown, fallback: (error: unknown) => string): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && Object.hasOwn(cashMessages, code) ? cashMessages[code] : fallback(error);
}

// Abas Entregas e Recebimentos: o pedido só leva filtros, então o pedido recusado fala dos filtros (o texto de
// cashMessages vale para o diálogo de recebimento). Os demais códigos seguem cashErrorText.
export function cashListErrorText(error: unknown, fallback: (error: unknown) => string): string {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'earnings_invalid_cash_request' ? 'Confira os filtros e tente de novo.' : cashErrorText(error, fallback);
}

// App do entregador: caixa desligado ou pausado (404) tem texto próprio; o resto fica com a mensagem geral dos ganhos.
export function driverCashErrorText(error: unknown, fallback: (error: unknown) => string): string {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  return status === 404 && (code === 'earnings_cash_not_found' || code === 'earnings_cash_paused')
    ? 'O controle de dinheiro ainda não está disponível.' : fallback(error);
}

export type CashDay<T extends CashCollection = CashCollection> = { day: string; items: T[] };

// Entregas por dia da rota, do dia mais novo ao mais antigo; dentro do dia, na ordem do abatimento (a do banco) ou da lista.
export function cashByDay<T extends CashCollection>(collections: readonly T[]): CashDay<T>[] {
  const days = new Map<string, T[]>();
  for (const item of collections) days.set(item.routeDay, [...(days.get(item.routeDay) ?? []), item]);
  return [...days].map(([day, items]) => ({ day, items })).sort((a, b) => b.day.localeCompare(a.day));
}

// R7: o cartão do entregador só aparece com pendente diferente de zero ou movimento nos últimos 60 dias.
// O servidor já devolve só esse período, então basta haver entrega ou recebimento na resposta.
export function cashCardVisible(ledger: Pick<CashLedger, 'pendingCents' | 'collections' | 'receipts'>): boolean {
  return ledger.pendingCents !== 0 || ledger.collections.length > 0 || ledger.receipts.length > 0;
}

// Abas Entregas e Recebimentos: período, paginação e estados vazios.
export const cashPresetLabels: Record<CashPreset | 'custom', string> = {
  hoje: 'Hoje', semana: 'Esta semana', 'semana-passada': 'Semana passada', mes: 'Este mês', 'mes-passado': 'Mês passado', custom: 'Personalizado',
};

export const cashPeriodProblems: Record<'missing' | 'order' | 'too_long', string> = {
  missing: 'Escolha as duas datas.',
  order: 'Escolha uma data inicial antes da final.',
  too_long: 'Escolha um período de até 93 dias.',
};

export const cashListTexts = {
  noDeliveries: 'Nenhuma entrega neste período.',
  noReceipts: 'Nenhum recebimento neste período.',
  previous: 'Anterior',
  next: 'Próxima',
  stale: 'Não foi possível ler as rotas agora. Os valores podem estar desatualizados. Tente atualizar em instantes.',
};

// Cartão "Em aberto no período": '7 entregas, 1 com parte repassada' ('1 entrega' no singular; sem a segunda parte quando
// nenhuma tem parte repassada). Explica por que em aberto + repassado não dá o total: as entregas com "Falta R$ X" já têm
// parte repassada, que entra no total mas não nos outros dois cartões.
export function cashOpenHint(open: number, partial: number): string {
  if (!open) return 'Nenhuma entrega em aberto';
  return cashCount(open, 'entrega', 'entregas') + (partial ? ', ' + partial + ' com parte repassada' : '');
}

// 'O controle começa em 07/12/2026.'
export function cashStartNotice(startDay: string): string {
  return 'O controle começa em ' + cashFullDay(startDay) + '.';
}

// '07/12 a 10/12' (ou só '10/12' quando o período é um dia).
export function cashRangeLabel(range: { from: string; to: string }): string {
  return range.from === range.to ? cashShortDay(range.from) : cashShortDay(range.from) + ' a ' + cashShortDay(range.to);
}

// 'Mostrando 51 a 70 de 70 recebimentos': shown é quantas linhas a página trouxe.
export function cashShowing(page: number, pageSize: number, shown: number, total: number, one: string, many: string): string {
  const first = (page - 1) * pageSize + 1;
  return 'Mostrando ' + first + ' a ' + (first + shown - 1) + ' de ' + cashCount(total, one, many);
}

export function cashPageOf(page: number, pages: number): string {
  return 'Página ' + page + ' de ' + pages;
}
