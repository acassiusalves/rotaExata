// Regras do fechamento semanal (página Regras de ganhos): leitura das versões e publicação de uma nova.
// HTTP com dependências injetadas, como o resto do fechamento: a rota do Next só liga as reais.
import { z } from 'zod';
import { weekStartSchema } from '../../earnings/weekly-contract.ts';
import { weeklyRuleDefinitionSchema, type WeeklyRulesState, type WeeklyRuleVersion } from '../../earnings/weekly-rule.ts';
import { privateJson } from './store.ts';
import { EarningsError, earningsErrorResponse, readJsonBody } from './transport.ts';
import type { WeeklyRpc } from './weekly-closing.ts';

type RawState = Omit<WeeklyRulesState, 'versions'> & { versions: (Omit<WeeklyRuleVersion, 'definition'> & { definition: unknown })[] };

export const weeklyRulePublishSchema = z.object({
  expectedVersion: z.number().int().min(0).max(1_000_000),
  effectiveWeek: weekStartSchema,
  definition: weeklyRuleDefinitionSchema,
}).strict();

export async function readWeeklyRules(rpc: WeeklyRpc): Promise<WeeklyRulesState> {
  const raw = await rpc<RawState>('rota_earnings_weekly_rules', {});
  return {
    currentWeek: raw.currentWeek, firstWeek: raw.firstWeek ?? null, lastClosedWeek: raw.lastClosedWeek ?? null,
    versions: (raw.versions ?? []).map(item => {
      const definition = weeklyRuleDefinitionSchema.safeParse(item.definition);
      return { ...item, actorName: item.actorName ?? null, definition: definition.success ? definition.data : null };
    }),
  };
}

export async function publishWeeklyRule(rpc: WeeklyRpc, body: unknown): Promise<WeeklyRulesState> {
  const input = weeklyRulePublishSchema.safeParse(body);
  if (!input.success) throw new EarningsError(422, 'earnings_invalid_weekly_rule');
  await rpc('rota_earnings_weekly_publish_rule', {
    p_expected_version: input.data.expectedVersion, p_effective_week: input.data.effectiveWeek, p_definition: input.data.definition,
  });
  return readWeeklyRules(rpc);
}

export type WeeklyRulesHttp<Actor> = {
  enabled: () => boolean;
  actor: (request: Request, action: 'rule:read' | 'rule:publish') => Promise<Actor>;
  rpc: (actor: Actor) => WeeklyRpc;
};

// Chave do fechamento desligada responde 404 antes de autenticar, como as outras rotas do fechamento.
export async function weeklyRulesGet<Actor>(request: Request, http: WeeklyRulesHttp<Actor>) {
  try {
    if (!http.enabled()) throw new EarningsError(404, 'earnings_weekly_not_found');
    return privateJson(await readWeeklyRules(http.rpc(await http.actor(request, 'rule:read'))));
  } catch (error) { return earningsErrorResponse(error); }
}

export async function weeklyRulesPost<Actor>(request: Request, http: WeeklyRulesHttp<Actor>) {
  try {
    if (!http.enabled()) throw new EarningsError(404, 'earnings_weekly_not_found');
    const actor = await http.actor(request, 'rule:publish');
    return privateJson(await publishWeeklyRule(http.rpc(actor), await readJsonBody(request, 70_000)));
  } catch (error) { return earningsErrorResponse(error); }
}
