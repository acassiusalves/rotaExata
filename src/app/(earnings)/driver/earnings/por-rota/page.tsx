'use client';
import NextLink from 'next/link';
import { LegacyDriverStatement } from '@/components/earnings/legacy-driver-statement';
import type { LinkLike } from '@/components/earnings/driver/earnings-ui';
import { BackLink,DriverOnlyNotice,ScreenMessage } from '@/components/earnings/driver/earnings-ui';
import { useDriverRuntime } from '@/components/driver/driver-runtime';
import { driverEarningsHomeEnabled } from '@/lib/earnings/client';

const Link: LinkLike = props => <NextLink {...props} />;

// A chave vem primeiro: com ela desligada o layout é o EarningsShell, sem o provedor do app do motorista.
export default function DriverEarningsByRoutePage() {
  if (!driverEarningsHomeEnabled) return <div className="p-4"><ScreenMessage title="Esta tela ainda não está disponível."
    back={{ href: '/driver/earnings', label: 'Voltar para Meus ganhos' }} Link={Link} /></div>;
  return <ByRouteScreen />;
}

function ByRouteScreen() {
  const { assist } = useDriverRuntime();
  if (assist) return <div className="p-4"><DriverOnlyNotice Link={Link} /></div>;
  return <div className="space-y-4 p-4">
    <BackLink href="/driver/earnings/pagamentos" label="Pagamentos" Link={Link} />
    <LegacyDriverStatement title="Pagamentos por rota" />
  </div>;
}
