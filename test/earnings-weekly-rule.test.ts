import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeWeeklyStatement, statementRules, stopFee, WEEKLY_POLICY_V1 } from '../src/lib/earnings/weekly.ts';
import { firstRuleWeek, policyFromRule, WEEKLY_RULE_V1, weeklyRuleDefinitionSchema, weeklyRuleProblems, type WeeklyRuleDefinition } from '../src/lib/earnings/weekly-rule.ts';
import { bonusMath, bonusPerDayText, weeklyBandLabel, weeklyRuleChanges } from '../src/lib/earnings/weekly-rule-diff.ts';
import { parseIbgeCities, searchCities } from '../src/lib/earnings/ibge-cities.ts';
import { publishWeeklyRule, readWeeklyRules, weeklyRulesGet, weeklyRulesPost } from '../src/lib/server/earnings/weekly-rules.ts';
import { EarningsError } from '../src/lib/server/earnings/transport.ts';

const clone = (rule: WeeklyRuleDefinition): WeeklyRuleDefinition => structuredClone(rule);
const neropolis = { code: '5214507', name: 'Nerópolis', uf: 'GO' };
// O real do Intl usa espaço inseparável depois de "R$".
const plain = (text: string) => text.replace(/ /g, ' ');

test('a versão 1 da regra é a mesma conta que o fechamento fazia fixa no código', () => {
  assert.deepEqual(policyFromRule(1, WEEKLY_RULE_V1), WEEKLY_POLICY_V1);
  assert.equal(weeklyRuleDefinitionSchema.safeParse(WEEKLY_RULE_V1).success, true);
});

test('a regra recusa faixa fora de ordem, faixa aberta no meio, cidade repetida e valores fora do limite', () => {
  const problems = (change: (rule: WeeklyRuleDefinition) => void) => {
    const rule = clone(WEEKLY_RULE_V1); change(rule);
    return weeklyRuleDefinitionSchema.safeParse(rule).success;
  };
  assert.equal(problems(rule => { rule.distanceBands[1].maxMeters = 7000; }), false, 'faixa igual à de cima');
  assert.equal(problems(rule => { rule.distanceBands[1].maxMeters = 5000; }), false, 'faixa menor que a de cima');
  assert.equal(problems(rule => { rule.distanceBands[2].maxMeters = 20000; }), false, 'última faixa precisa ser aberta');
  assert.equal(problems(rule => { rule.distanceBands[0].maxMeters = null; }), false, 'faixa aberta só no fim');
  assert.equal(problems(rule => { rule.fixedCityFees[1].cities.push({ code: '5208707', name: 'Goiânia', uf: 'GO' }); }), false, 'mesma cidade em dois lugares');
  assert.equal(problems(rule => { rule.fixedCityFees[1].cities.push({ code: '9999999', name: 'GOIANIA', uf: 'GO' }); }), false, 'mesmo nome sem acento');
  assert.equal(problems(rule => { rule.distanceCities.push({ code: '52087', name: 'X', uf: 'GO' }); }), false, 'código do IBGE com 7 dígitos');
  assert.equal(problems(rule => { rule.fixedCityFees[0].cents = 100_001; }), false, 'taxa acima de R$ 1.000');
  assert.equal(problems(rule => { rule.bonusTargetBasisPoints = 0; }), false);
  assert.equal(problems(rule => { rule.bonusBaseDays = 8; }), false);
  assert.equal(problems(rule => { rule.fixedCityFees[0].cities = []; }), false, 'grupo sem cidade');
  assert.equal(problems(rule => { (rule as Record<string, unknown>).originAddress = 'Outra loja'; }), false, 'campo desconhecido');
  assert.equal(problems(rule => { rule.distanceCities = []; rule.distanceBands = [{ maxMeters: null, cents: 900 }]; }), true, 'sem cidades por distância vale');
  assert.deepEqual(weeklyRuleProblems({ ...clone(WEEKLY_RULE_V1), distanceCities: [...WEEKLY_RULE_V1.distanceCities, WEEKLY_RULE_V1.distanceCities[0]] })
    .map(item => item.code + ':' + item.city), ['city_repeated:Goiânia']);
});

