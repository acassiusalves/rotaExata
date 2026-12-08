// Leitura das rotas da semana no Firestore e montagem das dependências do fechamento semanal (servidor).
import { Timestamp } from 'firebase-admin/firestore';
import { adminDb, getGoogleMapsApiKey } from '@/lib/firebase/admin';
import { addDays } from '@/lib/earnings/weekly';
import type { EarningsActor } from './actor';
import { measureAddressDistance } from './distance';
import { actorRpc } from './store';
import { EarningsError } from './transport';
import type { WeeklyDeps } from './weekly-closing';
import type { WeeklyRouteDoc } from './weekly-source';

export function weeklyClosingEnabled() {
  return process.env.ROTA_EARNINGS_WEEKLY_ENABLED === 'true';
}

export async function readWeeklyRoutes(weekStart: string): Promise<WeeklyRouteDoc[]> {
  if (!adminDb) throw new EarningsError(503, 'earnings_unavailable');
  // Janela larga (um dia antes e um depois); o dia da rota é decidido em weeklySourceFromRoutes.
  const from = Date.parse(addDays(weekStart, -1) + 'T00:00:00.000Z');
  const to = Date.parse(addDays(weekStart, 8) + 'T00:00:00.000Z');
  const [stamped, textual] = await Promise.all([
    adminDb.collection('routes').where('plannedDate', '>=', Timestamp.fromMillis(from)).where('plannedDate', '<', Timestamp.fromMillis(to)).get(),
    adminDb.collection('routes').where('plannedDate', '>=', weekStart).where('plannedDate', '<=', addDays(weekStart, 6)).get(),
  ]);
  const routes = new Map<string, WeeklyRouteDoc>();
  for (const doc of [...stamped.docs, ...textual.docs]) routes.set(doc.id, { id: doc.id, data: doc.data() });
  return [...routes.values()];
}

export function weeklyDeps(actor: EarningsActor): WeeklyDeps {
  return {
    readRoutes: readWeeklyRoutes,
    rpc: <T>(name: string, body: Record<string, unknown>) => actorRpc<T>(actor, name, body),
    measure: async address => {
      const key = await getGoogleMapsApiKey() || process.env.GMAPS_SERVER_KEY;
      if (!key) throw new EarningsError(503, 'earnings_weekly_maps_paused');
      return measureAddressDistance(address, key);
    },
  };
}
