import { ChevronDown, ChevronLeft, ChevronRight, CircleCheck } from 'lucide-react';
import { displayCents } from '@/lib/driver-statement';
import { bonusGoal, liveUpdatedLabel, liveWeekNote, pendingFeesNote, plural, weekRangeLabel, weekStateChip } from '@/lib/earnings/driver-earnings-text';
import type { WeeklyDriverPage, WeeklyDriverWeek } from '@/lib/earnings/weekly-contract';
import { statementRules } from '@/lib/earnings/weekly';
import { DayChart } from './day-chart';
import { dayOrderCount } from './day-view';
import { MoneyRow, PlainLink, StateChip, type LinkLike } from './earnings-ui';

const ddmm = (date: string) => date.slice(8, 10) + '/' + date.slice(5, 7);
const arrowClass = 'flex size-9 items-center justify-center rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-30';

export function WeekSummary({ page, week, Link = PlainLink, onWeek }: { page: WeeklyDriverPage; week: WeeklyDriverWeek; Link?: LinkLike; onWeek: (weekStart: string) => void }) {
  const statement = page.closing?.statement;
  if (!statement) return null;
  const { totals } = statement;
  const index = page.weeks.findIndex(item => item.weekStart === week.weekStart);
  const older = index >= 0 ? page.weeks[index + 1] : undefined;
  const newer = index > 0 ? page.weeks[index - 1] : undefined;
  const chip = weekStateChip(week);
  const live = week.live === true && !!page.live;
  const goal = bonusGoal(statement, week.status, live);
  const pending = pendingFeesNote(totals.pendingFees);
  const rules = statementRules(statement);
  const orders = totals.realized + totals.failures;
  const workedDays = statement.days.filter(day => day.stops.length > 0);
  const stats: [string, number][] = [['Dias trabalhados', totals.daysWorked], ['Pedidos', orders], ['Realizados', totals.realized], ['Falhas', totals.failures]];
  return <section className="rounded-2xl border bg-background p-4" aria-label="Semana">
    <div className="flex items-center justify-between">
      <button type="button" className={arrowClass} aria-label="Semana anterior" disabled={!older} onClick={() => older && onWeek(older.weekStart)}>
        <ChevronLeft className="size-5" aria-hidden="true" />
      </button>
      <label className="relative flex min-w-0 flex-1 items-center justify-center text-sm font-medium text-foreground">
        <span className="sr-only">Escolher semana</span>
        <select className="w-full appearance-none truncate rounded-lg bg-transparent py-1.5 pl-1 pr-5 text-center text-[13px] text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          value={week.weekStart} onChange={event => onWeek(event.target.value)}>
          {page.weeks.map(item => <option key={item.weekStart} value={item.weekStart}>{weekRangeLabel(item.weekStart) + ' · ' + weekStateChip(item, true).label}</option>)}
        </select>
        <ChevronDown className="pointer-events-none absolute right-1 size-4" aria-hidden="true" />
      </label>
      <button type="button" className={arrowClass} aria-label="Próxima semana" disabled={!newer} onClick={() => newer && onWeek(newer.weekStart)}>
        <ChevronRight className="size-5" aria-hidden="true" />
      </button>
    </div>
    <p className="mt-2 text-center text-3xl font-bold tracking-tight tabular-nums text-foreground">{displayCents(totals.grossCents)}</p>
    <p className="mt-1 text-center text-xs text-muted-foreground">Total bruto da semana</p>
    {pending && <p className="mt-1 text-center text-xs text-muted-foreground">{pending}</p>}
    <p className="mt-1 text-center">
      <StateChip tone={chip.tone} label={chip.label} />
    </p>
    {live && <p className="mt-2 text-center text-xs text-muted-foreground">{liveWeekNote + ' ' + liveUpdatedLabel(page.live!.computedAt)}</p>}
    {!live && week.status === 'draft' && <p className="mt-2 text-center text-xs text-muted-foreground">Semana em conferência: os valores podem mudar até o fechamento.</p>}
    <DayChart days={statement.days} weekStart={week.weekStart} Link={Link} />

    <h2 className="mt-6 text-base font-semibold">Estatísticas</h2>
    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
      {stats.map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="text-lg font-semibold tabular-nums text-foreground">{value}</dd></div>)}
    </dl>
    <div className="mt-4 rounded-xl bg-muted p-3">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="font-medium text-foreground">Meta do bônus</span>
        <span className="font-semibold tabular-nums text-foreground">{goal.percentLabel} <span className="font-normal text-muted-foreground">de {goal.targetLabel}</span></span>
      </div>
      <div className="relative mt-2 h-2 rounded-full bg-border">
        <div className="h-2 rounded-full bg-accent" style={{ width: goal.widthPercent + '%' }} />
        <span className="absolute -top-1 h-4 w-0.5 bg-foreground" style={{ left: rules.bonusTargetBasisPoints / 100 + '%' }} />
      </div>
      <p className={'mt-2 flex items-center gap-1 text-xs ' + (goal.met ? 'text-emerald-800' : 'text-muted-foreground')}>
        {goal.met && <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />}{goal.message}
      </p>
    </div>

    <h2 className="mt-6 text-base font-semibold">Detalhamento</h2>
    <div className="mt-1 divide-y">
      <MoneyRow label="Taxas de entrega" value={displayCents(totals.feesCents)} hint={plural(totals.paid ?? totals.realized, 'pedido com taxa', 'pedidos com taxa')} />
      <MoneyRow label="Ajuda de custo" value={displayCents(totals.allowanceCents)} hint={plural(totals.daysWorked, 'dia', 'dias') + ' × ' + displayCents(rules.allowancePerDayCents)} />
      {!live && <MoneyRow label="Bônus de entregas realizadas" value={displayCents(totals.bonusCents)} />}
      <MoneyRow label="Total bruto" value={displayCents(totals.grossCents)} hint={live ? 'Sem o bônus, que entra no fechamento' : undefined} strong />
      {statement.advances.map(advance => <MoneyRow key={advance.id} label="Adiantamento" value={displayCents(advance.cents)} hint={'Pago em ' + ddmm(advance.paidOn)} minus />)}
      <MoneyRow label={totals.balanceCents < 0 ? 'Saldo negativo' : 'Saldo da semana'} value={displayCents(totals.balanceCents)} strong />
    </div>

    <h2 className="mt-6 text-base font-semibold">Dias</h2>
    {workedDays.length === 0 && <p className="mt-2 text-sm text-muted-foreground">Nenhum pedido ainda nesta semana.</p>}
    <ul className="mt-1 divide-y text-sm">
      {workedDays.map(day => <li key={day.date}>
        <Link href={'/driver/earnings/semana/' + week.weekStart + '/' + day.date}
          className="flex items-center justify-between gap-2 py-2.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
          <span className="min-w-0">
            <span className="font-medium text-foreground">{day.weekday + ', ' + ddmm(day.date)}</span>
            <span className="block text-xs text-muted-foreground">{plural(dayOrderCount(day), 'pedido', 'pedidos')}{day.failures > 0 && ' · ' + plural(day.failures, 'falha', 'falhas')}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1"><span className="font-medium tabular-nums text-foreground">{displayCents(day.totalCents)}</span><ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" /></span>
        </Link>
      </li>)}
    </ul>
  </section>;
}
