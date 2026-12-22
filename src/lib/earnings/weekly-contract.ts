// Contrato compartilhado (tela e servidor) do fechamento semanal.
import type { WeeklyRuleInForce } from './weekly-rule.ts';
import { z } from 'zod';
import { foldText, isRouteDate, MAX_MANUAL_FEE_CENTS, mondayOf, type WeeklyClassification, type WeeklyStatement, type WeeklyStopResult } from './weekly.ts';

export const weekStartSchema = z.string().refine(value => isRouteDate(value) && mondayOf(value) === value, 'weekly_invalid_week_start');
const routeDate = z.string().refine(isRouteDate);
const uuid = z.string().uuid();
const reason = z.string().trim().min(1).max(600);
export const weeklyPayoutMethods = ['pix', 'bank_transfer', 'cash', 'other'] as const;
export type WeeklyPayoutMethod = typeof weeklyPayoutMethods[number];
export const weeklyPayoutMethodLabel: Record<WeeklyPayoutMethod, string> = { pix: 'Pix', bank_transfer: 'Transferência', cash: 'Dinheiro', other: 'Outro' };
// Texto do pagamento desfeito no histórico; banco anterior ao SQL 12 não manda quem desfez.
export function weeklyPayoutVoidNote(row: Pick<WeeklyPayoutRow, 'voidedByName' | 'voidReason'>): string {
  const who = row.voidedByName?.trim();
  return (who ? `desfeito por ${who}` : 'desfeito') + `: “${row.voidReason ?? ''}”`;
}
const sourceUid = z.string().min(1).max(128).regex(/^[^\s/\\]+$/);
const stopKey = z.string().min(3).max(300);
const addressKeyField = z.string().min(3).max(300);

export const weeklyCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('measure_distances'), weekStart: weekStartSchema, limit: z.number().int().min(1).max(25).default(25) }).strict(),
  z.object({ action: z.literal('set_distance'), weekStart: weekStartSchema, addressKey: addressKeyField, distanceMeters: z.number().int().min(0).max(1000000), reason }).strict(),
  z.object({
    action: z.literal('set_fee'), weekStart: weekStartSchema, sourceUid, stopKey, reason,
    // no_visit: falha sem ida ao local; no_order: parada sem número de pedido (a única sem expectedOrder).
    mode: z.enum(['replace', 'attempt', 'unconfirmed', 'redelivery', 'no_visit', 'no_order']),
    cents: z.number().int().min(0).max(MAX_MANUAL_FEE_CENTS).nullable(),
    expectedOrder: z.string().min(1).max(100).nullable(), expectedFee: z.number().int().nonnegative().nullable(),
    expectedUpdatedAt: z.string().max(64).nullable(),
    expectedRelated: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }).strict(),
  z.object({
    action: z.literal('set_mark'), weekStart: weekStartSchema, sourceUid, stopKey,
    cancelled: z.boolean(), notOrder: z.boolean(), wentToLocation: z.boolean().nullable(),
    // O comando grava a marcação inteira: a taxa manual (R$ 0,00 a R$ 1.000,00) é nula quando o cliente não a envia.
    manualFeeCents: z.number().int().min(0).max(MAX_MANUAL_FEE_CENTS).nullable().default(null), reason,
  }).strict(),
  z.object({
    action: z.literal('add_advance'), weekStart: weekStartSchema, sourceUid, paidOn: routeDate,
    cents: z.number().int().min(1).max(100000000), note: z.string().trim().max(300).nullable(), requestId: uuid,
  }).strict(),
  z.object({ action: z.literal('void_advance'), weekStart: weekStartSchema, advanceId: uuid, reason }).strict(),
  z.object({ action: z.literal('save'), weekStart: weekStartSchema, sourceUid, expectedRevision: z.number().int().min(0), close: z.boolean() }).strict(),
  z.object({ action: z.literal('reopen'), weekStart: weekStartSchema, sourceUid, expectedRevision: z.number().int().min(1), reason }).strict(),
  // O valor pago nunca vem do cliente: o banco usa o total do extrato fechado.
  z.object({
    action: z.literal('pay_week'), weekStart: weekStartSchema, sourceUid, expectedRevision: z.number().int().min(1),
    method: z.enum(weeklyPayoutMethods), paidOn: routeDate, reference: z.string().trim().max(200).nullable(), requestId: uuid,
  }).strict(),
  z.object({ action: z.literal('void_payout'), weekStart: weekStartSchema, payoutId: uuid, reason }).strict(),
  // Conferência com o entregador: conferir, marcar divergência (com motivo) ou desfazer (pending) um lote de pedidos.
  z.object({
    action: z.literal('set_reviews'), weekStart: weekStartSchema, sourceUid,
    stopKeys: z.array(stopKey).min(1).max(300), status: z.enum(['confirmed', 'disputed', 'pending']),
    note: z.string().trim().max(600).nullable().default(null),
  }).strict(),
]).superRefine((command, context) => {
  if (command.action === 'set_fee' && command.mode !== 'replace' && command.cents === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['cents'], message: 'weekly_credit_needs_positive_fee' });
  }
  if (command.action === 'set_fee' && command.mode === 'redelivery' && command.cents !== null && !command.expectedRelated) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['expectedRelated'], message: 'weekly_redelivery_needs_source' });
  }
  if (command.action === 'set_fee' && (command.mode === 'no_order') !== (command.expectedOrder === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['expectedOrder'], message: 'weekly_fee_order_mismatch' });
  }
  if (command.action === 'set_reviews' && command.status === 'disputed' && !command.note) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['note'], message: 'weekly_dispute_needs_note' });
  }
  if (command.action === 'pay_week' && command.paidOn < command.weekStart) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['paidOn'], message: 'weekly_payout_before_week' });
  }
});
export type WeeklyCommand = z.infer<typeof weeklyCommandSchema>;

