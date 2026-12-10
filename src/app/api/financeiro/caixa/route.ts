import { cashStaffHttp } from '@/lib/server/earnings/cash-firestore';
import { cashStaffGet, cashStaffPost } from '@/lib/server/earnings/cash-http';

export const runtime = 'nodejs';
// A visão lê até 10 semanas de rotas no Firestore e a lista de entregas até 14, uma de cada vez.
export const maxDuration = 60;

export async function GET(request: Request) {
  return cashStaffGet(request, cashStaffHttp);
}

export async function POST(request: Request) {
  return cashStaffPost(request, cashStaffHttp);
}
