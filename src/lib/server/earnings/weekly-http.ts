// HTTP das rotas do fechamento semanal com as dependências injetadas: as rotas do Next só ligam as reais,
// e os testes cobrem chave desligada, semana inválida, corpo grande e a rota do entregador sem Firestore nem Maps.
import { weeklyCommandSchema, weekStartSchema } from '../../earnings/weekly-contract.ts';
import { applyWeeklyCommand, readDriverWeekly, readWeeklyWeek, traceWeeklyStop, type WeeklyDeps, type WeeklyRpc } from './weekly-closing.ts';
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
  actor: (request: Request) => Promise<Actor>;
  rpc: (actor: Actor) => WeeklyRpc;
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
export async function weeklyDriverGet<Actor>(request: Request, http: WeeklyDriverHttp<Actor>) {
  try {
    if (!http.enabled()) throw new EarningsError(404, 'earnings_weekly_not_found');
    const actor = await http.actor(request);
    const raw = new URL(request.url).searchParams.get('week');
    const week = raw === null ? null : weekStartSchema.safeParse(raw);
    if (week && !week.success) throw new EarningsError(422, 'earnings_invalid_weekly_request');
    return privateJson(await readDriverWeekly(http.rpc(actor), week ? week.data : null));
  } catch (error) { return earningsErrorResponse(error); }
}
