import { requireStaffEarningsActor } from '@/lib/server/staff/finance-authority';
import { weeklyStaffGet, weeklyStaffPost } from '@/lib/server/earnings/weekly-http';
import { weeklyClosingEnabled, weeklyDeps } from '@/lib/server/earnings/weekly-firestore';

export const runtime = 'nodejs';
export const maxDuration = 60;

const http = { enabled: weeklyClosingEnabled, actor: requireStaffEarningsActor, deps: weeklyDeps };

export async function GET(request: Request) {
  return weeklyStaffGet(request, http);
}

export async function POST(request: Request) {
  return weeklyStaffPost(request, http);
}
