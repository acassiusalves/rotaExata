// Textos das telas de ganhos do entregador. Funções puras; datas como texto AAAA-MM-DD, sem new Date() local.
import { displayCents } from '../driver-statement.ts';
import { weekPaymentState } from './driver-wallet.ts';
import { weekStartSchema, weeklyPayoutMethodLabel, weeklyStopFacts, type WeeklyDriverPage, type WeeklyDriverWeek, type WeeklyStopFacts } from './weekly-contract.ts';
import { EarningsRequestError } from './session-request.ts';
import { cityList, percent } from './weekly-format.ts';
import type { WeeklyRuleDefinition } from './weekly-rule.ts';
import { addDays, isRouteDate, statementRules, weekdayName, type WeeklyStatement, type WeeklyStopResult } from './weekly.ts';

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const dayNumber = (date: string) => Number(date.slice(8, 10));
const monthName = (date: string) => MONTHS[Number(date.slice(5, 7)) - 1];
const monthShort = (date: string) => monthName(date).slice(0, 3);
const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const ddmm = (date: string) => date.slice(8, 10) + '/' + date.slice(5, 7);

// '2026-11-30' -> '30 nov – 6 dez'
export function weekRangeLabel(weekStart: string): string {
  const end = addDays(weekStart, 6);
  return dayNumber(weekStart) + ' ' + monthShort(weekStart) + ' – ' + dayNumber(end) + ' ' + monthShort(end);
}

// '2026-11-30' -> 'Semana de 30/11 a 06/12'
export function weekTitle(weekStart: string): string {
  return 'Semana de ' + ddmm(weekStart) + ' a ' + ddmm(addDays(weekStart, 6));
}

// '2026-12-03' -> 'Quinta, 3 de dezembro'
export function dayLongLabel(date: string): string {
  return weekdayName(date) + ', ' + dayNumber(date) + ' de ' + monthName(date);
}

// '2026-12-03' -> 'qui, 3 de dez'
export function dayShortLabel(date: string): string {
  return weekdayName(date).slice(0, 3).toLowerCase() + ', ' + dayNumber(date) + ' de ' + monthShort(date);
}

// '2026-12' -> 'Dezembro' no ano de hoje; em outro ano 'Dezembro de 2025'.
export function monthLabel(month: string, today: string): string {
  const name = upperFirst(MONTHS[Number(month.slice(5, 7)) - 1]);
  return month.slice(0, 4) === today.slice(0, 4) ? name : name + ' de ' + month.slice(0, 4);
}

export function weekStateChip(
  week: Pick<WeeklyDriverWeek, 'status' | 'balanceCents' | 'payout'> & { live?: true },
  short = false,
): { label: string; tone: 'amber' | 'green' | 'red' | 'gray' } {
  if (week.live) return { label: short ? 'Prévia' : 'Prévia · semana em andamento', tone: 'gray' };
  switch (weekPaymentState(week)) {
    case 'review': return { label: 'Em conferência', tone: 'gray' };
    case 'awaiting': return { label: short ? 'Aguardando pagamento' : 'Fechada · aguardando pagamento', tone: 'amber' };
    case 'paid': {
      const payout = week.payout!;
      return { label: short ? 'Pago' : 'Paga em ' + ddmm(payout.paidOn) + ' · ' + weeklyPayoutMethodLabel[payout.method], tone: 'green' };
    }
    case 'nothing': return { label: short ? 'Nada a receber' : 'Fechada · nada a receber', tone: 'gray' };
    case 'negative': return { label: short ? 'Saldo negativo' : 'Saldo negativo de ' + displayCents(Math.abs(week.balanceCents)), tone: 'red' };
  }
}

// Os fatos da parada para o entregador: "você" no lugar de "o entregador".
export function driverStopFacts(stop: WeeklyStopResult, adjustedVisit: boolean): WeeklyStopFacts {
  const facts = weeklyStopFacts(stop, null);
  const visit = facts.visit && {
    ...facts.visit,
    source: adjustedVisit ? 'Ajustado pelo financeiro'
      : stop.wentToLocation !== null ? 'Informado por você no app' : 'Você não informou no app',
  };
  const note = stop.payable && stop.feeCents !== null && stop.feeReason === 'manual' ? 'Taxa definida pelo financeiro'
    : facts.fee.note.replace('Sem taxa: o entregador não foi até o local', 'Sem taxa: você não foi até o local');
  return { ...facts, visit, fee: { ...facts.fee, note } };
}

export function driverGoalNote(stop: WeeklyStopResult): string {
  switch (stop.classification) {
    case 'manual_attempt':
    case 'visited_absent':
    case 'visited_refused': return 'Falha com ida ao local: a taxa é paga, mas conta como falha na meta do bônus.';
    case 'delivered': return 'Conta como realizada na meta do bônus.';
    case 'manual_failure':
    case 'failure': return 'Conta como falha na meta do bônus.';
    case 'paid_elsewhere': return stop.status === 'failed' ? 'Conta como falha na meta do bônus.' : 'Não conta de novo na meta: o pedido já conta na outra parada.';
    default: return 'Não conta na meta do bônus.';
  }
}

const kmShort = (meters: number) => (meters / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 });