export type WeeklyMark = {
  stopKey: string; driverId: string; cancelled: boolean; notOrder: boolean; wentToLocation: boolean | null;
  manualFeeCents: number | null; reason: string; updatedAt: string;
};
export type AddressDistance = {
  addressKey: string; distanceMeters: number | null; status: 'measured' | 'failed' | 'manual';
  travelMode: 'TWO_WHEELER' | 'DRIVE' | 'MANUAL'; cepDivergent: boolean; geocodedCep: string | null; measuredAt: string;
};
// Leitura ao vivo da semana atual do entregador: só o que a prévia precisa, sem motivo da marcação nem nota do adiantamento.
export type WeeklyLiveMark = Pick<WeeklyMark, 'stopKey' | 'cancelled' | 'notOrder' | 'wentToLocation' | 'manualFeeCents'>;
export type WeeklyLiveDistance = Pick<AddressDistance, 'addressKey' | 'distanceMeters' | 'status' | 'travelMode' | 'cepDivergent'>;
export type WeeklyLiveContext = {
  firstWeek: string | null; marks: WeeklyLiveMark[]; distances: WeeklyLiveDistance[];
  advances: { id: string; paidOn: string; cents: number }[]; paidElsewhere: string[];
};
export type WeeklyDriverLive = { computedAt: string };
export type WeeklyAdvanceRow = { id: string; driverId: string; paidOn: string; cents: number; note: string | null; voidedAt: string | null };
// Conferência gravada de um pedido: a taxa e a situação conferidas valem enquanto a parada não mudar.
export type WeeklyReviewRow = {
  driverId: string; stopKey: string; status: 'confirmed' | 'disputed'; feeCents: number | null; classification: string;
  note: string | null; actorName: string | null; updatedAt: string;
};
export type WeeklyPayoutRow = {
  id: string; driverId: string; closingId: string; closingRevision: number; cents: number; method: WeeklyPayoutMethod;
  reference: string | null; paidOn: string; actorName: string | null; createdAt: string; voidedAt: string | null; voidReason: string | null;
  voidedByName?: string | null;
};
export type WeeklyClosingRow = {
  id: string; driverId: string; status: 'draft' | 'closed'; revision: number; statement: WeeklyStatement;
  closedAt: string | null; updatedAt: string;
  // Já foi fechada alguma vez (inclui a reaberta): continua dona dos pedidos do último extrato salvo.
  closedBefore?: boolean;
};
export type WeeklyContext = {
  enabled: boolean;
  firstWeek: string | null;
  drivers: { sourceUid: string; driverId: string; name: string }[];
  marks: WeeklyMark[];
  distances: AddressDistance[];
  advances: WeeklyAdvanceRow[];
  closings: WeeklyClosingRow[];
  // Pedidos pagos em outra semana fechada ou reaberta depois de fechar (antes ou depois desta, até 8 semanas):
  // não pagam de novo nesta.
  paidBefore: string[];
  // Conferências da semana (sem linha = a conferir). Banco anterior à conferência não manda o campo.
  reviews?: WeeklyReviewRow[];
  // Pagamentos da semana, inclusive os desfeitos; banco anterior ao SQL 11 não manda o campo.
  payouts?: WeeklyPayoutRow[];
  // Regra em vigor na semana (definição ainda não validada). Nula sem versão publicada; banco anterior às regras não manda.
  rule?: { version: number; effectiveWeek: string; definition: unknown } | null;
};
// Por que um endereço está em "Endereços a revisar" (vazio: está resolvido).
export type WeeklyAddressReason = 'not_measured' | 'maps_failed' | 'route_alert' | 'pins_apart' | 'cep_divergent' | 'measured_by_car';
export type WeeklyAddressRow = {
  addressKey: string; stopKeys: string[]; street: string; cep: string; city: string;
  distanceMeters: number | null; status: AddressDistance['status'] | 'missing';
  travelMode: AddressDistance['travelMode'] | null; cepDivergent: boolean;
  reasons: WeeklyAddressReason[];
  // Alerta que a rota registrou para o endereço quando foi montada, com os textos dele.
  routeAlert: 'grave' | 'conferir' | null;
  routeIssues: string[];
};
// Dados da parada lidos da rota na hora, só para a tela do financeiro: não entram no extrato gravado nem na tela do entregador.
export type WeeklyStopDetail = {
  customerName: string | null; address: string | null; driverNotes: string | null;
  // Hora em que o entregador registrou a entrega ou a falha, fotos do app e saída da rota depois da tentativa (ISO).
  recordedAt: string | null; deliveryPhotoUrl: string | null; attemptPhotoUrl: string | null; removedFromRouteAt: string | null;
};
// Trajeto da loja até a parada, para o diálogo "Ver no mapa" (mesmo destino e mesma consulta ao Google da medição).
export type WeeklyRouteTrace = {
  stopKey: string;
  orderNumber: string | null;
  address: string | null;
  city: string | null;
  status: 'traced' | 'failed';
  travelMode: 'TWO_WHEELER' | 'DRIVE';
  destination: { lat: number; lng: number } | null;
  destinationSource: 'route_point' | 'address';
  // Na ordem do Google: a primeira é a que ele sugere ao abrir o Maps; shortestIndex é a usada na taxa.
  routes: { distanceMeters: number; durationSeconds: number | null; encodedPolyline: string | null }[];
  shortestIndex: number | null;
  measured: { distanceMeters: number | null; status: AddressDistance['status']; travelMode: AddressDistance['travelMode'] } | null;
  failure: string | null;
};
// Status de conferência de um pedido na tela. "changed": foi conferido, mas a taxa ou a situação mudaram depois.
export type WeeklyStopReview = {
  status: 'pending' | 'confirmed' | 'disputed';
  changed: boolean;
  actorName: string | null;
  updatedAt: string | null;
  note: string | null;
};
export type WeeklyReviewSummary = { total: number; confirmed: number; pending: number; disputed: number };
// Somente na conferência financeira. Nunca gravar no extrato compartilhado com o entregador.
export type WeeklyFeeSource = {
  driverName: string; routeDate: string; routeCode: string | null; feeCents: number | null; extra: boolean;
};
export type WeeklyRelatedFees = { items: WeeklyFeeSource[]; version: string };
export type WeeklyDriverView = {
  sourceUid: string;
  driverId: string | null;
  name: string;
  statement: WeeklyStatement;
  frozen: boolean;
  closing: Omit<WeeklyClosingRow, 'statement' | 'driverId'> | null;
  marks: WeeklyMark[];
  advances: WeeklyAdvanceRow[];
  // Créditos excepcionais indexados pela parada original. Motivos só para o financeiro.
  credits?: Record<string, Pick<WeeklyMark, 'manualFeeCents' | 'reason' | 'updatedAt'>>;
  relatedFees?: Record<string, WeeklyRelatedFees>;
  // Pagamentos do entregador na semana, inclusive os desfeitos.
  payouts: WeeklyPayoutRow[];
  addresses: WeeklyAddressRow[];
  stopDetails: Record<string, WeeklyStopDetail>;
  reviews: Record<string, WeeklyStopReview>;
  reviewSummary: WeeklyReviewSummary;
};
// Pagamento não desfeito do fechamento atual (um pagamento de fechamento anterior não vale para o reaberto).
export function activePayout(driver: Pick<WeeklyDriverView, 'payouts' | 'closing'>): WeeklyPayoutRow | null {
  const closing = driver.closing;
  if (!closing) return null;
  return driver.payouts.find(payout => payout.closingId === closing.id && payout.voidedAt === null) ?? null;
}
export type WeeklyWeekView = {
  weekStart: string; weekEnd: string; enabled: boolean; firstWeek: string | null;
  drivers: WeeklyDriverView[]; missingDistances: number;
  feeHistoryUnavailable?: boolean;
  // Regra usada nesta semana (extratos fechados guardam a versão com que foram calculados).
  rule: WeeklyRuleInForce;
};
export type WeeklyDriverPayout = { paidOn: string; method: WeeklyPayoutMethod; cents: number };
// grossCents nulo: banco sem o SQL 12.
export type WeeklyDriverWeek = {
  weekStart: string; status: 'draft' | 'closed'; provisional: boolean; revision: number;
  grossCents: number | null; balanceCents: number; closedAt: string | null; payout: WeeklyDriverPayout | null;
  live?: true;
};
export type WeeklyDriverPage = {
  weeks: WeeklyDriverWeek[];
  closing: { weekStart: string; status: 'draft' | 'closed'; revision: number; statement: WeeklyStatement; updatedAt: string; closedAt: string | null } | null;
  rule: WeeklyRuleInForce;
  payout: WeeklyDriverPayout | null;
  adjustedVisits: string[];
  live?: WeeklyDriverLive | null;
};

