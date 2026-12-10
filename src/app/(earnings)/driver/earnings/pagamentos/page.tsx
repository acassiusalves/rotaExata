'use client';
import NextLink from 'next/link';
import { earningsErrorText, useDriverWallet } from '@/components/earnings/driver/use-driver-earnings';
import { BackLink, ScreenMessage, type LinkLike } from '@/components/earnings/driver/earnings-ui';
import { PaymentsView } from '@/components/earnings/driver/payments-view';
import { driverEarningsHomeEnabled } from '@/lib/earnings/client';

const Link: LinkLike = props => <NextLink {...props} />;

export default function DriverPaymentsPage() {
  if (!driverEarningsHomeEnabled) return <div className="space-y-4 p-4">
    <BackLink href="/driver/earnings" label="Meus ganhos" Link={Link} />
    <ScreenMessage title="Esta tela ainda não está disponível." />
  </div>;
  return <PaymentsScreen />;
}

function PaymentsScreen() {
  const wallet = useDriverWallet();
  return <div className="space-y-4 p-4">
    <BackLink href="/driver/earnings" label="Meus ganhos" Link={Link} />
    {wallet.data ? <PaymentsView wallet={wallet.data} Link={Link} />
      : wallet.error ? <ScreenMessage title={earningsErrorText(wallet.error)} retry={wallet.refresh} />
        : <p role="status" className="text-sm text-muted-foreground">Carregando…</p>}
  </div>;
}
