import { ChevronRight, CircleCheck, CircleX } from 'lucide-react';
import { displayCents } from '@/lib/driver-statement';
import { dayLongLabel } from '@/lib/earnings/driver-earnings-text';
import { km } from '@/lib/earnings/weekly-format';
import { weeklyOutcomeCounts, weeklyStopSituation } from '@/lib/earnings/weekly-contract';
import type { WeeklyDay, WeeklyStopResult } from '@/lib/earnings/weekly';
import { MoneyRow, PlainLink, StateChip, type LinkLike } from './earnings-ui';

export type DayFilter = 'all' | 'delivered' | 'failed';

const tones = { delivered: 'green', failed: 'red', open: 'gray' } as const;

function feeLabel(stop: WeeklyStopResult): { text: string; muted: boolean } {
  if (stop.payable && stop.feeCents !== null) return { text: displayCents(stop.feeCents), muted: false };
  if (stop.payable) return { text: 'A confirmar', muted: true };
  return { text: 'Sem taxa', muted: true };
}

function StopItem({ stop, weekStart, date, Link }: { stop: WeeklyStopResult; weekStart: string; date: string; Link: LinkLike }) {
  const situation = weeklyStopSituation(stop);
  const fee = feeLabel(stop);
  const why = situation.outcome === 'failed' && situation.reason
    ? situation.reason + (stop.wentToLocation === true ? ' · foi ao local' : stop.wentToLocation === false ? ' · não foi ao local' : '')
    : situation.detail;
  const place = [stop.neighborhood, stop.city].filter(Boolean).join(', ');
  const href = '/driver/earnings/semana/' + weekStart + '/' + date + '/pedido?parada=' + encodeURIComponent(stop.stopKey);
  return <li>
    <Link href={href} className="flex items-start justify-between gap-3 py-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{stop.orderNumber ?? 'Parada ' + stop.sequence}</span>
          <StateChip tone={tones[situation.outcome]} label={situation.label} />
        </span>
        <span className="block text-xs text-muted-foreground">{place}{stop.distanceMeters !== null && ' · ' + km(stop.distanceMeters)}</span>
        {why && <span className="block text-xs text-muted-foreground">{why}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-1 pt-0.5">
        <span className={'font-medium tabular-nums' + (fee.muted ? ' text-muted-foreground' : '')}>{fee.text}</span>
        <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
      </span>
    </Link>
  </li>;
}

export function DayView({ day, weekStart, status, filter, onFilter, Link = PlainLink }: {
  day: WeeklyDay; weekStart: string; status: 'draft' | 'closed'; filter: DayFilter; onFilter: (filter: DayFilter) => void; Link?: LinkLike;
}) {
  const counts = weeklyOutcomeCounts(day.stops);
  const total = counts.delivered + counts.failed + counts.open;
  const stops = day.stops.filter(stop => filter === 'all' || (filter === 'delivered' ? stop.status === 'completed' : stop.status === 'failed'));
  const filters: [DayFilter, string, number][] = [['all', 'Todos', total], ['delivered', 'Entregues', counts.delivered], ['failed', 'Falhas', counts.failed]];
  return <section aria-label="Dia">
    <p className="text-sm text-muted-foreground">{dayLongLabel(day.date)}</p>
    <p className="text-4xl font-bold tracking-tight tabular-nums">{displayCents(day.totalCents)}</p>
    <p className="mt-1 text-sm text-muted-foreground">{total + ' pedidos · rota ' + day.routeCodes.join(', ')}</p>
    {status === 'draft' && <p className="mt-2 text-xs text-muted-foreground">Semana em conferência: os valores podem mudar até o fechamento.</p>}
    <div className="mt-4 divide-y rounded-2xl border bg-background px-4 text-sm">
      <MoneyRow label="Taxas de entrega" value={displayCents(day.feesCents)} hint={day.realized + ' realizados'} />
      <MoneyRow label="Ajuda de custo do dia" value={displayCents(day.allowanceCents)} />
      <MoneyRow label="Total do dia" value={displayCents(day.totalCents)} strong />
    </div>
    <p className="mt-2 text-xs text-muted-foreground">O bônus é da semana e entra no total semanal.</p>
    <div className="mt-4 flex flex-wrap gap-2 text-sm">
      {filters.map(([value, label, count]) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => onFilter(value)}
        className={'inline-flex items-center gap-1 rounded-full border px-3 py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary '
          + (filter === value ? 'bg-foreground font-medium text-background' : 'bg-background')}>
        {filter === value && value === 'delivered' ? <CircleCheck className="size-3.5" aria-hidden="true" /> : filter === value && value === 'failed' ? <CircleX className="size-3.5" aria-hidden="true" /> : null}
        {label + ' ' + count}
      </button>)}
    </div>
    <ul className="mt-3 divide-y rounded-2xl border bg-background px-4 text-sm">
      {stops.map(stop => <StopItem key={stop.stopKey} stop={stop} weekStart={weekStart} date={day.date} Link={Link} />)}
    </ul>
  </section>;
}
