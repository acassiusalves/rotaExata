// Linhas do caixa: dinheiro recebido em cada parada entregue (puro, sem I/O).
import type { WeeklySourceDriver } from './weekly-source.ts';

export type CashSourceRow = {
  sourceUid: string;
  name: string;
  stopKey: string;
  routeId: string;
  routeCode: string | null;
  routeDay: string;
  orderNumber: string | null;
  customerName: string | null;
  deliveredAt: string | null;
  cents: number;
};

// Parada entregue com dinheiro entra mesmo se saiu da rota depois; falha ou aberta nunca entra.
export function cashRowsFromDrivers(drivers: WeeklySourceDriver[]): CashSourceRow[] {
  return drivers.flatMap(driver => driver.stops
    .filter(stop => stop.status === 'completed' && stop.cashCents > 0)
    .map(stop => ({
      sourceUid: driver.sourceUid,
      name: driver.name,
      stopKey: stop.stopKey,
      routeId: stop.routeId,
      routeCode: stop.routeCode,
      routeDay: stop.routeDate,
      orderNumber: stop.orderNumber,
      customerName: stop.customerName,
      deliveredAt: stop.recordedAt,
      cents: stop.cashCents,
    })));
}
