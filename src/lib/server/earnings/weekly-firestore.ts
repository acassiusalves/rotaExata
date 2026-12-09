// Leitura das rotas da semana no Firestore e montagem das dependências do fechamento semanal (servidor).
import { Timestamp } from 'firebase-admin/firestore';
import { adminDb, getGoogleMapsApiKey } from '@/lib/firebase/admin';
import type { EarningsActor } from './actor';
import { measureAddressDistance, traceRoute } from './distance';
import { actorRpc } from './store';
import { EarningsError } from './transport';
import type { WeeklyDeps } from './weekly-closing';
import { weeklyRouteWindow, type WeeklyRouteDoc } from './weekly-source';

export function weeklyClosingEnabled() {
  return process.env.ROTA_EARNINGS_WEEKLY_ENABLED === 'true';
}

export async function readWeeklyRoutes(weekStart: string): Promise<WeeklyRouteDoc[]> {
  if (!adminDb) throw new EarningsError(503, 'earnings_unavailable');
  // Janela larga, com rotas planejadas até duas semanas antes; o dia de cada parada é decidido em weeklySourceFromRoutes.
  const window = weeklyRouteWindow(weekStart);
  const [stamped, textual] = await Promise.all([
    adminDb.collection('routes').where('plannedDate', '>=', Timestamp.fromMillis(window.fromMs)).where('plannedDate', '<', Timestamp.fromMillis(window.toMs)).get(),
    adminDb.collection('routes').where('plannedDate', '>=', window.fromDay).where('plannedDate', '<=', window.toDay).get(),
  ]);
  const routes = new Map<string, WeeklyRouteDoc>();
  for (const doc of [...stamped.docs, ...textual.docs]) routes.set(doc.id, { id: doc.id, data: doc.data() });
  return [...routes.values()];
}

async function mapsKey() {
  const key = await getGoogleMapsApiKey() || process.env.GMAPS_SERVER_KEY;
  if (!key) throw new EarningsError(503, 'earnings_weekly_maps_paused');
  return key;
}

export function weeklyDeps(actor: EarningsActor): WeeklyDeps {
  return {
    readRoutes: readWeeklyRoutes,
    rpc: <T>(name: string, body: Record<string, unknown>) => actorRpc<T>(actor, name, body),
    measure: async address => measureAddressDistance(address, await mapsKey()),
    trace: async address => traceRoute(address, await mapsKey()),
  };
}
