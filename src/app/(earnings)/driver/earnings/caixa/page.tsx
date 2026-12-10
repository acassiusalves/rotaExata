'use client';
import NextLink from 'next/link';
import { CashView } from '@/components/earnings/driver/cash-view';
import { earningsErrorText, useDriverCash } from '@/components/earnings/driver/use-driver-earnings';
import { BackLink, ScreenMessage, type LinkLike } from '@/components/earnings/driver/earnings-ui';

const Link: LinkLike = props => <NextLink {...props} />;

export default function DriverCashPage() {
  if (process.env.NEXT_PUBLIC_ROTA_CASH_ENABLED !== 'true') return <div className="space-y-4 p-4">
    <BackLink href="/driver/earnings" label="Meus ganhos" Link={Link} />
    <ScreenMessage title="Esta tela ainda não está disponível." />
  </div>;
  return <CashScreen />;
}

function CashScreen() {
  const cash = useDriverCash();
  return <div className="space-y-4 p-4">
    <BackLink href="/driver/earnings" label="Meus ganhos" Link={Link} />
    {cash.data ? <CashView cash={cash.data} />
      : cash.error ? <ScreenMessage title={earningsErrorText(cash.error)} retry={cash.refresh} />
        : <p role="status" className="text-sm text-muted-foreground">Carregando…</p>}
  </div>;
}
