// O que muda entre duas versões da regra do fechamento semanal, em frases para o financeiro conferir antes de publicar.
import type { WeeklyCity, WeeklyRuleDefinition } from './weekly-rule.ts';

const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const km = (meters: number) => (meters / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 });

// O bônus é gravado como valor da semana cheia e quantidade de dias; as telas mostram o valor por dia trabalhado.
type BonusRules = Pick<WeeklyRuleDefinition, 'weeklyBonusCents' | 'bonusBaseDays'>;
export function bonusPerDayText(rules: BonusRules) {
  const perDay = rules.weeklyBonusCents / rules.bonusBaseDays;
  return `${Number.isInteger(perDay) ? '' : 'Cerca de '}${brl(Math.round(perDay))} por dia trabalhado, até ${rules.bonusBaseDays} ${rules.bonusBaseDays === 1 ? 'dia' : 'dias'}`;
}
export function bonusMath(rules: BonusRules, days: number) {
  const perDay = rules.weeklyBonusCents / rules.bonusBaseDays;
  return Number.isInteger(perDay) ? `${days} dia(s) × ${brl(perDay)}` : `${brl(rules.weeklyBonusCents)} ÷ ${rules.bonusBaseDays} × ${days} dia(s)`;
}

export function weeklyBandLabel(bands: WeeklyRuleDefinition['distanceBands'], index: number) {
  const band = bands[index];
  const previous = index > 0 ? bands[index - 1].maxMeters : null;
  if (band.maxMeters === null) return previous === null ? 'Qualquer distância' : `Acima de ${km(previous)} km`;
  return previous === null ? `Até ${km(band.maxMeters)} km` : `Mais de ${km(previous)} até ${km(band.maxMeters)} km`;
}

// Onde a cidade está na regra: 'por distância', 'fixa de R$ 22,00' ou null (fora da tabela).
export function weeklyCityPlace(rule: WeeklyRuleDefinition, code: string): string | null {
  if (rule.distanceCities.some(city => city.code === code)) return 'por distância';
  const group = rule.fixedCityFees.find(item => item.cities.some(city => city.code === code));
  return group ? 'fixa de ' + brl(group.cents) : null;
}

export function weeklyRuleChanges(before: WeeklyRuleDefinition, after: WeeklyRuleDefinition): string[] {
  const changes: string[] = [];
  const cities = new Map<string, WeeklyCity>();
  for (const rule of [before, after]) {
    for (const city of [...rule.distanceCities, ...rule.fixedCityFees.flatMap(group => group.cities)]) if (!cities.has(city.code)) cities.set(city.code, city);
  }
  for (const city of [...cities.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))) {
    const was = weeklyCityPlace(before, city.code);
    const now = weeklyCityPlace(after, city.code);
    if (was === now) continue;
    if (!was) changes.push(`${city.name} passa a ter taxa ${now}`);
    else if (!now) changes.push(`${city.name} sai da tabela e fica sem taxa`);
    else changes.push(`${city.name}: taxa ${was} → ${now}`);
  }
  const bands = Math.max(before.distanceBands.length, after.distanceBands.length);
  for (let index = 0; index < bands; index++) {
    const was = before.distanceBands[index];
    const now = after.distanceBands[index];
    const wasLabel = was && weeklyBandLabel(before.distanceBands, index);
    const nowLabel = now && weeklyBandLabel(after.distanceBands, index);
    if (!was) changes.push(`Nova faixa: ${nowLabel}, ${brl(now.cents)}`);
    else if (!now) changes.push(`Faixa retirada: ${wasLabel}, ${brl(was.cents)}`);
    else if (wasLabel !== nowLabel || was.cents !== now.cents) changes.push(`Faixa ${index + 1}: ${wasLabel}, ${brl(was.cents)} → ${nowLabel}, ${brl(now.cents)}`);
  }
  if (before.allowancePerDayCents !== after.allowancePerDayCents) changes.push(`Ajuda de custo por dia: ${brl(before.allowancePerDayCents)} → ${brl(after.allowancePerDayCents)}`);
  if (before.weeklyBonusCents !== after.weeklyBonusCents) changes.push(`Bônus da semana: ${brl(before.weeklyBonusCents)} → ${brl(after.weeklyBonusCents)}`);
  if (before.bonusTargetBasisPoints !== after.bonusTargetBasisPoints) {
    changes.push(`Meta do bônus: ${before.bonusTargetBasisPoints / 100}% → ${after.bonusTargetBasisPoints / 100}%`);
  }
  if (before.bonusBaseDays !== after.bonusBaseDays) changes.push(`Dias para o bônus cheio: ${before.bonusBaseDays} → ${after.bonusBaseDays}`);
  return changes;
}