test('cidade nova e faixa nova entram na conta; a ajuda e o bônus da regra ficam guardados no extrato', () => {
  const rule = clone(WEEKLY_RULE_V1);
  rule.fixedCityFees[0].cities.push(neropolis);
  rule.distanceBands = [{ maxMeters: 5000, cents: 600 }, { maxMeters: null, cents: 1300 }];
  rule.allowancePerDayCents = 3500;
  const policy = policyFromRule(4, rule);
  assert.deepEqual(stopFee({ city: 'NERÓPOLIS', distanceMeters: null }, policy), { cents: 2200, reason: 'fixed_city' });
  assert.deepEqual(stopFee({ city: 'Goiânia', distanceMeters: 6000 }, policy), { cents: 1300, reason: 'distance_band' });
  assert.deepEqual(stopFee({ city: 'Anápolis', distanceMeters: 6000 }, policy), { cents: null, reason: 'city_not_in_policy' });
  const statement = computeWeeklyStatement({ weekStart: '2026-12-07', advances: [], paidBefore: [], stops: [{
    stopKey: 'r|1', routeId: 'r', routeCode: null, routeDate: '2026-12-08', sequence: 1, orderNumber: 'P1', city: 'Nerópolis', neighborhood: null,
    status: 'completed', failureReason: null, wentToLocation: null, cancelled: false, notOrder: false, distanceMeters: null, distanceNeedsReview: false,
  }] }, policy);
  assert.equal(statement.policyVersion, 4);
  assert.equal(statement.totals.feesCents, 2200);
  assert.equal(statement.totals.allowanceCents, 3500);
  assert.equal(statementRules(statement).allowancePerDayCents, 3500);
  // Extrato salvo antes das regras com versão: era da versão 1.
  assert.equal(statementRules({}).allowancePerDayCents, 3000);
});

test('a lista de mudanças diz cidade por cidade, faixa por faixa e os valores da semana', () => {
  const after = clone(WEEKLY_RULE_V1);
  after.fixedCityFees[0].cities.push(neropolis);
  after.fixedCityFees[0].cities = after.fixedCityFees[0].cities.filter(city => city.name !== 'Trindade');
  after.distanceCities.push({ code: '5221403', name: 'Trindade', uf: 'GO' });
  after.fixedCityFees.splice(1, 1);
  after.distanceBands[0].cents = 800;
  after.distanceBands.splice(2, 0, { maxMeters: 20000, cents: 1500 });
  after.distanceBands[3] = { maxMeters: null, cents: 1800 };
  after.allowancePerDayCents = 3500;
  after.bonusTargetBasisPoints = 9000;
  assert.deepEqual(weeklyRuleChanges(WEEKLY_RULE_V1, after).map(plain), [
    'Abadia de Goiás sai da tabela e fica sem taxa',
    'Nerópolis passa a ter taxa fixa de R$ 22,00',
    'Trindade: taxa fixa de R$ 22,00 → por distância',
    'Faixa 1: Até 7 km, R$ 7,00 → Até 7 km, R$ 8,00',
    'Faixa 3: Acima de 15 km, R$ 15,00 → Mais de 15 até 20 km, R$ 15,00',
    'Nova faixa: Acima de 20 km, R$ 18,00',
    'Ajuda de custo por dia: R$ 30,00 → R$ 35,00',
    'Meta do bônus: 95% → 90%',
  ]);
  assert.deepEqual(weeklyRuleChanges(WEEKLY_RULE_V1, clone(WEEKLY_RULE_V1)), []);
  assert.equal(weeklyBandLabel([{ maxMeters: null, cents: 900 }], 0), 'Qualquer distância');
  assert.equal(weeklyBandLabel([{ maxMeters: 7500, cents: 700 }, { maxMeters: null, cents: 900 }], 1), 'Acima de 7,5 km');
});

// ---- Bônus por dia ----
const sixDays = { ...clone(WEEKLY_RULE_V1), bonusBaseDays: 6 };

