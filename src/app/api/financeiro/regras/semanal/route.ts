import { requireStaffEarningsActor } from '@/lib/server/staff/finance-authority';
import { actorRpc } from '@/lib/server/earnings/store';
import { weeklyClosingEnabled } from '@/lib/server/earnings/weekly-firestore';
import { weeklyRulesGet, weeklyRulesPost } from '@/lib/server/earnings/weekly-rules';
import type { EarningsActor } from '@/lib/server/earnings/actor';

export const runtime = 'nodejs';

const http = {
  enabled: weeklyClosingEnabled,
  actor: requireStaffEarningsActor,
  rpc: (actor: EarningsActor) => <T,>(name: string, body: Record<string, unknown>) => actorRpc<T>(actor, name, body),
};

export async function GET(request: Request) {
  return weeklyRulesGet(request, http);
}

export async function POST(request: Request) {
  return weeklyRulesPost(request, http);
}
