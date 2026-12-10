import { driverWeeklyHttp } from '@/lib/server/earnings/driver-earnings-http';
import { weeklyDriverWalletGet } from '@/lib/server/earnings/weekly-http';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  return weeklyDriverWalletGet(request, driverWeeklyHttp);
}
