import { driverCashDeps, driverCashHttp } from '@/lib/server/earnings/cash-firestore';
import { cashDriverGet } from '@/lib/server/earnings/cash-http';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  return cashDriverGet(request, driverCashHttp, driverCashDeps);
}
