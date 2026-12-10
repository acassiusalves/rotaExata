'use client';
import { useState } from 'react';
import NextLink from 'next/link';
import { useParams } from 'next/navigation';
import { DayView, type DayFilter } from '@/components/earnings/driver/day-view';
import { BackLink, ScreenMessage, type LinkLike } from '@/components/earnings/driver/earnings-ui';
import { earningsErrorText, useDriverWeek } from '@/components/earnings/driver/use-driver-earnings';
import { driverEarningsHomeEnabled } from '@/lib/earnings/client';
import { weekTitle } from '@/lib/earnings/driver-earnings-text';
import { weekStartSchema } from '@/lib/earnings/weekly-contract';
import { addDays, isRouteDate } from '@/lib/earnings/weekly';

const Link: LinkLike = props => <NextLink {...props} />;
const home = { href: '/driver/earnings', label: 'Voltar para Meus ganhos' };

export default function DriverDayPage() {
  const params = useParams<{ semana: string; dia: string }>();
  if (!driverEarningsHomeEnabled) return <div className="p-4"><ScreenMessage title="Esta tela ainda não está disponível." back={home} Link={Link} /></div>;
  const week = weekStartSchema.safeParse(params.semana);
  const valid = week.success && isRouteDate(params.dia) && [0, 1, 2, 3, 4, 5, 6].some(offset => addDays(week.data, offset) === params.dia);
  if (!week.success || !valid) return <div className="p-4"><ScreenMessage title="Não encontramos este dia nesta semana." back={home} Link={Link} /></div>;
  return <DriverDay weekStart={week.data} date={params.dia} />;
}

function DriverDay({ weekStart, date }: { weekStart: string; date: string }) {
  const [filter, setFilter] = useState<DayFilter>('all');
  const { data: page, error, refresh } = useDriverWeek(weekStart);
  const weekHref = '/driver/earnings?semana=' + weekStart;
  const closing = page?.closing && page.closing.weekStart === weekStart ? page.closing : null;
  const day = closing?.statement.days.find(item => item.date === date);
  return <div className="space-y-4 p-4">
    <BackLink href={weekHref} label={weekTitle(weekStart)} Link={Link} />
    {closing && day ? <DayView day={day} weekStart={weekStart} status={closing.status} filter={filter} onFilter={setFilter} Link={Link} />
      : page ? <ScreenMessage title="Não encontramos este dia nesta semana." back={{ href: weekHref, label: 'Voltar para a semana' }} Link={Link} />
        : error ? <ScreenMessage title={earningsErrorText(error)} retry={refresh} />
          : <p role="status" className="text-sm text-muted-foreground">Carregando…</p>}
  </div>;
}
