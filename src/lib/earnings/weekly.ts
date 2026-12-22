// Fechamento semanal dos entregadores (Sol de Maria). Funções puras, sem I/O.
// Todos os valores em centavos (inteiros). Datas de rota em 'AAAA-MM-DD' no fuso America/Sao_Paulo.

// Forma da regra que o cálculo usa: cidades já normalizadas por foldText. A regra publicada na página Regras de ganhos
// vira esta forma em policyFromRule (weekly-rule.ts); sem regra publicada para a semana, vale a versão 1 abaixo.
export type WeeklyPolicy = {
  version: number;
  timeZone: string;
  originAddress: string;
  fixedCityFees: readonly { cities: readonly string[]; cents: number }[];
  distanceCities: readonly string[];
  distanceBands: readonly { maxMeters: number | null; cents: number }[];
  allowancePerDayCents: number;
  weeklyBonusCents: number;
  bonusBaseDays: number;
  bonusTargetBasisPoints: number;
};

export const WEEKLY_POLICY_V1: WeeklyPolicy = {
  version: 1,
  timeZone: 'America/Sao_Paulo',
  originAddress: 'Av. Circular, 1028, Setor Pedro Ludovico, Goiânia - GO, 74823-020',
  fixedCityFees: [
    { cities: ['senador canedo', 'trindade', 'goianira'], cents: 2200 },
    { cities: ['abadia de goias'], cents: 3000 },
  ],
  distanceCities: ['goiania', 'aparecida de goiania'],
  distanceBands: [
    { maxMeters: 7000, cents: 700 },
    { maxMeters: 15000, cents: 1200 },
    { maxMeters: null, cents: 1500 },
  ],
  allowancePerDayCents: 3000,
  weeklyBonusCents: 15000,
  bonusBaseDays: 5,
  bonusTargetBasisPoints: 9500,
};

// Valores de ajuda e bônus guardados no extrato, para a tela explicar a conta mesmo depois de a regra mudar.
export type WeeklyStatementRules = Pick<WeeklyPolicy, 'allowancePerDayCents' | 'weeklyBonusCents' | 'bonusBaseDays' | 'bonusTargetBasisPoints'>;

export type WeeklyStopInput = {
  stopKey: string;
  routeId: string;
  routeCode: string | null;
  routeDate: string;
  sequence: number;
  orderNumber: string | null;
  city: string | null;
  neighborhood: string | null;
  status: 'completed' | 'failed' | 'open';
  failureReason: string | null;
  wentToLocation: boolean | null;
  cancelled: boolean;
  notOrder: boolean;
  distanceMeters: number | null;
  distanceNeedsReview: boolean;
  // Taxa digitada pelo financeiro para a parada (centavos, 0 a MAX_MANUAL_FEE_CENTS); vale só para parada paga.
  manualFeeCents?: number | null;
  // Autorização específica para uma viagem adicional, uma parada sem baixa, uma falha sem ida ao local ou uma parada sem pedido.
  // Uma correção anterior da tabela nunca autoriza outra taxa por conta própria.
  manualCreditCents?: number | null;
};

export const MAX_MANUAL_FEE_CENTS = 100000;

export type WeeklyAdvance = { id: string; paidOn: string; cents: number; note: string | null };

export type WeeklyInput = {
  weekStart: string;
  stops: WeeklyStopInput[];
  advances: WeeklyAdvance[];
  paidBefore: string[];
};

export type WeeklyClassification =
  | 'delivered' | 'visited_absent' | 'visited_refused' | 'failure'
  | 'paid_elsewhere' | 'open' | 'cancelled' | 'not_order' | 'manual_attempt' | 'manual_redelivery' | 'manual_open'
  | 'manual_failure' | 'manual_service';

export type WeeklyFeeReason = 'fixed_city' | 'distance_band' | 'missing_distance' | 'city_not_in_policy' | 'manual';

export type WeeklyStopResult = WeeklyStopInput & {
  orderKey: string | null;
  classification: WeeklyClassification;
  payable: boolean;
  feeCents: number | null;
  feeReason: WeeklyFeeReason | null;
  paidElsewhereOn: string | null;
  unknownVisit: boolean;
};

