'use client';
import NextLink from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { BackLink, ScreenMessage, type LinkLike } from '@/components/earnings/driver/earnings-ui';
import { StopDetail } from '@/components/earnings/driver/stop-detail';
import { earningsErrorText, useDriverWeek } from '@/components/earnings/driver/use-driver-earnings';
import { driverEarningsHomeEnabled } from '@/lib/earnings/client';
import { dayLongLabel, validWeekDay } from '@/lib/earnings/driver-earnings-text';

const Link: LinkLike = props => <NextLink {...props} />;
const home = { href: '/driver/earnings', label: 'Voltar para Meus ganhos' };

export default function DriverStopPage() {
  const params = useParams<{ semana: string; dia: string }>();
  const stopKey = useSearchParams().get('parada');
  if (!driverEarningsHomeEnabled) return <div className="p-4"><ScreenMessage title="Esta tela ainda não está disponível." back={home} Link={Link} /></div>;
  const valid = validWeekDay(params.semana, params.dia);
  if (!valid) return <div className="p-4"><ScreenMessage title="Não encontramos este pedido nesta semana." back={home} Link={Link} /></div>;
  if (!stopKey || stopKey.length < 3 || stopKey.length > 400) {
    return <div className="p-4"><ScreenMessage title="Não encontramos este pedido nesta semana." Link={Link}
      back={{ href: '/driver/earnings/semana/' + valid.week + '/' + valid.day, label: 'Voltar para o dia' }} /></div>;
  }
  return <DriverStop weekStart={valid.week} date={valid.day} stopKey={stopKey} />;
}

function DriverStop({ weekStart, date, stopKey }: { weekStart: string; date: string; stopKey: string }) {
  const { data: page, error, refresh } = useDriverWeek(weekStart);
  const dayHref = '/driver/earnings/semana/' + weekStart + '/' + date;
  const closing = page?.closing && page.closing.weekStart === weekStart ? page.closing : null;
  const stop = closing?.statement.days.find(item => item.date === date)?.stops.find(item => item.stopKey === stopKey);
  // Em semana em conferência o extrato é o da última gravação e as marcas são vivas: só semana fechada ou a prévia confirmam o ajuste.
  const adjustedVisit = !!page && page.adjustedVisits.includes(stopKey) && (closing?.status === 'closed' || !!page.live);
  return <div className="space-y-4 p-4">
    <BackLink href={dayHref} label={dayLongLabel(date)} Link={Link} />
    {page && stop ? <StopDetail stop={stop} rule={page.rule.definition} adjustedVisit={adjustedVisit} live={!!page.live} />
      : page ? <ScreenMessage title="Não encontramos este pedido nesta semana." back={{ href: dayHref, label: 'Voltar para o dia' }} Link={Link} />
        : error ? <ScreenMessage title={earningsErrorText(error)} retry={refresh} />
          : <p role="status" className="text-sm text-muted-foreground">Carregando…</p>}
  </div>;
}
