// Prévia da semana atual do entregador: cálculo puro (sem E/S, sem Google). Sem imports de '@/' para os testes
// de nó importarem este arquivo direto.
import { computeWeeklyStatement, type WeeklyStatement } from '../../earnings/weekly.ts';
import { policyFromRule, type WeeklyRuleInForce } from '../../earnings/weekly-rule.ts';
import type { WeeklyDriverPage, WeeklyDriverWeek, WeeklyLiveContext } from '../../earnings/weekly-contract.ts';
import { applyWeeklyOverrides, type WeeklySourceStop } from './weekly-source.ts';

// A prévia não paga bônus: ele só nasce no fechamento. O resto do cálculo é o mesmo do fechamento.
export function liveStatementFor(weekStart: string, stops: WeeklySourceStop[], live: WeeklyLiveContext, rule: WeeklyRuleInForce): WeeklyStatement {
  const statement = computeWeeklyStatement({
    weekStart,
    stops: applyWeeklyOverrides(stops, live.marks, live.distances),
    advances: live.advances.map(advance => ({ id: advance.id, paidOn: advance.paidOn, cents: advance.cents, note: null })),
    paidBefore: live.paidElsewhere,
  }, policyFromRule(rule.version, rule.definition));
  const bonus = statement.totals.bonusCents;
  return {
    ...statement,
    totals: {
      ...statement.totals,
      bonusCents: 0,
      grossCents: statement.totals.grossCents - bonus,
      balanceCents: statement.totals.balanceCents - bonus,
    },
  };
}

export function liveDriverPage(
  saved: WeeklyDriverPage, weekStart: string, statement: WeeklyStatement, live: WeeklyLiveContext, computedAt: string,
): WeeklyDriverPage {
  const draft = saved.weeks.find(week => week.weekStart === weekStart);
  const revision = draft?.revision ?? 0;
  const liveWeek: WeeklyDriverWeek = {
    weekStart, status: 'draft', provisional: statement.provisional, revision,
    grossCents: statement.totals.grossCents, balanceCents: statement.totals.balanceCents,
    closedAt: null, payout: null, live: true,
  };
  const weeks = [liveWeek, ...saved.weeks.filter(week => week.weekStart !== weekStart)]
    .sort((a, b) => (a.weekStart < b.weekStart ? 1 : a.weekStart > b.weekStart ? -1 : 0));
  return {
    weeks,
    closing: { weekStart, status: 'draft', revision, statement, updatedAt: computedAt, closedAt: null },
    rule: saved.rule,
    payout: null,
    adjustedVisits: live.marks.filter(mark => mark.wentToLocation !== null).map(mark => mark.stopKey),
    live: { computedAt },
  };
}