export type WeeklyDay = {
  date: string;
  weekday: string;
  routeCodes: string[];
  stops: WeeklyStopResult[];
  feesCents: number;
  allowanceCents: number;
  totalCents: number;
  /** Paradas com frete, inclusive créditos manuais. */
  paid: number;
  /** Meta do bônus: entregas concluídas com taxa. */
  realized: number;
  /** Meta do bônus: toda tentativa que falhou, mesmo a que pagou taxa pela ida. */
  failures: number;
  cancelled: number;
  open: number;
  pendingFees: number;
};

export type WeeklyTotals = {
  feesCents: number;
  allowanceCents: number;
  bonusCents: number;
  grossCents: number;
  advancesCents: number;
  balanceCents: number;
  /** Paradas com frete, inclusive créditos manuais. */
  paid: number;
  /** Meta do bônus: entregas concluídas com taxa. */
  realized: number;
  /** Meta do bônus: toda tentativa que falhou, mesmo a que pagou taxa pela ida. */
  failures: number;
  cancelled: number;
  open: number;
  paidElsewhere: number;
  notOrder: number;
  pendingFees: number;
  unknownVisits: number;
  daysWorked: number;
  bonusDays: number;
  realizedBasisPoints: number | null;
  targetMet: boolean;
};

export type WeeklyIssue = { code: 'stop_outside_week' | 'duplicate_stop' | 'unknown_status'; stopKey: string };

export type WeeklyStatement = {
  policyVersion: number;
  // Ausente nos extratos salvos antes das regras com versão: eram todos da versão 1 (statementRules).
  rules?: WeeklyStatementRules;
  weekStart: string;
  weekEnd: string;
  days: WeeklyDay[];
  totals: WeeklyTotals;
  advances: WeeklyAdvance[];
  paidOrders: string[];
  provisional: boolean;
  issues: WeeklyIssue[];
};

const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STOP_STATUSES: readonly string[] = ['completed', 'failed', 'open'];

export function statementRules(statement: Pick<WeeklyStatement, 'rules'>): WeeklyStatementRules {
  return statement.rules ?? {
    allowancePerDayCents: WEEKLY_POLICY_V1.allowancePerDayCents, weeklyBonusCents: WEEKLY_POLICY_V1.weeklyBonusCents,
    bonusBaseDays: WEEKLY_POLICY_V1.bonusBaseDays, bonusTargetBasisPoints: WEEKLY_POLICY_V1.bonusTargetBasisPoints,
  };
}

