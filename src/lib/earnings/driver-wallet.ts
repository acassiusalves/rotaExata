// Contas do saldo do entregador: "A receber", "Recebido no mês" e a lista de pagamentos por mês.
import type { WeeklyDriverWeek } from './weekly-contract.ts';
import { routeDayFromInstant } from './weekly.ts';

export type DriverWalletAdvance = { id: string; weekStart: string; paidOn: string; cents: number };
export type DriverWallet = { today: string; weeks: WeeklyDriverWeek[]; advances: DriverWalletAdvance[] };
export type WeekPaymentState = 'review' | 'awaiting' | 'paid' | 'nothing' | 'negative';

export function weekPaymentState(week: Pick<WeeklyDriverWeek, 'status' | 'balanceCents' | 'payout'>): WeekPaymentState {
  if (week.status === 'draft') return 'review';
  if (week.payout) return 'paid';
  if (week.balanceCents > 0) return 'awaiting';
  if (week.balanceCents < 0) return 'negative';
  return 'nothing';
}

// Saldo negativo não abate o que há a receber.
export function toReceive(wallet: DriverWallet): { cents: number; weeks: WeeklyDriverWeek[] } {
  const weeks = wallet.weeks.filter(week => weekPaymentState(week) === 'awaiting');
  return { cents: weeks.reduce((sum, week) => sum + week.balanceCents, 0), weeks };
}

export function receivedInMonth(wallet: DriverWallet, month: string = wallet.today.slice(0, 7)): { cents: number; weeks: number; advances: number } {
  const paid = wallet.weeks.filter(week => week.payout && week.payout.paidOn.slice(0, 7) === month);
  const advances = wallet.advances.filter(advance => advance.paidOn.slice(0, 7) === month);
  const cents = paid.reduce((sum, week) => sum + (week.payout?.cents ?? 0), 0) + advances.reduce((sum, advance) => sum + advance.cents, 0);
  return { cents, weeks: paid.length, advances: advances.length };
}

export type WalletItem =
  | { kind: 'week'; week: WeeklyDriverWeek; state: WeekPaymentState; date: string; cents: number }
  | { kind: 'advance'; advance: DriverWalletAdvance; date: string; cents: number };

export function paymentsByMonth(wallet: DriverWallet): { month: string; items: WalletItem[] }[] {
  const items: WalletItem[] = [];
  for (const week of wallet.weeks) {
    const state = weekPaymentState(week);
    if (state === 'review') continue;
    if (state === 'paid' && week.payout) items.push({ kind: 'week', week, state, date: week.payout.paidOn, cents: week.payout.cents });
    else items.push({ kind: 'week', week, state, date: week.closedAt ? routeDayFromInstant(week.closedAt) : week.weekStart, cents: week.balanceCents });
  }
  for (const advance of wallet.advances) items.push({ kind: 'advance', advance, date: advance.paidOn, cents: advance.cents });
  // Array.prototype.sort é estável: empates mantêm a ordem de entrada.
  items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const months: { month: string; items: WalletItem[] }[] = [];
  for (const item of items) {
    const month = item.date.slice(0, 7);
    const last = months[months.length - 1];
    if (last && last.month === month) last.items.push(item);
    else months.push({ month, items: [item] });
  }
  return months;
}
