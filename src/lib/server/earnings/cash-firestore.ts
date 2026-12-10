// Dependências reais das rotas do fechamento de caixa (financeiro e app do entregador).
import { ASSIST_HEADER } from '@/lib/driver/assist-policy';
import { requireStaffEarningsActor } from '@/lib/server/staff/finance-authority';
import { driverAssistAuthority } from '@/lib/server/staff/driver-assist-authority';
import { requireEarningsActor, type EarningsActor } from './actor';
import type { CashDriverDeps, CashLog, CashRpc } from './cash-closing';
import type { CashStaffHttp } from './cash-http';
import { driverWeeklyHttpWith } from './driver-weekly-http';
import { actorParams } from './store';
import { earningsRpc } from './transport';
import { readDriverWeeklyRoutes, readWeeklyRoutes } from './weekly-firestore';

// Mesma chave do menu (Tarefa 5) e do cartão do app (Tarefa 6). Desligada, as rotas respondem 404 antes de autenticar.
export function cashClosingEnabled() {
  return process.env.NEXT_PUBLIC_ROTA_CASH_ENABLED === 'true';
}

// O caixa traduz os códigos de erro do banco ele mesmo (cashError): a RPC vai sem a tradução genérica do semanal.
function cashRpcFor(actor: EarningsActor): CashRpc {
  return <T>(name: string, body: Record<string, unknown>) => earningsRpc<T>(name, { ...body, ...actorParams(actor) });
}

const log: CashLog = (message, detail) => console.error(message, detail);

export const cashStaffHttp: CashStaffHttp<EarningsActor> = {
  enabled: cashClosingEnabled,
  actor: (request, action) => requireStaffEarningsActor(request, action, 'finance:cash'),
  rpc: cashRpcFor,
  deps: actor => ({ scopeId: actor.scopeId, readRoutes: readWeeklyRoutes, log }),
};

// No modo operador (cabeçalho do acesso), o operador lê pelo caminho do financeiro ('payment:read') e nunca com a sessão
// do entregador; o acesso ao motorista é conferido antes (driverAssistAuthority), como em Meus ganhos.
export const driverCashHttp = driverWeeklyHttpWith<EarningsActor>({
  enabled: cashClosingEnabled,
  assistHeader: ASSIST_HEADER,
  assistAuthority: driverAssistAuthority,
  driverActor: request => requireEarningsActor(request, 'statement'),
  staffActor: request => requireEarningsActor(request, 'payment:read'),
  sourceUidOf: actor => actor.sourceUid ?? null,
  rpcFor: cashRpcFor,
});

export const driverCashDeps: CashDriverDeps = {
  readDriverRoutes: readDriverWeeklyRoutes,
  log,
};
