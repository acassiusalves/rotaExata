import { requireStaffEarningsActor } from '@/lib/server/staff/finance-authority';
import { weeklyCommandSchema, weekStartSchema } from '@/lib/earnings/weekly-contract';
import { applyWeeklyCommand, readWeeklyWeek } from '@/lib/server/earnings/weekly-closing';
import { weeklyClosingEnabled, weeklyDeps } from '@/lib/server/earnings/weekly-firestore';
import { privateJson } from '@/lib/server/earnings/store';
import { EarningsError, earningsErrorResponse, readJsonBody } from '@/lib/server/earnings/transport';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    if (!weeklyClosingEnabled()) throw new EarningsError(404, 'earnings_weekly_not_found');
    const actor = await requireStaffEarningsActor(request, 'payment:read');
    const week = weekStartSchema.safeParse(new URL(request.url).searchParams.get('week'));
    if (!week.success) throw new EarningsError(422, 'earnings_invalid_weekly_request');
    return privateJson(await readWeeklyWeek(weeklyDeps(actor), week.data));
  } catch (error) { return earningsErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    if (!weeklyClosingEnabled()) throw new EarningsError(404, 'earnings_weekly_not_found');
    const actor = await requireStaffEarningsActor(request, 'payment:write');
    const command = weeklyCommandSchema.safeParse(await readJsonBody(request, 8000));
    if (!command.success) throw new EarningsError(422, 'earnings_invalid_weekly_request');
    return privateJson(await applyWeeklyCommand(weeklyDeps(actor), actor.role, command.data));
  } catch (error) { return earningsErrorResponse(error); }
}
