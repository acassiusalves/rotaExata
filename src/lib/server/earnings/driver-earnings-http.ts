import { ASSIST_HEADER } from '@/lib/driver/assist-policy';
import { requireEarningsActor, type EarningsActor } from '@/lib/server/earnings/actor';
import { actorRpc } from '@/lib/server/earnings/store';
import { weeklyClosingEnabled } from '@/lib/server/earnings/weekly-firestore';
import type { WeeklyDriverHttp } from '@/lib/server/earnings/weekly-http';
import { driverAssistAuthority } from '@/lib/server/staff/driver-assist-authority';

const rpcOf = (actor: EarningsActor) => <T>(name: string, body: Record<string, unknown>) => actorRpc<T>(actor, name, body);

// Dependências reais das rotas de ganhos do entregador (extrato semanal e pagamentos).
// No modo operador (cabeçalho do acesso), o operador lê pelo caminho do financeiro ('payment:read') e
// nunca com a sessão do entregador: o banco confere de novo o acesso e o papel.
export const driverWeeklyHttp: WeeklyDriverHttp<EarningsActor> = {
  enabled: weeklyClosingEnabled,
  actor: request => requireEarningsActor(request, 'statement'),
  rpc: rpcOf,
  assist: async request => {
    if (!request.headers.get(ASSIST_HEADER)) return null;
    const { sourceUid } = await driverAssistAuthority(request);
    const actor = await requireEarningsActor(request, 'payment:read');
    return { rpc: rpcOf(actor), sourceUid };
  },
};
