import type { ReactNode } from 'react';
import { DriverAppLayout } from '@/components/driver/driver-app-layout';

export default function DriverLayout({children}:{children:ReactNode}) {
  return <DriverAppLayout>{children}</DriverAppLayout>;
}