test('bônus de R$ 150,00 em 6 dias paga R$ 25,00 por dia trabalhado, até R$ 150,00', () => {
  for (const [days, cents] of [[1, 2500], [5, 12500], [6, 15000], [7, 15000]]) {
    const stops = Array.from({ length: days }, (_, index) => ({
      stopKey: 'r' + index + '|0', routeId: 'r' + index, routeCode: null, routeDate: '2026-12-' + (14 + index), sequence: 0, orderNumber: 'P' + index,
      city: 'Goiânia', neighborhood: null, status: 'completed' as const, failureReason: null, wentToLocation: null,
      cancelled: false, notOrder: false, distanceMeters: 3000, distanceNeedsReview: false,
    }));
    const statement = computeWeeklyStatement({ weekStart: '2026-12-14', stops, advances: [], paidBefore: [] }, policyFromRule(2, sixDays));
    assert.equal(statement.totals.daysWorked, days);
    assert.equal(statement.totals.bonusCents, cents, days + ' dia(s)');
  }
});

test('textos do bônus dizem o valor por dia; divisão que não fecha em centavos mostra a conta', () => {
  assert.equal(plain(bonusPerDayText(sixDays)), 'R$ 25,00 por dia trabalhado, até 6 dias');
  assert.equal(plain(bonusMath(sixDays, 5)), '5 dia(s) × R$ 25,00');
  assert.equal(plain(bonusMath(WEEKLY_RULE_V1, 5)), '5 dia(s) × R$ 30,00');
  const uneven = { ...sixDays, bonusBaseDays: 7 };
  assert.equal(plain(bonusPerDayText(uneven)), 'Cerca de R$ 21,43 por dia trabalhado, até 7 dias');
  assert.equal(plain(bonusMath(uneven, 5)), 'R$ 150,00 ÷ 7 × 5 dia(s)');
});

test('a regra nova pode começar na primeira semana depois da última fechada, mesmo já passada', () => {
  const state = { currentWeek: '2026-12-21', firstWeek: '2026-11-23', lastClosedWeek: '2026-12-07' };
  assert.equal(firstRuleWeek(state), '2026-12-14');
  assert.equal(firstRuleWeek({ ...state, lastClosedWeek: '2026-12-21' }), '2026-12-28');
  assert.equal(firstRuleWeek({ ...state, lastClosedWeek: null }), '2026-11-23');
  assert.equal(firstRuleWeek({ ...state, lastClosedWeek: null, firstWeek: null }), '2026-12-21');
});

test('municípios do IBGE: só linhas no formato, em ordem, e a busca ignora acento com quem começa pelo texto na frente', () => {
  const cities = parseIbgeCities([
    { 'municipio-id': 5208707, 'municipio-nome': 'Goiânia' }, { 'municipio-id': 5201405, 'municipio-nome': 'Aparecida de Goiânia' },
    { 'municipio-id': 5208806, 'municipio-nome': 'Goianira' }, { 'municipio-id': 12, 'municipio-nome': 'Curto' }, { 'municipio-nome': 'Sem código' },
  ], 'GO');
  assert.deepEqual(cities.map(city => city.name), ['Aparecida de Goiânia', 'Goiânia', 'Goianira']);
  assert.deepEqual(cities[1], { code: '5208707', name: 'Goiânia', uf: 'GO' });
  assert.deepEqual(searchCities(cities, 'goian').map(city => city.name), ['Goiânia', 'Goianira', 'Aparecida de Goiânia']);
  assert.deepEqual(searchCities(cities, '  '), []);
  assert.throws(() => parseIbgeCities({ erro: true }, 'GO'));
});

