import { ChevronRight } from 'lucide-react';
import { displayCents } from '@/lib/driver-statement';
import { monthLabel, weekTitle } from '@/lib/earnings/driver-earnings-text';
import { receivedInMonth, toReceive, type DriverWallet } from '@/lib/earnings/driver-wallet';
import type { WeeklyDriverWeek } from '@/lib/earnings/weekly-contract';
import { mondayOf, routeDayFromInstant } from '@/lib/earnings/weekly';
import { PlainLink, type LinkLike } from './earnings-ui';

const ddmm = (date: string) => date.slice(8, 10) + '/' + date.slice(5, 7);

export function WalletCard({ wallet, Link = PlainLink, liveWeek }: { wallet: DriverWallet; Link?: LinkLike; liveWeek?: WeeklyDriverWeek | null }) {
  const receivable = toReceive(wallet);
  const only = receivable.weeks.length === 1 ? receivable.weeks[0] : null;
  const subtitle = only ? weekTitle(only.weekStart) + (only.closedAt ? ' · fechada em ' + ddmm(routeDayFromInstant(only.closedAt)) : '')
    : receivable.weeks.length > 1 ? receivable.weeks.length + ' semanas fechadas' : 'Nada a receber agora';
  const saved = wallet.weeks.find(week => week.status === 'draft' && week.weekStart === mondayOf(wallet.today) && week.grossCents !== null);
  const current = liveWeek && liveWeek.grossCents !== null ? liveWeek : saved;
  const month = wallet.today.slice(0, 7);
  return <section className="rounded-2xl bg-primary p-5 text-white shadow-sm" aria-label="Saldo">
    <p className="text-sm text-white">A receber</p>
    <p className="mt-1 text-4xl font-bold tracking-tight tabular-nums text-white">{displayCents(receivable.cents)}</p>
    <p className="mt-1 text-xs text-white">{subtitle}</p>
    <div className="mt-4 space-y-2 border-t border-white/20 pt-3 text-sm">
      {current && <div className="flex items-center justify-between gap-2">
        <span className="text-white">Semana atual, até agora <span className="ml-1 inline-flex rounded-full bg-white/20 px-2 py-0.5 text-xs font-medium text-white">prévia</span></span>
        <span className="font-semibold tabular-nums text-white">{displayCents(current.grossCents!)}</span>
      </div>}
      <div className="flex items-center justify-between gap-2">
        <span className="text-white">{'Recebido em ' + monthLabel(month, wallet.today).toLowerCase()}</span>
        <span className="font-semibold tabular-nums text-white">{displayCents(receivedInMonth(wallet).cents)}</span>
      </div>
    </div>
    <Link href="/driver/earnings/pagamentos"
      className="mt-4 flex w-full items-center justify-center gap-1 rounded-xl bg-white/15 py-2.5 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
      Ver pagamentos <ChevronRight className="size-4" aria-hidden="true" />
    </Link>
  </section>;
}
