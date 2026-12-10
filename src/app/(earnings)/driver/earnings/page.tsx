'use client';
import { Suspense } from 'react';
import { DriverEarningsHome } from '@/components/earnings/driver/driver-earnings-home';
import { LegacyDriverStatement } from '@/components/earnings/legacy-driver-statement';
import { driverEarningsHomeEnabled } from '@/lib/earnings/client';

export default function DriverEarningsPage() {
  if (driverEarningsHomeEnabled) return <Suspense><DriverEarningsHome /></Suspense>;
  return <LegacyDriverStatement />;
}
