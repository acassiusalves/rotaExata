import type { ReactNode } from 'react';
import { EarningsShell } from '@/components/earnings/earnings-shell';
import { DriverAppLayout } from '@/components/driver/driver-app-layout';
import { driverEarningsHomeEnabled } from '@/lib/earnings/client';

export default function DriverEarningsLayout({ children }: { children: ReactNode }) {
  return driverEarningsHomeEnabled ? <DriverAppLayout>{children}</DriverAppLayout> : <EarningsShell driver>{children}</EarningsShell>;
}
