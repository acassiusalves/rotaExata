import { ChevronRight, CircleCheck, CircleX } from 'lucide-react';
import { displayCents } from '@/lib/driver-statement';
import { dayLongLabel, liveBonusNote, livePending, livePendingFee, livePendingLabel, liveWeekNote, plural } from '@/lib/earnings/driver-earnings-text';
import { km } from '@/lib/earnings/weekly-format';
import { weeklyStopSituation } from '@/lib/earnings/weekly-contract';
import type { WeeklyDay, WeeklyStopResult } from '@/lib/earnings/weekly';
import { MoneyRow, PlainLink, StateChip, type LinkLike } from './earnings-ui';

export type DayFilter = 'all' | 'delivered' | 'failed';

const tones = { delivered: 'green', failed: 'red', open: 'gray' } as const;

function feeLabel(stop: WeeklyStopResult): { text: string; muted: boolean } {
  if (stop.payable && stop.feeCents !== null) return { text: displayCents(stop.feeCents), muted: false };
  if (stop.payable) return { text: 'A confirmar', muted: true };
  return { text: 'Sem taxa', muted: true };
}

function StopItem({ stop, weekStart, date, live, Link }: { stop: WeeklyStopResult; weekStart: string; date: string; live: boolean; Link: LinkLike }) {
  const base = weeklyStopSituation(stop);
  // Na prévia, parada sem resultado ainda vai ser entregue: o texto vivo fica só aqui, a regra compartilhada não muda.
  const pending = livePending(stop, live);
  const situation = pending ? { ...base, label: livePendingLabel } : base;
  const fee = pending ? { text: livePendingFee, muted: true } : feeLabel(stop);
  const why = situation.outcome === 'failed' && situation.reason
    ? situation.reason + (stop.wentToLocation === true ? ' · foi ao local' : stop.wentToLocation === false ? ' · não foi ao local' : '')
    : situation.detail;
  const place = [stop.neighborhood, stop.city].filter(Boolean).join(', ');
  const href = '/driver/earnings/semana/' + weekStart + '/' + date + '/pedido?parada=' + encodeURIComponent(stop.stopKey);
  return <li>
    <Link href={href} className="flex items-start justify-between gap-3 py-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-foreground">{stop.orderNumber ?? 'Parada ' + stop.sequence}</span>
          <StateChip tone={tones[situation.outcome]} label={situation.label} />
        </span>
        <span className="block text-xs text-muted-foreground">{place}{stop.distanceMeters !== null && ' · ' + km(stop.distanceMeters)}</span>
        {why && <span className="block text-xs text-muted-foreground">{why}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-1 pt-0.5">
        <span className={'font-medium tabular-nums ' + (fee.muted ? 'text-muted-foreground' : 'text-foreground')}>{fee.text}</span>
        <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
      </span>
    </Link>
  </li>;
}

const matches = (filter: DayFilter) => (stop: WeeklyStopResult) => filter === 'all' || (filter === 'delivered' ? stop.status === 'completed' : stop.status === 'failed');

// Número de pedidos do dia: as paradas que a lista do dia mostra. Usado no cabeçalho do dia e na lista "Dias" da semana.
export const dayOrderCount = (day: Pick<WeeklyDay, 'stops'>) => day.stops.length;

// Dia válido da semana sem nenhuma parada (as barras do gráfico levam a todos os 7 dias).
export function EmptyDay({ date }: { date: string }) {
  return <section aria-label="Dia">
    <h1 className="text-sm font-normal text-muted-foreground">{dayLongLabel(date)}</h1>
    <p className="text-4xl font-bold tracking-tight tabular-nums text-foreground">{displayCents(0)}</p>
    <p className="mt-3 text-sm text-muted-foreground">Nenhum pedido neste dia.</p>
  </section>;
}

export function DayView({ day, weekStart, status, filter, onFilter, live = false, Link = PlainLink }: {
  day: WeeklyDay; weekStart: string; status: 'draft' | 'closed'; filter: DayFilter; onFilter: (filter: DayFilter) => void; live?: boolean; Link?: LinkLike;
}) {
  const total = dayOrderCount(day);
  const stops = day.stops.filter(matches(filter));
  const filters = (['all', 'delivered', 'failed'] as const).map(value =>
    [value, { all: 'Todos', delivered: 'Entregues', failed: 'Falhas' }[value], day.stops.filter(matches(value)).length] as const);
  return <section aria-label="Dia">
    <h1 className="text-sm font-normal text-muted-foreground">{dayLongLabel(day.date)}</h1>
    <p className="text-4xl font-bold tracking-tight tabular-nums text-foreground">{displayCents(day.totalCents)}</p>
    <p className="mt-1 text-sm text-muted-foreground">{plural(total, 'pedido', 'pedidos') + ' · rota ' + day.routeCodes.join(', ')}</p>
    {live ? <p className="mt-2 text-xs text-muted-foreground">{liveWeekNote}</p>
      : status === 'draft' && <p className="mt-2 text-xs text-muted-foreground">Semana em conferência: os valores podem mudar até o fechamento.</p>}
    <div className="mt-4 divide-y rounded-2xl border bg-background px-4 text-sm">
      <MoneyRow label="Taxas de entrega" value={displayCents(day.feesCents)} hint={plural(day.paid ?? day.realized, 'pedido com taxa', 'pedidos com taxa')} />
      <MoneyRow label="Ajuda de custo do dia" value={displayCents(day.allowanceCents)} />
      <MoneyRow label="Total do dia" value={displayCents(day.totalCents)} strong />
    </div>
    <p className="mt-2 text-xs text-muted-foreground">{live ? liveBonusNote : 'O bônus é da semana e entra no total semanal.'}</p>
    <div className="mt-4 flex flex-wrap gap-2 text-sm">
      {filters.map(([value, label, count]) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => onFilter(value)}
        className={'inline-flex items-center gap-1 rounded-full border px-3 py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary '
          + (filter === value ? 'bg-foreground font-medium text-background' : 'bg-background')}>
        {filter === value && value === 'delivered' ? <CircleCheck className="size-3.5" aria-hidden="true" /> : filter === value && value === 'failed' ? <CircleX className="size-3.5" aria-hidden="true" /> : null}
        {label + ' ' + count}
      </button>)}
    </div>
    <ul className="mt-3 divide-y rounded-2xl border bg-background px-4 text-sm">
      {stops.map(stop => <StopItem key={stop.stopKey} stop={stop} weekStart={weekStart} date={day.date} live={live} Link={Link} />)}
    </ul>
  </section>;
}
