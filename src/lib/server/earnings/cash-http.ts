// HTTP das rotas do fechamento de caixa com as dependências injetadas: as rotas do Next só ligam as reais
// (cash-firestore.ts), e os testes cobrem chave desligada, corpo inválido, papel e modo operador com dependências falsas.
import { cashCommandSchema, cashListQuerySchema } from '../../earnings/cash-contract.ts';
import {
  readCashDeliveries, readCashDriverDetail, readCashOverview, readCashReceipts, readDriverCash, receiveCash, voidCashReceipt,
  type CashDriverDeps, type CashRpc, type CashStaffDeps,
} from './cash-closing.ts';
import { privateJson } from './store.ts';
import { EarningsError, earningsErrorResponse, readJsonBody } from './transport.ts';
import type { WeeklyDriverHttp } from './weekly-http.ts';

export const CASH_BODY_LIMIT = 8_000;

export type CashStaffHttp<Actor extends { role: string }> = {
  enabled: () => boolean;
  // Equipe com a página Fechamento de caixa liberada ('finance:cash') e a permissão de pagamento pedida.
  actor: (request: Request, action: 'payment:read' | 'payment:write') => Promise<Actor>;
  rpc: (actor: Actor) => CashRpc;
  deps: (actor: Actor) => CashStaffDeps;
};

// Chave desligada responde 404 antes de autenticar: a rota parece não existir.
function requireEnabled(enabled: () => boolean) {
  if (!enabled()) throw new EarningsError(404, 'earnings_cash_not_found');
}

// GET /api/financeiro/caixa: a visão (com ?atualizar=1 relê as rotas sem cache) ou, com ?entregador=<uuid>, a conta dele.
// Com ?lista=entregas|recebimentos, a página da lista do período (cashListQuerySchema; ali entregador é o filtro).
export async function cashStaffGet<Actor extends { role: string }>(request: Request, http: CashStaffHttp<Actor>): Promise<Response> {
  try {
    requireEnabled(http.enabled);
    const actor = await http.actor(request, 'payment:read');
    const params = new URL(request.url).searchParams;
    if (params.has('lista')) {
      const query = cashListQuerySchema.safeParse(Object.fromEntries(params));
      if (!query.success) throw new EarningsError(400, 'earnings_invalid_cash_request');
      const read = query.data.lista === 'entregas' ? readCashDeliveries : readCashReceipts;
      return privateJson(await read(http.rpc(actor), http.deps(actor), query.data));
    }
    const driverId = params.get('entregador');
    if (driverId !== null) return privateJson(await readCashDriverDetail(http.rpc(actor), driverId));
    return privateJson(await readCashOverview(http.rpc(actor), http.deps(actor), { force: params.get('atualizar') === '1' }));
  } catch (error) { return earningsErrorResponse(error); }
}

// POST /api/financeiro/caixa: { kind: 'receive', ... } confirma um recebimento; { kind: 'void', ... } desfaz (admin e sócio).
export async function cashStaffPost<Actor extends { role: string }>(request: Request, http: CashStaffHttp<Actor>): Promise<Response> {
  try {
    requireEnabled(http.enabled);
    const actor = await http.actor(request, 'payment:write');
    const command = cashCommandSchema.safeParse(await readJsonBody(request, CASH_BODY_LIMIT));
    if (!command.success) throw new EarningsError(400, 'earnings_invalid_cash_request');
    if (command.data.kind === 'void') {
      if (actor.role !== 'admin' && actor.role !== 'socio') throw new EarningsError(403, 'earnings_access_denied');
      return privateJson(await voidCashReceipt(http.rpc(actor), command.data));
    }
    return privateJson(await receiveCash(http.rpc(actor), command.data));
  } catch (error) { return earningsErrorResponse(error); }
}

// GET /api/driver/earnings/caixa. No modo operador o acesso é conferido (em http.assist) antes de qualquer leitura.
export async function cashDriverGet<Actor>(request: Request, http: WeeklyDriverHttp<Actor>, deps: CashDriverDeps): Promise<Response> {
  try {
    requireEnabled(http.enabled);
    const assist = await http.assist(request);
    if (assist) return privateJson(await readDriverCash(assist.rpc, deps, { sourceUid: assist.sourceUid, assist: true }));
    const actor = await http.actor(request);
    return privateJson(await readDriverCash(http.rpc(actor), deps, { sourceUid: http.sourceUidOf?.(actor) ?? null, assist: false }));
  } catch (error) { return earningsErrorResponse(error); }
}
