import { displayCents } from '@/lib/driver-statement';
import { addDays, weekdayName, type WeeklyDay } from '@/lib/earnings/weekly';
import { PlainLink, type LinkLike } from './earnings-ui';

export function DayChart({ days, weekStart, selected, Link = PlainLink }: { days: WeeklyDay[]; weekStart: string; selected?: string; Link?: LinkLike }) {
  const bars = Array.from({ length: 7 }, (_, index) => {
    const date = addDays(weekStart, index);
    const total = days.find(day => day.date === date)?.totalCents ?? 0;
    return { date, weekday: weekdayName(date), total };
  });
  const max = Math.max(0, ...bars.map(bar => bar.total));
  return <div className="relative mt-5">
    <div className="absolute inset-x-0 top-0 border-t border-dashed border-muted-foreground/40" />
    <span className="absolute -top-2.5 left-0 bg-background pr-1 text-[11px] tabular-nums text-muted-foreground">{displayCents(max)}</span>
    <div className="flex gap-1 pt-1">
      {bars.map(bar => {
        const height = bar.total > 0 && max > 0 ? Math.max(6, Math.round(bar.total / max * 120)) : 3;
        const isSelected = bar.date === selected;
        return <Link key={bar.date} href={'/driver/earnings/semana/' + weekStart + '/' + bar.date}
          aria-label={bar.weekday + ', ' + displayCents(bar.total)}
          className="flex min-w-0 flex-1 flex-col items-center gap-1.5 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
          <span className="flex h-[120px] w-full items-end justify-center">
            <span className={'w-7 max-w-full rounded-t-md ' + (bar.total > 0 ? (isSelected ? 'bg-primary' : 'bg-primary/70') : 'bg-border')} style={{ height: height + 'px' }} />
          </span>
          <span className={'text-center text-[11px] leading-tight ' + (isSelected ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
            {bar.date.slice(8, 10)}<br />{bar.weekday.slice(0, 3)}
          </span>
        </Link>;
      })}
    </div>
  </div>;
}
