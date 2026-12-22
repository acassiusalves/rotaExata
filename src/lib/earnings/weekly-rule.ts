// Regra do fechamento semanal publicada pela página Regras de ganhos: forma, validação e conversão para o cálculo.
// Cidades vêm da lista de municípios do IBGE (código, nome oficial e UF); o cálculo compara pelo nome normalizado.
import { z } from 'zod';
import { addDays, foldText, WEEKLY_POLICY_V1, type WeeklyPolicy } from './weekly.ts';

export const MAX_RULE_FEE_CENTS = 100_000; // R$ 1.000 por entrega
export const MAX_RULE_BONUS_CENTS = 1_000_000; // R$ 10.000 por semana
export const MAX_RULE_BANDS = 8;
export const MAX_RULE_GROUPS = 20;
export const MAX_RULE_CITIES = 100;
export const MAX_BAND_METERS = 200_000;

const cents = (max: number) => z.number().int().min(0).max(max);
export const weeklyCitySchema = z.object({
  code: z.string().regex(/^\d{7}$/),
  name: z.string().trim().min(1).max(80),
  uf: z.string().regex(/^[A-Z]{2}$/),
}).strict();
export type WeeklyCity = z.infer<typeof weeklyCitySchema>;

const bandSchema = z.object({ maxMeters: z.number().int().min(100).max(MAX_BAND_METERS).nullable(), cents: cents(MAX_RULE_FEE_CENTS) }).strict();

export const weeklyRuleDefinitionSchema = z.object({
  distanceCities: z.array(weeklyCitySchema).max(MAX_RULE_CITIES),
  distanceBands: z.array(bandSchema).min(1).max(MAX_RULE_BANDS),
  fixedCityFees: z.array(z.object({ cents: cents(MAX_RULE_FEE_CENTS), cities: z.array(weeklyCitySchema).min(1).max(MAX_RULE_CITIES) }).strict()).max(MAX_RULE_GROUPS),
  allowancePerDayCents: cents(MAX_RULE_FEE_CENTS),
  weeklyBonusCents: cents(MAX_RULE_BONUS_CENTS),
  bonusTargetBasisPoints: z.number().int().min(100).max(10_000),
  bonusBaseDays: z.number().int().min(1).max(7),
}).strict().superRefine((rule, ctx) => {
  for (const problem of weeklyRuleProblems(rule)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem.code, path: problem.path });
});
export type WeeklyRuleDefinition = z.infer<typeof weeklyRuleDefinitionSchema>;

export type WeeklyRuleProblemCode = 'band_order' | 'band_open_end' | 'city_repeated';
export type WeeklyRuleProblem = { code: WeeklyRuleProblemCode; path: (string | number)[]; city?: string };

// Regras que o zod sozinho não expressa: faixas crescentes com a última aberta e cada cidade em um lugar só.
export function weeklyRuleProblems(rule: Pick<WeeklyRuleDefinition, 'distanceBands' | 'distanceCities' | 'fixedCityFees'>): WeeklyRuleProblem[] {
  const problems: WeeklyRuleProblem[] = [];
  rule.distanceBands.forEach((band, index) => {
    const last = index === rule.distanceBands.length - 1;
    if (last !== (band.maxMeters === null)) problems.push({ code: 'band_open_end', path: ['distanceBands', index, 'maxMeters'] });
    const previous = index > 0 ? rule.distanceBands[index - 1].maxMeters : 0;
    if (band.maxMeters !== null && previous !== null && band.maxMeters <= previous) problems.push({ code: 'band_order', path: ['distanceBands', index, 'maxMeters'] });
  });
  const seen = new Set<string>();
  const check = (city: WeeklyCity, path: (string | number)[]) => {
    for (const key of ['code:' + city.code, 'name:' + foldText(city.name)]) {
      if (seen.has(key)) { problems.push({ code: 'city_repeated', path, city: city.name }); return; }
    }
    seen.add('code:' + city.code); seen.add('name:' + foldText(city.name));
  };
  rule.distanceCities.forEach((city, index) => check(city, ['distanceCities', index]));
  rule.fixedCityFees.forEach((group, g) => group.cities.forEach((city, index) => check(city, ['fixedCityFees', g, 'cities', index])));
  return problems;
}

// Versão 1: os valores que o fechamento usava fixos no código (igual à gravada pela migration do Luna).
export const WEEKLY_RULE_V1: WeeklyRuleDefinition = {
  distanceCities: [{ code: '5208707', name: 'Goiânia', uf: 'GO' }, { code: '5201405', name: 'Aparecida de Goiânia', uf: 'GO' }],
  distanceBands: [{ maxMeters: 7000, cents: 700 }, { maxMeters: 15000, cents: 1200 }, { maxMeters: null, cents: 1500 }],
  fixedCityFees: [
    { cents: 2200, cities: [{ code: '5220454', name: 'Senador Canedo', uf: 'GO' }, { code: '5221403', name: 'Trindade', uf: 'GO' }, { code: '5208806', name: 'Goianira', uf: 'GO' }] },
    { cents: 3000, cities: [{ code: '5200050', name: 'Abadia de Goiás', uf: 'GO' }] },
  ],
  allowancePerDayCents: 3000,
  weeklyBonusCents: 15000,
  bonusTargetBasisPoints: 9500,
  bonusBaseDays: 5,
};

export function policyFromRule(version: number, rule: WeeklyRuleDefinition): WeeklyPolicy {
  return {
    version,
    timeZone: WEEKLY_POLICY_V1.timeZone,
    originAddress: WEEKLY_POLICY_V1.originAddress,
    fixedCityFees: rule.fixedCityFees.map(group => ({ cities: group.cities.map(city => foldText(city.name)), cents: group.cents })),
    distanceCities: rule.distanceCities.map(city => foldText(city.name)),
    distanceBands: rule.distanceBands.map(band => ({ ...band })),
    allowancePerDayCents: rule.allowancePerDayCents,
    weeklyBonusCents: rule.weeklyBonusCents,
    bonusBaseDays: rule.bonusBaseDays,
    bonusTargetBasisPoints: rule.bonusTargetBasisPoints,
  };
}

// Versões publicadas, como a página Regras de ganhos recebe.
export type WeeklyRuleVersion = {
  version: number; effectiveWeek: string; actorName: string | null; createdAt: string;
  // Nula quando a definição gravada não passa na validação atual (a tela mostra a versão, mas não a usa de base).
  definition: WeeklyRuleDefinition | null;
};
export type WeeklyRulesState = { currentWeek: string; firstWeek: string | null; lastClosedWeek: string | null; versions: WeeklyRuleVersion[] };

// Primeira semana em que uma versão nova pode começar: a seguinte à última com entregador fechado. O financeiro confere a
// semana depois que ela termina, então uma semana passada ainda aberta também aceita a regra nova.
export function firstRuleWeek(state: Pick<WeeklyRulesState, 'currentWeek' | 'firstWeek' | 'lastClosedWeek'>): string {
  return state.lastClosedWeek ? addDays(state.lastClosedWeek, 7) : state.firstWeek ?? state.currentWeek;
}

// Regra em vigor numa semana, como o servidor manda para a tela.
export type WeeklyRuleInForce = { version: number; effectiveWeek: string | null; definition: WeeklyRuleDefinition };
export const WEEKLY_RULE_IN_FORCE_V1: WeeklyRuleInForce = { version: 1, effectiveWeek: null, definition: WEEKLY_RULE_V1 };
