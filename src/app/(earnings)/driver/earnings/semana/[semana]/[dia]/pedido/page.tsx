'use client';
import NextLink from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { BackLink, ScreenMessage, type LinkLike } from '@/components/earnings/driver/earnings-ui';
import { StopDetail } from '@/components/earnings/driver/stop-detail';
import { earningsErrorText, useDriverWeek } from '@/components/earnings/driver/use-driver-earnings';
import { driverEarningsHomeEnabled } from '@/lib/earnings/client';
import { dayLongLabel } from '@/lib/earnings/driver-earnings-text';
import { weekStartSchema } from '@/lib/earnings/weekly-contract';
import { addDays, isRouteDate } from '@/lib/earnings/weekly';

const Link: LinkLike = props => <NextLink {...props} />;
const home = { href: '/driver/earnings', label: 'Voltar para Meus ganhos' };

export default function DriverStopPage() {
  const params = useParams<{ semana: string; dia: string }>();
  const stopKey = useSearchParams().get('parada');
  if (!driverEarningsHomeEnabled) return <div className="p-4"><ScreenMessage title="Esta tela ainda não está disponível." back={home} Link={Link} /></div>;
  const week = weekStartSchema.safeParse(params.semana);
  const valid = week.success && isRouteDate(params.dia) && [0, 1, 2, 3, 4, 5, 6].some(offset => addDays(week.data, offset) === params.dia);
  if (!week.success || !valid || !stopKey || stopKey.length < 3 || stopKey.length > 400) {
    return <div className="p-4"><ScreenMessage title="Não encontramos este pedido nesta semana." back={home} Link={Link} /></div>;
  }
  return <DriverStop weekStart={week.data} date={params.dia} stopKey={stopKey} />;
}

function DriverStop({ weekStart, date, stopKey }: { weekStart: string; date: string; stopKey: string }) {
  const { data: page, error, refresh } = useDriverWeek(weekStart);
  const dayHref = '/driver/earnings/semana/' + weekStart + '/' + date;
  const closing = page?.closing && page.closing.weekStart === weekStart ? page.closing : null;
  const stop = closing?.statement.days.find(item => item.date === date)?.stops.find(item => item.stopKey === stopKey);
  // Em semana aberta o extrato é o da última gravação e as marcas são vivas: só semana fechada confirma o ajuste.
  const adjustedVisit = !!page && closing?.status === 'closed' && page.adjustedVisits.includes(stopKey);
  return <div className="space-y-4 p-4">
    <BackLink href={dayHref} label={dayLongLabel(date)} Link={Link} />
    {page && stop ? <StopDetail stop={stop} rule={page.rule.definition} adjustedVisit={adjustedVisit} />
      : page ? <ScreenMessage title="Não encontramos este pedido nesta semana." back={{ href: dayHref, label: 'Voltar para o dia' }} Link={Link} />
        : error ? <ScreenMessage title={earningsErrorText(error)} retry={refresh} />
          : <p role="status" className="text-sm text-muted-foreground">Carregando…</p>}
  </div>;
}