export function foldText(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function orderKeyOf(orderNumber: string | null): string | null {
  if (!orderNumber) return null;
  const key = orderNumber.trim().toUpperCase().replace(/\s+/g, '');
  return key ? key : null;
}

export function addressKey(street: string | null, cep: string | null): string | null {
  const digits = (cep ?? '').replace(/\D/g, '');
  const name = street ? foldText(street).replace(/[.,;]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
  if (!name || digits.length !== 8) return null;
  return name + '|' + digits;
}

function utcDate(day: string): Date {
  return new Date(day + 'T00:00:00.000Z');
}

export function isRouteDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const date = utcDate(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(value);
}

export function addDays(day: string, days: number): string {
  const date = utcDate(day);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function weekdayName(day: string): string {
  return WEEKDAYS[utcDate(day).getUTCDay()];
}

export function mondayOf(day: string): string {
  if (!isRouteDate(day)) throw new Error('weekly_invalid_date');
  const weekday = utcDate(day).getUTCDay();
  return addDays(day, weekday === 0 ? -6 : 1 - weekday);
}

const localDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function routeDayFromInstant(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.valueOf())) throw new Error('weekly_invalid_instant');
  return localDay.format(date);
}

export function stopFee(
  stop: Pick<WeeklyStopInput, 'city' | 'distanceMeters'>,
  policy: WeeklyPolicy = WEEKLY_POLICY_V1,
): { cents: number | null; reason: WeeklyFeeReason } {
  const city = stop.city ? foldText(stop.city) : '';
  for (const entry of policy.fixedCityFees) {
    if ((entry.cities as readonly string[]).includes(city)) return { cents: entry.cents, reason: 'fixed_city' };
  }
  if (!(policy.distanceCities as readonly string[]).includes(city)) return { cents: null, reason: 'city_not_in_policy' };
  if (stop.distanceMeters == null || !Number.isFinite(stop.distanceMeters) || stop.distanceMeters < 0) return { cents: null, reason: 'missing_distance' };
  for (const band of policy.distanceBands) {
    if (band.maxMeters === null || stop.distanceMeters <= band.maxMeters) return { cents: band.cents, reason: 'distance_band' };
  }
  return { cents: null, reason: 'missing_distance' };
}

type Draft = WeeklyStopResult;

// Cada adicional remunera somente aquela parada, sem disputar o frete principal: tentativa com ida ao local, reentrega,
// falha sem ida ao local (manual_failure) e parada sem número de pedido (manual_service).
const EXTRA_FEES: readonly WeeklyClassification[] = ['manual_attempt', 'manual_redelivery', 'manual_failure', 'manual_service'];
export function isExtraFee(stop: Pick<WeeklyStopResult, 'classification'>): boolean {
  return EXTRA_FEES.includes(stop.classification);
}

export function claimsOrder(stop: WeeklyStopResult): boolean {
  return stop.payable && !isExtraFee(stop) && !!stop.orderKey;
}

export function weeklyFeeMode(stop: WeeklyStopResult) {
  if (stop.cancelled) return null;
  // Sem número a parada já nasce fora da conta: a marca "Não é pedido" não acrescenta nada e não impede o frete avulso.
  if (!stop.orderKey) return 'no_order';
  if (stop.notOrder) return null;
  if (stop.status === 'open') return 'unconfirmed';
  if (stop.status === 'completed' && (stop.classification === 'paid_elsewhere' || stop.classification === 'manual_redelivery')) return 'redelivery';
  if (stop.status === 'failed' && stop.wentToLocation && (stop.classification === 'paid_elsewhere' || stop.manualCreditCents != null)) return 'attempt';
  if (stop.classification === 'failure' || stop.classification === 'manual_failure') return 'no_visit';
  return stop.payable ? 'replace' : null;
}

// Meta do bônus: entrega concluída que ficou com a taxa conta como realizada.
function countsAsRealized(item: Draft): boolean {
  return item.payable && item.classification === 'delivered';
}

// Meta do bônus: toda tentativa que falhou conta como falha, inclusive a que
// pagou taxa pela ida ao local. Cancelada pelo financeiro e não-pedido (mesmo com frete avulso) ficam fora.
function countsAsFailure(item: Draft): boolean {
  return item.status === 'failed' && !['cancelled', 'not_order', 'manual_service'].includes(item.classification);
}

function initialClassification(stop: WeeklyStopInput, orderKey: string | null): WeeklyClassification {
  if (!orderKey && !stop.cancelled && stop.manualCreditCents != null) return 'manual_service';
  if (stop.notOrder || !orderKey) return 'not_order';
  if (stop.status === 'open' || !STOP_STATUSES.includes(stop.status)) return 'open';
  if (stop.cancelled) return 'cancelled';
  if (stop.status === 'completed') return stop.manualCreditCents != null ? 'manual_redelivery' : 'delivered';
  if (stop.wentToLocation === true && stop.manualCreditCents != null) return 'manual_attempt';
  if (stop.wentToLocation === true) return foldText(stop.failureReason ?? '') === 'recusou' ? 'visited_refused' : 'visited_absent';
  return stop.manualCreditCents != null ? 'manual_failure' : 'failure';
}

function chronological(a: WeeklyStopInput, b: WeeklyStopInput): number {
  if (a.routeDate !== b.routeDate) return a.routeDate < b.routeDate ? -1 : 1;
  if (a.routeId !== b.routeId) return a.routeId < b.routeId ? -1 : 1;
  return a.sequence - b.sequence;
}

export function computeWeeklyStatement(input: WeeklyInput, policy: WeeklyPolicy = WEEKLY_POLICY_V1): WeeklyStatement {
  if (!isRouteDate(input.weekStart) || mondayOf(input.weekStart) !== input.weekStart) {
    throw new Error('weekly_invalid_week_start');
  }
  const weekEnd = addDays(input.weekStart, 6);
  for (const advance of input.advances) {
    if (!Number.isSafeInteger(advance.cents) || advance.cents < 0
      || !isRouteDate(advance.paidOn) || advance.paidOn < input.weekStart || advance.paidOn > weekEnd) {
      throw new Error('weekly_invalid_advance');
    }
  }
  for (const stop of input.stops) {
    const manual = stop.manualFeeCents;
    const credit = stop.manualCreditCents;
    if ((manual != null && (!Number.isSafeInteger(manual) || manual < 0 || manual > MAX_MANUAL_FEE_CENTS))
      || (credit != null && (!Number.isSafeInteger(credit) || credit <= 0 || credit > MAX_MANUAL_FEE_CENTS))) {
      throw new Error('weekly_invalid_manual_fee');
    }
  }
  const issues: WeeklyIssue[] = [];
  const seen = new Set<string>();
  const accepted: WeeklyStopInput[] = [];
  for (const stop of input.stops) {
    if (seen.has(stop.stopKey)) { issues.push({ code: 'duplicate_stop', stopKey: stop.stopKey }); continue; }
    seen.add(stop.stopKey);
    if (!isRouteDate(stop.routeDate) || stop.routeDate < input.weekStart || stop.routeDate > weekEnd) {
      issues.push({ code: 'stop_outside_week', stopKey: stop.stopKey });
      continue;
    }
    accepted.push(stop);
  }
  accepted.sort(chronological);

  const drafts: Draft[] = accepted.map(stop => {
    const orderKey = orderKeyOf(stop.orderNumber);
    const classification = initialClassification(stop, orderKey);
    if (classification === 'open' && !STOP_STATUSES.includes(stop.status)) issues.push({ code: 'unknown_status', stopKey: stop.stopKey });
    return {
      ...stop, orderKey, classification, payable: isExtraFee({ classification }), feeCents: 0, feeReason: null, paidElsewhereOn: null,
      unknownVisit: classification === 'failure' && stop.wentToLocation === null,
    };
  });

  const paidBefore = new Set(input.paidBefore.map(value => orderKeyOf(value)).filter((value): value is string => !!value));
  const byOrder = new Map<string, Draft[]>();
  for (const draft of drafts) {
    if (!draft.orderKey) continue;
    const list = byOrder.get(draft.orderKey) ?? [];
    list.push(draft);
    byOrder.set(draft.orderKey, list);
  }
  for (const [orderKey, list] of byOrder) {
    const candidates = list.filter(item => ['delivered', 'visited_absent', 'visited_refused'].includes(item.classification));
    // Sem baixa só recebe se nenhuma outra parada já levar o frete, inclusive em outra semana.
    for (const item of list) {
      if (item.status === 'open' && item.classification === 'open' && !item.cancelled && item.manualCreditCents != null) {
        item.classification = 'manual_open';
        candidates.push(item);
      }
    }
    const winner = paidBefore.has(orderKey) ? null :
      candidates.find(item => item.classification === 'delivered') ?? candidates[0];
    // Não deixar o adicional ganhar a taxa principal, mesmo na prévia de um só entregador.
    for (const item of list) {
      if (!isExtraFee(item)) continue;
      item.paidElsewhereOn = winner?.routeDate ?? null;
    }
    for (const item of candidates) {
      if (item === winner) { item.payable = true; continue; }
      item.classification = 'paid_elsewhere';
      item.paidElsewhereOn = winner ? winner.routeDate : null;
    }
  }

  for (const draft of drafts) {
    if (!draft.payable) continue;
    const manual = draft.classification === 'manual_open' || isExtraFee(draft)
      ? draft.manualCreditCents : draft.manualFeeCents;
    const fee = manual != null ? { cents: manual, reason: 'manual' as const } : stopFee(draft, policy);
    draft.feeCents = fee.cents;
    draft.feeReason = fee.reason;
  }

  const days: WeeklyDay[] = [];
  for (let offset = 0; offset < 7; offset++) {
    const date = addDays(input.weekStart, offset);
    const stops = drafts.filter(item => item.routeDate === date);
    if (!stops.length) continue;
    const payable = stops.filter(item => item.payable);
    const feesCents = payable.reduce((sum, item) => sum + (item.feeCents ?? 0), 0);
    // Um crédito financeiro isolado não cria dia trabalhado nem aumenta o bônus proporcional.
    const allowanceCents = payable.some(item => !isExtraFee(item) && item.classification !== 'manual_open')
      ? policy.allowancePerDayCents : 0;
    days.push({
      date, weekday: weekdayName(date),
      routeCodes: [...new Set(stops.map(item => item.routeCode ?? item.routeId))],
      stops, feesCents, allowanceCents, totalCents: feesCents + allowanceCents,
      paid: payable.length,
      realized: stops.filter(countsAsRealized).length,
      failures: stops.filter(countsAsFailure).length,
      cancelled: stops.filter(item => item.classification === 'cancelled').length,
      open: stops.filter(item => item.classification === 'open' || item.classification === 'manual_open'
        || (item.status === 'open' && item.classification === 'paid_elsewhere')).length,
      pendingFees: payable.filter(item => item.feeCents === null).length,
    });
  }

  const count = (classification: WeeklyClassification) => drafts.filter(item => item.classification === classification).length;
  const paid = drafts.filter(item => item.payable).length;
  const realized = drafts.filter(countsAsRealized).length;
  const failures = drafts.filter(countsAsFailure).length;
  const base = realized + failures;
  const daysWorked = days.filter(day => day.allowanceCents > 0).length;
  const bonusDays = Math.min(daysWorked, policy.bonusBaseDays);
  const targetMet = base > 0 && realized * 10000 >= policy.bonusTargetBasisPoints * base;
  const bonusCents = targetMet ? Math.round(policy.weeklyBonusCents * bonusDays / policy.bonusBaseDays) : 0;
  const feesCents = days.reduce((sum, day) => sum + day.feesCents, 0);
  const allowanceCents = days.reduce((sum, day) => sum + day.allowanceCents, 0);
  const advancesCents = input.advances.reduce((sum, advance) => sum + advance.cents, 0);
  const grossCents = feesCents + allowanceCents + bonusCents;
  const pendingFees = drafts.filter(item => item.payable && item.feeCents === null).length;
  const unknownVisits = drafts.filter(item => item.unknownVisit).length;

  return {
    policyVersion: policy.version,
    rules: {
      allowancePerDayCents: policy.allowancePerDayCents, weeklyBonusCents: policy.weeklyBonusCents,
      bonusBaseDays: policy.bonusBaseDays, bonusTargetBasisPoints: policy.bonusTargetBasisPoints,
    },
    weekStart: input.weekStart,
    weekEnd,
    days,
    totals: {
      feesCents, allowanceCents, bonusCents, grossCents, advancesCents,
      balanceCents: grossCents - advancesCents,
      paid, realized, failures,
      cancelled: count('cancelled'), open: days.reduce((sum, day) => sum + day.open, 0), paidElsewhere: count('paid_elsewhere'), notOrder: count('not_order'),
      pendingFees, unknownVisits, daysWorked, bonusDays,
      realizedBasisPoints: base > 0 ? Math.floor(realized * 10000 / base) : null,
      targetMet,
    },
    advances: input.advances.map(advance => ({ ...advance })),
    paidOrders: [...new Set(drafts.filter(claimsOrder).map(item => item.orderKey!))].sort(),
    provisional: pendingFees > 0 || unknownVisits > 0 || issues.some(issue => issue.code === 'unknown_status'),
    issues,
  };
}
