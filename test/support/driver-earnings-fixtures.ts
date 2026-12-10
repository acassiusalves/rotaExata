// Dados de exemplo das telas de ganhos do entregador (tarefas 4 a 6 da etapa 3).
import type { DriverWallet } from '../../src/lib/earnings/driver-wallet.ts';
import { WEEKLY_RULE_IN_FORCE_V1 } from '../../src/lib/earnings/weekly-rule.ts';
import type { WeeklyDriverPage, WeeklyDriverWeek } from '../../src/lib/earnings/weekly-contract.ts';
import { computeWeeklyStatement, WEEKLY_POLICY_V1, type WeeklyStopInput } from '../../src/lib/earnings/weekly.ts';

export function week(partial: Partial<WeeklyDriverWeek> & Pick<WeeklyDriverWeek, 'weekStart'>): WeeklyDriverWeek {
  return { status: 'closed', provisional: false, revision: 1, grossCents: null, balanceCents: 0, closedAt: null, payout: null, ...partial };
}

// Ordem do banco: week_start decrescente.
export const wallet: DriverWallet = {
  today: '2026-12-09',
  weeks: [
    week({ weekStart: '2026-12-07', status: 'draft', provisional: true, revision: 0, grossCents: 38500, balanceCents: 38500 }),
    week({ weekStart: '2026-11-30', grossCents: 102000, balanceCents: 92000, closedAt: '2026-12-08T13:00:00Z' }),
    week({ weekStart: '2026-11-23', balanceCents: 81200, closedAt: '2026-11-30T13:00:00Z', payout: { paidOn: '2026-12-02', method: 'pix', cents: 81200 } }),
    week({ weekStart: '2026-11-16', balanceCents: 50000, closedAt: '2026-11-24T13:00:00Z', payout: { paidOn: '2026-11-30', method: 'pix', cents: 50000 } }),
    week({ weekStart: '2026-11-09', balanceCents: -2000, closedAt: '2026-11-17T13:00:00Z' }),
  ],
  advances: [{ id: 'adv-1', weekStart: '2026-11-30', paidOn: '2026-12-03', cents: 10000 }],
};
export const weekByStart = (start: string) => wallet.weeks.find(item => item.weekStart === start)!;

const stop = (routeDate: string, sequence: number, overrides: Partial<WeeklyStopInput> = {}): WeeklyStopInput => ({
  stopKey: 'r-' + routeDate + '|' + sequence, routeId: 'r-' + routeDate, routeCode: 'LNS-' + routeDate.slice(8), routeDate, sequence,
  orderNumber: 'P' + routeDate.slice(8) + sequence, city: 'Goiânia', neighborhood: 'Setor Bueno', status: 'completed', failureReason: null,
  wentToLocation: null, cancelled: false, notOrder: false, distanceMeters: 3000, distanceNeedsReview: false, ...overrides,
});

// Semana de 30/11 com paradas de segunda a sexta; quinta tem uma falha com ida ao local (conta como realizada) e uma sem ida (falha). Cada entregue em Goiânia perto paga R$ 7,00.
export const statement = computeWeeklyStatement({
  weekStart: '2026-11-30',
  stops: [
    stop('2026-11-30', 0), stop('2026-11-30', 1),
    stop('2026-12-01', 0), stop('2026-12-01', 1), stop('2026-12-01', 2),
    stop('2026-12-02', 0), stop('2026-12-02', 1),
    stop('2026-12-03', 0), stop('2026-12-03', 1), stop('2026-12-03', 2), stop('2026-12-03', 3),
    stop('2026-12-03', 4, { status: 'failed', failureReason: 'ausente', wentToLocation: true }),
    stop('2026-12-03', 5, { status: 'failed', failureReason: 'endereco_incorreto', wentToLocation: false }),
    ...[0, 1, 2, 3, 4, 5, 6, 7].map(sequence => stop('2026-12-04', sequence)),
  ],
  advances: [{ id: 'adv-1', paidOn: '2026-12-03', cents: 10000, note: null }],
  paidBefore: [],
}, WEEKLY_POLICY_V1);

export const page: WeeklyDriverPage = {
  weeks: wallet.weeks,
  closing: { weekStart: '2026-11-30', status: 'closed', revision: 1, statement, updatedAt: '2026-12-08T13:00:00Z', closedAt: '2026-12-08T13:00:00Z' },
  rule: WEEKLY_RULE_IN_FORCE_V1,
  payout: null,
  adjustedVisits: [],
};

// Dia com uma entrega, uma falha com ida ao local (Goiânia, 9100 m) e uma falha sem ida (tarefa 5).
const threeStops = computeWeeklyStatement({
  weekStart: '2026-11-30',
  stops: [
    stop('2026-12-03', 0),
    stop('2026-12-03', 1, { status: 'failed', failureReason: 'ausente', wentToLocation: true, distanceMeters: 9100, neighborhood: 'Jardim América' }),
    stop('2026-12-03', 2, { status: 'failed', failureReason: 'endereco_incorreto', wentToLocation: false }),
  ],
  advances: [], paidBefore: [],
}, WEEKLY_POLICY_V1);
export const threeStopDay = threeStops.days.find(day => day.date === '2026-12-03')!;

// Prévia da semana atual (07/12): dois pedidos sem distância (taxa a confirmar), uma entrega paga; o bônus fica de fora.
function liveOf(stops: WeeklyStopInput[]): WeeklyDriverPage {
  const raw = computeWeeklyStatement({ weekStart: '2026-12-07', stops, advances: [], paidBefore: [] }, WEEKLY_POLICY_V1);
  const grossCents = raw.totals.feesCents + raw.totals.allowanceCents;
  const live = { ...raw, totals: { ...raw.totals, bonusCents: 0, grossCents, balanceCents: grossCents - raw.totals.advancesCents } };
  return {
    weeks: [week({ weekStart: '2026-12-07', status: 'draft', provisional: true, revision: 0, grossCents, balanceCents: grossCents, live: true }), ...wallet.weeks.slice(1)],
    closing: { weekStart: '2026-12-07', status: 'draft', revision: 0, statement: live, updatedAt: '2026-12-09T17:32:00.000Z', closedAt: null },
    rule: WEEKLY_RULE_IN_FORCE_V1, payout: null, adjustedVisits: [], live: { computedAt: '2026-12-09T17:32:00.000Z' },
  };
}
export const liveWeekPage = liveOf([
  stop('2026-12-07', 0),
  stop('2026-12-07', 1, { distanceMeters: null, distanceNeedsReview: true }),
  stop('2026-12-07', 2, { distanceMeters: null, distanceNeedsReview: true }),
]);
export const emptyLiveWeekPage = liveOf([]);

// Dia da prévia com uma entrega e uma parada ainda sem resultado (tarefa 6).
const openLive = computeWeeklyStatement({
  weekStart: '2026-12-07',
  stops: [stop('2026-12-08', 0), stop('2026-12-08', 1, { status: 'open' })],
  advances: [], paidBefore: [],
}, WEEKLY_POLICY_V1);
export const liveOpenDay = openLive.days.find(day => day.date === '2026-12-08')!;