export function feeExplanation(stop: WeeklyStopResult, rule: WeeklyRuleDefinition): { title: string; hint: string | null } {
  if (!stop.payable) return { title: driverStopFacts(stop, false).fee.note, hint: null };
  switch (stop.feeReason) {
    case 'manual': return { title: 'Taxa definida pelo financeiro', hint: null };
    case 'fixed_city': return { title: 'Taxa fixa de ' + (stop.city ?? ''), hint: null };
    case 'missing_distance': return { title: 'Taxa a confirmar', hint: 'A distância da loja ainda vai ser medida.' };
    case 'city_not_in_policy': return { title: 'Taxa a confirmar', hint: 'A cidade não está na tabela. O financeiro define a taxa.' };
    case 'distance_band': {
      const bands = rule.distanceBands;
      const index = bands.findIndex(band => band.maxMeters === null || (stop.distanceMeters ?? 0) <= band.maxMeters);
      const band = bands[index];
      const previous = index > 0 ? bands[index - 1].maxMeters : null;
      const title = index === 0 && band?.maxMeters != null ? 'Faixa até ' + kmShort(band.maxMeters) + ' km'
        : band?.maxMeters == null ? 'Faixa acima de ' + kmShort(previous ?? 0) + ' km'
          : 'Faixa de ' + kmShort(previous ?? 0) + ' a ' + kmShort(band.maxMeters) + ' km';
      return { title, hint: cityList(rule.distanceCities.map(city => city.name)) + ' pagam pela distância da loja' };
    }
    default: return { title: 'Taxa a confirmar', hint: null };
  }
}

export function bonusGoal(statement: WeeklyStatement, status: 'draft' | 'closed', live = false): {
  percentLabel: string; targetLabel: string; widthPercent: number; met: boolean; message: string;
} {
  const rules = statementRules(statement);
  const { realizedBasisPoints, targetMet, bonusCents } = statement.totals;
  const target = percent(rules.bonusTargetBasisPoints).replace(/,0%$/, '%');
  const message = realizedBasisPoints === null ? 'Sem pedidos nesta semana'
    : targetMet ? (status === 'closed' ? 'Meta batida: bônus de ' + displayCents(bonusCents) : 'Meta batida até agora: o bônus entra no fechamento')
      : live ? 'Meta ainda não batida: o bônus pede ' + target + ' de realizados'
        : 'Meta não batida: o bônus pede ' + target + ' de realizados';
  return {
    percentLabel: percent(realizedBasisPoints),
    targetLabel: target,
    widthPercent: realizedBasisPoints === null ? 0 : Math.max(0, Math.min(100, realizedBasisPoints / 100)),
    met: targetMet,
    message,
  };
}

export const livePendingLabel = 'Pendente';
export const livePendingFee = 'A entregar';
export const livePendingExplanation = 'A taxa entra quando você registrar a entrega';
export const livePendingGoalNote = 'Conta na meta quando você registrar o resultado.';
export const liveBonusNote = 'O bônus é da semana e entra no fechamento.';

// Na prévia, parada aberta que ainda pode pagar: não é "não é pedido" nem cancelada pelo financeiro.
export function livePending(stop: Pick<WeeklyStopResult, 'classification' | 'cancelled'>, live: boolean): boolean {
  return live && stop.classification === 'open' && !stop.cancelled;
}

export const liveWeekNote = 'Prévia da semana em andamento: os valores mudam com as entregas e só valem depois do fechamento.';

export function pendingFeesNote(count: number): string | null {
  return count > 0 ? '+ ' + plural(count, 'pedido', 'pedidos') + ' a confirmar' : null;
}

const clock = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function liveUpdatedLabel(computedAt: string): string {
  return 'Prévia atualizada às ' + clock.format(new Date(computedAt));
}

// Mensagem de erro das telas do entregador. O fallback traduz os demais erros (earningsMessage, que mora num arquivo React).
export function driverEarningsMessage(error: unknown, online: boolean, fallback: (error: unknown) => string): string {
  if (!online) return 'Sem conexão. Confira a internet e tente de novo.';
  if (error instanceof EarningsRequestError) {
    if (error.code === 'assist_expired' || error.code === 'assist_not_found') return 'Acesso encerrado. Abra de novo pelo painel.';
    if (error.status === 404 && error.code === 'earnings_weekly_not_found') return 'Os ganhos por semana ainda não estão disponíveis.';
  }
  return fallback(error);
}

// '1 pedido' / '2 pedidos' (e '0 pedidos'): a forma singular só para exatamente 1.
export function plural(count: number, singular: string, pluralForm: string): string {
  return count + ' ' + (count === 1 ? singular : pluralForm);
}

// Valida semana + dia vindos da URL: segunda-feira válida e o dia dentro dessa semana.
export function validWeekDay(semana: unknown, dia: unknown): { week: string; day: string } | null {
  const week = weekStartSchema.safeParse(semana);
  if (!week.success || typeof dia !== 'string' || !isRouteDate(dia)) return null;
  return [0, 1, 2, 3, 4, 5, 6].some(offset => addDays(week.data, offset) === dia) ? { week: week.data, day: dia } : null;
}

// O que a tela Meus ganhos mostra no lugar do resumo da semana.
export function homeWeekState(page: Pick<WeeklyDriverPage, 'weeks' | 'closing'>): 'shown' | 'none' | 'missing' {
  if (page.weeks.length === 0) return 'none';
  if (!page.closing) return 'missing';
  return page.weeks.some(week => week.weekStart === page.closing!.weekStart) ? 'shown' : 'missing';
}