// ---- Rotas da página de regras ----
type Call = { name: string; body: Record<string, unknown> };
function rulesHttp(options: { enabled?: boolean; versions?: unknown[] } = {}) {
  const calls: Call[] = [];
  const actions: string[] = [];
  const state = { currentWeek: '2026-12-07', firstWeek: '2026-11-23', lastClosedWeek: '2026-11-30', versions: options.versions ?? [
    { version: 1, effectiveWeek: '2026-11-23', definition: WEEKLY_RULE_V1, actorName: null, createdAt: '2026-12-09T10:00:00Z' },
  ] };
  const rpc = async <T,>(name: string, body: Record<string, unknown>) => { calls.push({ name, body }); return (name === 'rota_earnings_weekly_rules' ? state : { status: 'ok', version: 2 }) as T; };
  return {
    calls, actions, rpc,
    http: { enabled: () => options.enabled ?? true, actor: async (_request: Request, action: 'rule:read' | 'rule:publish') => { actions.push(action); return {}; }, rpc: () => rpc },
  };
}
const RULES_URL = 'https://rota.test/api/financeiro/regras/semanal';
const postRule = (body: unknown) => new Request(RULES_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('rotas das regras: chave desligada some, leitura pede rule:read e publicação pede rule:publish', async () => {
  const off = rulesHttp({ enabled: false });
  assert.equal((await weeklyRulesGet(new Request(RULES_URL), off.http)).status, 404);
  assert.equal((await weeklyRulesPost(postRule({}), off.http)).status, 404);
  assert.deepEqual(off.actions, []);

  const on = rulesHttp();
  const read = await weeklyRulesGet(new Request(RULES_URL), on.http);
  assert.equal(read.status, 200);
  assert.equal(read.headers.get('cache-control'), 'no-store, private');
  assert.equal(((await read.json()) as { versions: unknown[] }).versions.length, 1);

  const rule = clone(WEEKLY_RULE_V1); rule.fixedCityFees[0].cities.push(neropolis);
  const published = await weeklyRulesPost(postRule({ expectedVersion: 1, effectiveWeek: '2026-12-07', definition: rule }), on.http);
  assert.equal(published.status, 200);
  assert.deepEqual(on.actions, ['rule:read', 'rule:publish']);
  assert.deepEqual(on.calls.map(call => call.name), ['rota_earnings_weekly_rules', 'rota_earnings_weekly_publish_rule', 'rota_earnings_weekly_rules']);
  assert.deepEqual(on.calls[1].body, { p_expected_version: 1, p_effective_week: '2026-12-07', p_definition: rule });
});

test('publicação com regra inválida ou semana que não é segunda nem chega ao banco', async () => {
  const bad = clone(WEEKLY_RULE_V1); bad.distanceBands[1].maxMeters = 3000;
  for (const body of [
    { expectedVersion: 1, effectiveWeek: '2026-12-07', definition: bad },
    { expectedVersion: 1, effectiveWeek: '2026-12-08', definition: WEEKLY_RULE_V1 },
    { expectedVersion: -1, effectiveWeek: '2026-12-07', definition: WEEKLY_RULE_V1 },
    { expectedVersion: 1, effectiveWeek: '2026-12-07', definition: WEEKLY_RULE_V1, extra: true },
  ]) {
    const http = rulesHttp();
    const response = await weeklyRulesPost(postRule(body), http.http);
    assert.equal(response.status, 422);
    assert.equal(((await response.json()) as { code: string }).code, 'earnings_invalid_weekly_rule');
    assert.equal(http.calls.length, 0);
  }
  await assert.rejects(publishWeeklyRule(rulesHttp().rpc, null), (error: unknown) => error instanceof EarningsError && error.status === 422);
});

test('versão gravada que não passa na validação aparece sem definição', async () => {
  const { rpc } = rulesHttp({ versions: [
    { version: 2, effectiveWeek: '2026-12-14', definition: { distanceBands: [] }, actorName: 'Ana', createdAt: '2026-12-09T10:00:00Z' },
    { version: 1, effectiveWeek: '2026-11-23', definition: WEEKLY_RULE_V1, actorName: null, createdAt: '2026-12-09T09:00:00Z' },
  ] });
  const state = await readWeeklyRules(rpc);
  assert.equal(state.versions[0].definition, null);
  assert.deepEqual(state.versions[1].definition, WEEKLY_RULE_V1);
  assert.equal(state.lastClosedWeek, '2026-11-30');
});
