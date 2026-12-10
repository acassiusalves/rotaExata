import { driverLiveDeps, driverWeeklyHttp } from '@/lib/server/earnings/driver-earnings-http';
import { weeklyDriverLiveGet } from '@/lib/server/earnings/weekly-http';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  return weeklyDriverLiveGet(request, driverWeeklyHttp, driverLiveDeps);
}