// Motivos de falha gravados pelo app do entregador (src/components/delivery/delivery-confirmation-dialog.tsx).
const failureReasonLabel: Record<string, string> = {
  ausente: 'Cliente ausente',
  recusou: 'Cliente recusou',
  endereco_incorreto: 'Endereço incorreto',
  outro: 'Outro motivo',
};

export type WeeklyStopSituation = {
  // Resultado da entrega no app: decide a cor, mesmo quando a taxa é paga.
  outcome: 'delivered' | 'failed' | 'open';
  label: 'Entregue' | 'Falhou' | 'Sem resultado';
  // Motivo que o entregador escolheu ao registrar a falha.
  reason: string | null;
  // Efeito no pagamento; warn quando ainda falta o financeiro decidir.
  detail: string | null;
  warn: boolean;
};

// Coluna "Situação": o que aconteceu com a entrega e o que isso faz com a taxa, numa célula só.
export function weeklyStopSituation(
  stop: Pick<WeeklyStopResult, 'status' | 'failureReason' | 'classification' | 'unknownVisit' | 'paidElsewhereOn'>,
): WeeklyStopSituation {
  const outcome = stop.status === 'completed' ? 'delivered' : stop.status === 'failed' ? 'failed' : 'open';
  const raw = outcome === 'failed' ? stop.failureReason?.trim() : null;
  const reason = raw ? failureReasonLabel[foldText(raw)] ?? raw : null;
  const label = outcome === 'delivered' ? 'Entregue' : outcome === 'failed' ? 'Falhou' : 'Sem resultado';
  const paidOn = stop.paidElsewhereOn ? stop.paidElsewhereOn.slice(8, 10) + '/' + stop.paidElsewhereOn.slice(5, 7) : null;
  const detail: Record<WeeklyClassification, string | null> = {
    delivered: null,
    visited_absent: 'Foi ao local, taxa paga',
    visited_refused: 'Foi ao local, taxa paga',
    failure: stop.unknownVisit ? 'Ida ao local a confirmar' : 'Não foi ao local, sem taxa',
    paid_elsewhere: paidOn ? 'Frete em ' + paidOn : 'Frete contabilizado em outro fechamento',
    manual_attempt: 'Frete adicional pela tentativa',
    manual_redelivery: 'Frete adicional de reentrega',
    manual_open: 'Frete manual sem baixa',
    manual_failure: 'Frete avulso, sem ida ao local',
    manual_service: 'Frete avulso, parada sem pedido',
    open: null,
    cancelled: 'Cancelada, fora da conta',
    not_order: 'Não é pedido, sem taxa',
  };
  return { outcome, label, reason, detail: detail[stop.classification], warn: stop.classification === 'failure' && stop.unknownVisit };
}

