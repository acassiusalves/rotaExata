import { requireEarningsActor } from '@/lib/server/earnings/actor';
import { weekStartSchema } from '@/lib/earnings/weekly-contract';
import { readDriverWeekly } from '@/lib/server/earnings/weekly-closing';
import { weeklyClosingEnabled } from '@/lib/server/earnings/weekly-firestore';
import { actorRpc, privateJson } from '@/lib/server/earnings/store';
import { EarningsError, earningsErrorResponse } from '@/lib/server/earnings/transport';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    if (!weeklyClosingEnabled()) throw new EarningsError(404, 'earnings_weekly_not_found');
    const actor = await requireEarningsActor(request, 'statement');
    const raw = new URL(request.url).searchParams.get('week');
    const week = raw === null ? null : weekStartSchema.safeParse(raw);
    if (week && !week.success) throw new EarningsError(422, 'earnings_invalid_weekly_request');
    return privateJson(await readDriverWeekly(<T>(name: string, body: Record<string, unknown>) => actorRpc<T>(actor, name, body), week ? week.data : null));
  } catch (error) { return earningsErrorResponse(error); }
}
