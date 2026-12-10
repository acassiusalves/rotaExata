import { ASSIST_HEADER } from '@/lib/driver/assist-policy';
import { requireEarningsActor, type EarningsActor } from '@/lib/server/earnings/actor';
import { driverWeeklyHttpWith } from '@/lib/server/earnings/driver-weekly-http';
import { actorRpc } from '@/lib/server/earnings/store';
import { weeklyClosingEnabled } from '@/lib/server/earnings/weekly-firestore';
import { driverAssistAuthority } from '@/lib/server/staff/driver-assist-authority';

// Dependências reais das rotas de ganhos do entregador (extrato semanal e pagamentos).
// No modo operador (cabeçalho do acesso), o operador lê pelo caminho do financeiro ('payment:read') e
// nunca com a sessão do entregador: o banco confere de novo a sessão e o papel; o acesso ao motorista
// é conferido só aqui (driverAssistAuthority).
export const driverWeeklyHttp = driverWeeklyHttpWith<EarningsActor>({
  enabled: weeklyClosingEnabled,
  assistHeader: ASSIST_HEADER,
  assistAuthority: driverAssistAuthority,
  driverActor: request => requireEarningsActor(request, 'statement'),
  staffActor: request => requireEarningsActor(request, 'payment:read'),
  rpcFor: actor => <T>(name: string, body: Record<string, unknown>) => actorRpc<T>(actor, name, body),
});