// Motivo do R$ 0,00 na coluna Frete. Nulo quando a coluna Situação já explica (cancelada, frete em outra parada, ida a confirmar).
export function unpaidReason(stop: Pick<WeeklyStopResult, 'classification' | 'unknownVisit' | 'orderKey'>): string | null {
  if (stop.classification === 'failure') return stop.unknownVisit ? null : 'Não foi ao local';
  if (stop.classification === 'not_order') return stop.orderKey ? 'Não é pedido' : 'Sem número de pedido';
  return null;
}

// Caixa de detalhes da parada: ida ao local (só falha), efeito na taxa e na meta do bônus.
export type WeeklyStopFacts = {
  visit: { answer: 'Sim' | 'Não' | 'Não informado'; source: string } | null;
  fee: { cents: number | null; note: string };
  goal: string;
};
const pendingFeeNote: Record<string, string> = { missing_distance: 'distância a medir', city_not_in_policy: 'cidade fora da tabela' };

export function weeklyStopFacts(
  stop: Pick<WeeklyStopResult, 'status' | 'wentToLocation' | 'classification' | 'payable' | 'feeCents' | 'feeReason' | 'paidElsewhereOn' | 'unknownVisit'>,
  mark: Pick<WeeklyMark, 'wentToLocation'> | null,
): WeeklyStopFacts {
  const visit = stop.status !== 'failed' ? null : {
    answer: stop.wentToLocation === true ? 'Sim' as const : stop.wentToLocation === false ? 'Não' as const : 'Não informado' as const,
    source: mark && mark.wentToLocation !== null ? 'Ajustado pelo financeiro'
      : stop.wentToLocation !== null ? 'Informado pelo entregador no app' : 'O entregador não informou no app',
  };
  const paidOn = stop.paidElsewhereOn ? stop.paidElsewhereOn.slice(8, 10) + '/' + stop.paidElsewhereOn.slice(5, 7) : null;
  const fee = stop.payable
    ? stop.feeCents === null
      ? { cents: null, note: 'A confirmar: ' + (pendingFeeNote[stop.feeReason ?? ''] ?? 'taxa sem valor definido') }
      : { cents: stop.feeCents, note: stop.feeReason === 'manual' ? 'taxa manual' : stop.feeReason === 'fixed_city' ? 'taxa fixa da cidade' : 'pela distância' }
    : {
      cents: null,
      note: {
        paid_elsewhere: paidOn ? 'Frete na outra parada do mesmo pedido em ' + paidOn : 'Frete contabilizado em outro fechamento',
        failure: stop.unknownVisit ? 'Sem taxa até confirmar a ida ao local' : 'Sem taxa: o entregador não foi até o local',
        cancelled: 'Sem taxa: cancelada ou culpa do cliente',
        not_order: 'Sem taxa: não é pedido',
        open: 'Sem taxa: entrega sem resultado',
      }[stop.classification as string] ?? 'Sem taxa',
    };
  const goal = stop.classification === 'delivered' && stop.payable ? 'Conta como realizada'
    : stop.classification === 'manual_redelivery' ? 'O adicional de reentrega não altera a meta'
    : stop.classification === 'visited_absent' || stop.classification === 'visited_refused' || stop.classification === 'manual_attempt' ? 'Conta como falha (a taxa é paga pela ida ao local)'
      : stop.classification === 'failure' || stop.classification === 'manual_failure' ? 'Conta como falha'
        : stop.classification === 'paid_elsewhere' ? (stop.status === 'failed' ? 'Conta como falha' : 'Não conta: o pedido já conta na outra parada')
          : 'Não conta';
  return { visit, fee, goal };
}

// Contagem do dia pelo resultado no app: falha com ida ao local é paga, mas conta como falha na meta do bônus.
export function weeklyOutcomeCounts(stops: Pick<WeeklyStopResult, 'status' | 'classification' | 'wentToLocation'>[]) {
  const counted = stops.filter(stop => !['cancelled', 'not_order', 'manual_service'].includes(stop.classification));
  const failed = counted.filter(stop => stop.status === 'failed');
  return {
    delivered: counted.filter(stop => stop.status === 'completed').length,
    failed: failed.length,
    visited: failed.filter(stop => stop.wentToLocation === true).length,
    open: counted.filter(stop => stop.status === 'open').length,
    cancelled: stops.filter(stop => stop.classification === 'cancelled').length,
  };
}
