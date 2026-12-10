'use client';
import { earningsMessage } from '@/components/earnings/earnings-shell';
import { useDriverResource } from '@/hooks/use-driver-resource';
import type { DriverWallet } from '@/lib/earnings/driver-wallet';
import { driverEarningsMessage } from '@/lib/earnings/driver-earnings-text';
import type { WeeklyDriverPage } from '@/lib/earnings/weekly-contract';

export function earningsErrorText(error: unknown): string {
  return driverEarningsMessage(error, navigator.onLine, earningsMessage);
}

// poll 0: sem intervalo; o hook ainda recarrega ao voltar foco, conexão ou aba.
export function useDriverWallet() {
  return useDriverResource<DriverWallet>('/api/driver/earnings/pagamentos', 0);
}

export function useDriverWeek(week: string | null) {
  return useDriverResource<WeeklyDriverPage>('/api/driver/earnings/semanal' + (week ? '?week=' + week : ''), 0);
}
