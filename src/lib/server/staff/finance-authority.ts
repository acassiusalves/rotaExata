import { nativeStaffEnabled } from '../../staff/mode.ts';
import type { StaffOperation } from '../../staff/access.ts';
import { requireEarningsActor,resolveEarningsActor,verifyNativeSession,type EarningsAction } from '../earnings/actor.ts';
import { resolveStaffActor } from './actor.ts';

type StaffEarningsAction=Exclude<EarningsAction,'statement'|'route:operate'>;
type FinanceOperation=Extract<StaffOperation,`finance:${string}`>;

// Página do financeiro que a ação exige. Sem operação explícita: regras pedem finance:rules, o resto finance:payments.
// O caixa usa as ações de pagamento (as que o Supabase conhece) com a própria página (finance:cash).
export function financeOperationOf(action:StaffEarningsAction,operation?:FinanceOperation):FinanceOperation {
  return operation ?? (action.startsWith('rule:')?'finance:rules':'finance:payments');
}

export async function requireStaffEarningsActor(request:Request,action:StaffEarningsAction,operation?:FinanceOperation) {
  if (!nativeStaffEnabled) return requireEarningsActor(request,action);
  const identity=await verifyNativeSession(request);
  await resolveStaffActor(identity,financeOperationOf(action,operation));
  return resolveEarningsActor(identity,action);
}
