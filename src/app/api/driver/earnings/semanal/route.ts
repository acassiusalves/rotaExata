import { requireEarningsActor, type EarningsActor } from '@/lib/server/earnings/actor';
import { weeklyDriverGet } from '@/lib/server/earnings/weekly-http';
import { weeklyClosingEnabled } from '@/lib/server/earnings/weekly-firestore';
import { actorRpc } from '@/lib/server/earnings/store';

export const runtime = 'nodejs';

const http = {
  enabled: weeklyClosingEnabled,
  actor: (request: Request) => requireEarningsActor(request, 'statement'),
  rpc: (actor: EarningsActor) => <T>(name: string, body: Record<string, unknown>) => actorRpc<T>(actor, name, body),
};

export async function GET(request: Request) {
  return weeklyDriverGet(request, http);
}
