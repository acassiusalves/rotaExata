import { CalendarDays, ChevronRight, HandCoins, Info } from 'lucide-react';
import { displayCents } from '@/lib/driver-statement';
import { monthLabel, plural, weekStateChip, weekTitle } from '@/lib/earnings/driver-earnings-text';
import { paymentsByMonth, receivedInMonth, toReceive, type DriverWallet, type WalletItem } from '@/lib/earnings/driver-wallet';
import { weeklyPayoutMethodLabel } from '@/lib/earnings/weekly-contract';
import { routeDayFromInstant } from '@/lib/earnings/weekly';
import { PlainLink, StateChip, type LinkLike } from './earnings-ui';

const ddmm = (date: string) => date.slice(8, 10) + '/' + date.slice(5, 7);

function receivedCount(weeks: number, advances: number): string {
  const parts = [weeks > 0 && plural(weeks, 'semana', 'semanas'), advances > 0 && plural(advances, 'adiantamento', 'adiantamentos')].filter(Boolean);
  return parts.length ? parts.join(' e ') : 'Nenhum pagamento ainda';
}

function PaymentRow({ item, wallet }: { item: WalletItem; wallet: DriverWallet }) {
  if (item.kind === 'advance') {
    return <Row icon="advance" title="Adiantamento" value={displayCents(item.cents)}
      subtitle={'Pago em ' + ddmm(item.advance.paidOn) + ' · descontado da semana de ' + ddmm(item.advance.weekStart)}
      chip={<StateChip label="Pago" tone="green" />} />;
  }
  const { week } = item;
  const chip = weekStateChip(week, true);
  const closedOn = week.closedAt ? 'Fechada em ' + ddmm(routeDayFromInstant(week.closedAt)) : null;
  let subtitle: string | null = closedOn;
  if (item.state === 'paid' && week.payout) subtitle = 'Pago em ' + ddmm(week.payout.paidOn) + ' · ' + weeklyPayoutMethodLabel[week.payout.method];
  else if (item.state === 'awaiting' && closedOn && week.grossCents !== null) {
    const advanced = wallet.advances.some(advance => advance.weekStart === week.weekStart);
    subtitle = closedOn + ' · total bruto ' + displayCents(week.grossCents) + (advanced ? ' menos adiantamento' : '');
  }
  return <Row icon="week" title={weekTitle(week.weekStart)} subtitle={subtitle} value={displayCents(item.cents)}
    chip={<StateChip label={chip.label} tone={chip.tone} />} />;
}

function Row({ icon, title, subtitle, value, chip }: { icon: 'week' | 'advance'; title: string; subtitle: string | null; value: string; chip: React.ReactNode }) {
  const Icon = icon === 'advance' ? HandCoins : CalendarDays;
  return <li className="flex items-start gap-3 py-3">
    <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-muted"><Icon className="size-4" aria-hidden="true" /></span>
    <span className="min-w-0 flex-1">
      <span className="block font-medium text-foreground">{title}</span>
      {subtitle && <span className="block text-xs text-muted-foreground">{subtitle}</span>}
      <span className="mt-1 block">{chip}</span>
    </span>
    <span className="shrink-0 font-semibold tabular-nums text-foreground">{value}</span>
  </li>;
}

export function PaymentsView({ wallet, Link = PlainLink }: { wallet: DriverWallet; Link?: LinkLike }) {
  const receivable = toReceive(wallet);
  const month = wallet.today.slice(0, 7);
  const received = receivedInMonth(wallet, month);
  const months = paymentsByMonth(wallet);
  return <div className="space-y-4">
    <h1 className="text-xl font-semibold tracking-tight text-foreground">Pagamentos</h1>
    <div className="grid grid-cols-2 gap-3">
      <section className="rounded-2xl border bg-background p-4" aria-label="A receber">
        <p className="text-xs text-muted-foreground">A receber</p>
        <p className="mt-1 text-xl font-bold tabular-nums text-foreground">{displayCents(receivable.cents)}</p>
        <p className="mt-1 text-[11px] text-muted-foreground">{receivable.weeks.length === 0 ? 'Nada a receber' : plural(receivable.weeks.length, 'semana fechada', 'semanas fechadas')}</p>
      </section>
      <section className="rounded-2xl border bg-background p-4" aria-label="Recebido no mês">
        <p className="text-xs text-muted-foreground">{'Recebido em ' + monthLabel(month, wallet.today).toLowerCase()}</p>
        <p className="mt-1 text-xl font-bold tabular-nums text-foreground">{displayCents(received.cents)}</p>
        <p className="mt-1 text-[11px] text-muted-foreground">{receivedCount(received.weeks, received.advances)}</p>
      </section>
    </div>
    <section className="rounded-2xl border bg-background px-4 text-sm" aria-label="Pagamentos por mês">
      {months.map(group => <div key={group.month}>
        <h2 className="pt-4 text-xs font-semibold text-muted-foreground">{monthLabel(group.month, wallet.today)}</h2>
        <ul className="divide-y">
          {group.items.map(item => <PaymentRow key={item.kind === 'advance' ? 'a-' + item.advance.id : 'w-' + item.week.weekStart} item={item} wallet={wallet} />)}
        </ul>
      </div>)}
      <h2 className={'pt-4 text-xs font-semibold text-muted-foreground' + (months.length ? ' mt-1 border-t' : '')}>Até novembro</h2>
      <ul><li>
        <Link href="/driver/earnings/por-rota" className="flex items-center justify-between gap-3 py-3">
          <span><span className="block font-medium text-foreground">Pagamentos por rota</span><span className="block text-xs text-muted-foreground">Sistema anterior, até 22/11</span></span>
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
        </Link>
      </li></ul>
    </section>
    <p className="flex gap-2 text-xs text-muted-foreground"><Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>A semana em andamento entra aqui quando o financeiro fechar. O pagamento aparece no dia em que for registrado.</span></p>
  </div>;
}
