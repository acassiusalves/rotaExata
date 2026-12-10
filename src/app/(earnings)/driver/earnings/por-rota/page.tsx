'use client';
import NextLink from 'next/link';
import { LegacyDriverStatement } from '@/components/earnings/legacy-driver-statement';
import type { LinkLike } from '@/components/earnings/driver/earnings-ui';
import { BackLink,DriverOnlyNotice,ScreenMessage } from '@/components/earnings/driver/earnings-ui';
import { useDriverRuntime } from '@/components/driver/driver-runtime';
import { driverEarningsHomeEnabled } from '@/lib/earnings/client';

const Link: LinkLike = props => <NextLink {...props} />;

export default function DriverEarningsByRoutePage() {
  const { assist } = useDriverRuntime();
  if (!driverEarningsHomeEnabled) return <ScreenMessage title="Esta tela ainda não está disponível."
    back={{ href: '/driver/earnings', label: 'Voltar para Meus ganhos' }} Link={Link} />;
  if (assist) return <DriverOnlyNotice Link={Link} />;
  return <div className="space-y-4 p-4">
    <BackLink href="/driver/earnings/pagamentos" label="Pagamentos" Link={Link} />
    <LegacyDriverStatement />
  </div>;
}
