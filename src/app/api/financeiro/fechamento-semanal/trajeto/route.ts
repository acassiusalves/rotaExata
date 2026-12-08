import { requireStaffEarningsActor } from '@/lib/server/staff/finance-authority';
import { weeklyStaffTrace } from '@/lib/server/earnings/weekly-http';
import { weeklyClosingEnabled, weeklyDeps } from '@/lib/server/earnings/weekly-firestore';

export const runtime = 'nodejs';
export const maxDuration = 30;

const http = { enabled: weeklyClosingEnabled, actor: requireStaffEarningsActor, deps: weeklyDeps };

export async function GET(request: Request) {
  return weeklyStaffTrace(request, http);
}
