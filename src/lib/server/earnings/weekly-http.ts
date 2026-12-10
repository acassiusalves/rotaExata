// HTTP das rotas do fechamento semanal com as dependências injetadas: as rotas do Next só ligam as reais,
// e os testes cobrem chave desligada, semana inválida, corpo grande e a rota do entregador sem Firestore nem Maps.
import { weeklyCommandSchema, weekStartSchema } from '../../earnings/weekly-contract.ts';
import { applyWeeklyCommand, readDriverWallet, readDriverWeekly, readWeeklyWeek, traceWeeklyStop, type WeeklyDeps, type WeeklyRpc } from './weekly-closing.ts';
import { readDriverLiveWeek, type DriverLiveDeps } from './driver-live.ts';
import { privateJson } from './store.ts';
import { EarningsError, earningsErrorResponse, readJsonBody } from './transport.ts';

// Um lote de conferência leva até 300 chaves de parada (cada uma com até 300 caracteres).
export const WEEKLY_BODY_LIMIT = 128_000;

export type WeeklyStaffHttp<Actor extends { role: string }> = {
  enabled: () => boolean;
  actor: (request: Request, action: 'payment:read' | 'payment:write') => Promise<Actor>;
  deps: (actor: Actor) => WeeklyDeps;
};

export type WeeklyDriverHttp<Actor> = {
  enabled: () => boolean;
  // Modo operador: devolve a leitura do operador e o entregador do acesso, ou null quando o pedido não traz o cabeçalho.
  assist: (request: Request) => Promise<{ rpc: WeeklyRpc; sourceUid: string } | null>;
  actor: (request: Request) => Promise<Actor>;
  rpc: (actor: Actor) => WeeklyRpc;
  // Entregador da conta, para a prévia da semana atual (rotas dele no Firestore).
  sourceUidOf?: (actor: Actor) => string | null;
};

// Chave desligada responde 404 antes de autenticar: a rota parece não existir.
export async function weeklyStaffGet<Actor extends { role: string }>(request: Request, http: WeeklyStaffHttp<Actor>) {
  try {
    if (!http.enabled()) throw new EarningsError(404, 'earnings_weekly_not_found');
    const actor = await http.actor(request, 'payment:read');
    const week = weekStartSchema.safeParse(new URL(request.url).searchParams.get('week'));
    if (!week.success) throw new EarningsError(422, 'earnings_invalid_weekly_request');
    return privateJson(await readWeeklyWeek(http.deps(actor), week.data));
  } catch (error) { return earningsErrorResponse(error); }
}

// Trajeto da loja até uma parada ("Ver no mapa"): leitura, com a mesma permissão de ver a semana.
export async function weeklyStaffTrace<Actor extends { role: string }>(request: Request, http: WeeklyStaffHttp<Actor>) {
  try {
    if (!http.enabled()) throw new EarningsError(404, 'earnings_weekly_not_found');
    const actor = await http.actor(request, 'payment:read');
    const params = new URL(request.url).searchParams;
    const week = weekStartSchema.safeParse(params.get('week'));
    const stopKey = params.get('stopKey') ?? '';
    if (!week.success || stopKey.length < 3 || stopKey.length > 400) throw new EarningsError(422, 'earnings_invalid_weekly_request');
    return privateJson(await traceWeeklyStop(http.deps(actor), week.data, stopKey));
  } catch (error) { return earningsErrorResponse(error); }
}

export async function weeklyStaffPost<Actor extends { role: string }>(request: Request, http: WeeklyStaffHttp<Actor>) {
  try {
    if (!http.enabled()) throw new EarningsError(404, 'earnings_weekly_not_found');
    const actor = await http.actor(request, 'payment:write');
    const command = weeklyCommandSchema.safeParse(await readJsonBody(request, WEEKLY_BODY_LIMIT));
    if (!command.success) throw new EarningsError(422, 'earnings_invalid_weekly_request');
    return privateJson(await applyWeeklyCommand(http.deps(actor), actor.role, command.data));
  } catch (error) { return earningsErrorResponse(error); }
}

// O entregador só lê os fechamentos salvos pela RPC própria: nada de Firestore nem de Maps.
// Com o modo operador, a leitura vai pela RPC do operador e a conta do entregador nem é consultada.
export async function weeklyDriverGet<Actor>(request: Request, http: WeeklyDriverHttp<Actor>) {
  try {
    if (!http.enabled()) throw new EarningsError(404, 'earnings_weekly_not_found');
    const assist = await http.assist(request);
    if (assist) return privateJson(await readDriverWeekly(assist.rpc, requestedWeek(request), assist.sourceUid));
    const actor = await http.actor(request);
    return privateJson(await readDriverWeekly(http.rpc(actor), requestedWeek(request)));
  } catch (error) { return earningsErrorResponse(error); }
}

// Semana pedida na consulta: ausente vira null (o banco escolhe); inválida responde 422.
function requestedWeek(request: Request): string | null {
  const raw = new URL(request.url).searchParams.get('week');
  if (raw === null) return null;
  const week = weekStartSchema.safeParse(raw);
  if (!week.success) throw new EarningsError(422, 'earnings_invalid_weekly_request');
  return week.data;
}

// Pagamentos do entregador (saldo e lista por mês), pelo mesmo caminho do extrato semanal.
export async function weeklyDriverWalletGet<Actor>(request: Request, http: WeeklyDriverHttp<Actor>): Promise<Response> {
  try {
    if (!http.enabled()) throw new EarningsError(404, 'earnings_weekly_not_found');
    const assist = await http.assist(request);
    if (assist) return privateJson(await readDriverWallet(assist.rpc, assist.sourceUid));
    return privateJson(await readDriverWallet(http.rpc(await http.actor(request))));
  } catch (error) { return earningsErrorResponse(error); }
}

// Semana atual calculada ao vivo para o entregador. No modo operador o acesso é conferido (em http.assist) antes de qualquer leitura, cache incluído.
export async function weeklyDriverLiveGet<Actor>(request: Request, http: WeeklyDriverHttp<Actor>, live: DriverLiveDeps): Promise<Response> {
  try {
    if (!http.enabled()) throw new EarningsError(404, 'earnings_weekly_not_found');
    const assist = await http.assist(request);
    if (assist) return privateJson(await readDriverLiveWeek(assist.rpc, live, { sourceUid: assist.sourceUid, assist: true }));
    const actor = await http.actor(request);
    return privateJson(await readDriverLiveWeek(http.rpc(actor), live, { sourceUid: http.sourceUidOf?.(actor) ?? null, assist: false }));
  } catch (error) { return earningsErrorResponse(error); }
}
