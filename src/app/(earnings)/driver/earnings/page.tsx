'use client';
import { LegacyDriverStatement } from '@/components/earnings/legacy-driver-statement';
import { driverEarningsHomeEnabled } from '@/lib/earnings/client';

export default function DriverEarningsPage() {
  // Com a chave ligada a tela nova entra na tarefa 4; até lá, um marcador.
  if (driverEarningsHomeEnabled) return <p className="p-4 text-sm text-muted-foreground">Meus ganhos em construção.</p>;
  return <LegacyDriverStatement />;
}
