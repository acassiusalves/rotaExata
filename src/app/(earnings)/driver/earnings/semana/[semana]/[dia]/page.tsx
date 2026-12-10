'use client';
import { useState } from 'react';
import NextLink from 'next/link';
import { useParams } from 'next/navigation';
import { DayView, EmptyDay, type DayFilter } from '@/components/earnings/driver/day-view';
import { BackLink, ScreenMessage, type LinkLike } from '@/components/earnings/driver/earnings-ui';
import { earningsErrorText, useDriverWeek } from '@/components/earnings/driver/use-driver-earnings';
import { driverEarningsHomeEnabled } from '@/lib/earnings/client';
import { validWeekDay, weekTitle } from '@/lib/earnings/driver-earnings-text';

const Link: LinkLike = props => <NextLink {...props} />;
const home = { href: '/driver/earnings', label: 'Voltar para Meus ganhos' };

export default function DriverDayPage() {
  const params = useParams<{ semana: string; dia: string }>();
  if (!driverEarningsHomeEnabled) return <div className="p-4"><ScreenMessage title="Esta tela ainda não está disponível." back={home} Link={Link} /></div>;
  const valid = validWeekDay(params.semana, params.dia);
  if (!valid) return <div className="p-4"><ScreenMessage title="Não encontramos este dia nesta semana." back={home} Link={Link} /></div>;
  return <DriverDay weekStart={valid.week} date={valid.day} />;
}

function DriverDay({ weekStart, date }: { weekStart: string; date: string }) {
  const [filter, setFilter] = useState<DayFilter>('all');
  const { data: page, error, refresh } = useDriverWeek(weekStart);
  const weekHref = '/driver/earnings?semana=' + weekStart;
  const closing = page?.closing && page.closing.weekStart === weekStart ? page.closing : null;
  const day = closing?.statement.days.find(item => item.date === date);
  return <div className="space-y-4 p-4">
    <BackLink href={weekHref} label={weekTitle(weekStart)} Link={Link} />
    {closing && day ? <DayView day={day} weekStart={weekStart} status={closing.status} filter={filter} onFilter={setFilter} live={!!page?.live} Link={Link} />
      : closing ? <EmptyDay date={date} />
      : page ? <ScreenMessage title="Não encontramos este dia nesta semana." back={{ href: weekHref, label: 'Voltar para a semana' }} Link={Link} />
        : error ? <ScreenMessage title={earningsErrorText(error)} retry={refresh} />
          : <p role="status" className="text-sm text-muted-foreground">Carregando…</p>}
  </div>;
}
