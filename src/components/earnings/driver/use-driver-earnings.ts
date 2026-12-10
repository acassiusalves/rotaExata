'use client';
import { earningsMessage } from '@/components/earnings/earnings-shell';
import { useDriverResource } from '@/hooks/use-driver-resource';
import type { DriverWallet } from '@/lib/earnings/driver-wallet';
import { driverEarningsMessage } from '@/lib/earnings/driver-earnings-text';
import { currentWeekStart, driverWeekUrl, DRIVER_LIVE_URL } from '@/lib/earnings/driver-live-week';
import type { CashDriverCash } from '@/lib/earnings/cash-contract';
import type { WeeklyDriverPage } from '@/lib/earnings/weekly-contract';

export function earningsErrorText(error: unknown): string {
  return driverEarningsMessage(error, navigator.onLine, earningsMessage);
}

// poll 0: sem intervalo; o hook ainda recarrega ao voltar foco, conexão ou aba.
export function useDriverWallet() {
  return useDriverResource<DriverWallet>('/api/driver/earnings/pagamentos', 0);
}

export function useDriverWeek(week: string | null) {
  return useDriverResource<WeeklyDriverPage>(driverWeekUrl(week, currentWeekStart(Date.now())), 0);
}

export function useDriverLiveWeek() {
  return useDriverResource<WeeklyDriverPage>(DRIVER_LIVE_URL, 0);
}

// Dinheiro das entregas a repassar. Erro (inclusive 404, caixa desligado) só esconde o cartão.
export function useDriverCash() {
  return useDriverResource<CashDriverCash>('/api/driver/earnings/caixa', 0);
}
