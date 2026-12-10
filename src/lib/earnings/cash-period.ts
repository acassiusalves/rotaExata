// Período e filtros das abas Entregas e Recebimentos do fechamento de caixa. Funções puras, sem React nem servidor (o node
// --test importa); datas como texto AAAA-MM-DD em São Paulo ("hoje" e a data de início vêm da visão do caixa).
import { CASH_LIST_MAX_DAYS, CASH_LIST_PAGE_SIZE, type CashDeliveriesPage, type CashListPageInfo, type CashReceiptsPage } from './cash-contract.ts';
import { cashDaysSince } from './cash-text.ts';
import { addDays, isRouteDate, mondayOf } from './weekly.ts';

export const CASH_PRESETS = ['hoje', 'semana', 'semana-passada', 'mes', 'mes-passado'] as const;
export type CashPreset = (typeof CASH_PRESETS)[number];
export type CashRange = { from: string; to: string };
// Período escolhido: um dos atalhos (calculado a partir de hoje) ou datas personalizadas.
export type CashPeriod = { preset: CashPreset } | { preset: 'custom'; from: string; to: string };
export type CashSituation = 'aberto' | 'repassado' | 'todas';

// Atalhos de período. A semana vai de segunda a domingo; "Esta semana" e "Este mês" terminam hoje.
export function cashPresetRange(preset: CashPreset, today: string): CashRange {
  const monday = mondayOf(today);
  const firstOfMonth = today.slice(0, 8) + '01';
  const lastOfPrevious = addDays(firstOfMonth, -1);
  switch (preset) {
    case 'hoje': return { from: today, to: today };
    case 'semana': return { from: monday, to: today };
    case 'semana-passada': return { from: addDays(monday, -7), to: addDays(monday, -1) };
    case 'mes': return { from: firstOfMonth, to: today };
    case 'mes-passado': return { from: lastOfPrevious.slice(0, 8) + '01', to: lastOfPrevious };
  }
}

// Corta o período na data de início do controle e em hoje. clamped diz que o início foi cortado (a tela mostra "O controle
// começa em ..."); o fim depois de hoje é cortado sem aviso. Período todo antes do início fica com from > to: nada a listar.
export function clampCashRange(range: CashRange, startDay: string, today: string): CashRange & { clamped: boolean } {
  const from = range.from < startDay ? startDay : range.from;
  const to = range.to > today ? today : range.to;
  return { from, to, clamped: from !== range.from };
}

// Dias do período, contando o primeiro e o último.
export function cashRangeDays(range: CashRange): number {
  return cashDaysSince(range.from, range.to) + 1;
}

export function cashPeriodRange(period: CashPeriod, today: string): CashRange {
  return period.preset === 'custom' ? { from: period.from, to: period.to } : cashPresetRange(period.preset, today);
}

// O período pedido, o efetivo (depois do corte) e se dá para listar: vazio quando cai todo fora da janela do controle;
// longo demais acima de 93 dias (o servidor recusa).
export function cashListWindow(period: CashPeriod, startDay: string, today: string) {
  const requested = cashPeriodRange(period, today);
  const { clamped, ...range } = clampCashRange(requested, startDay, today);
  const empty = range.from > range.to;
  return { requested, range, clamped, empty, tooLong: !empty && cashRangeDays(range) > CASH_LIST_MAX_DAYS };
}

// Datas personalizadas: as duas válidas, a inicial antes da final, e até 93 dias depois do corte.
export function cashCustomProblem(range: CashRange, startDay: string, today: string): 'missing' | 'order' | 'too_long' | null {
  if (!isRouteDate(range.from) || !isRouteDate(range.to)) return 'missing';
  if (range.from > range.to) return 'order';
  return cashListWindow({ preset: 'custom', ...range }, startDay, today).tooLong ? 'too_long' : null;
}

// Filtros das abas novas, guardados pela tela: o período e o entregador valem para as duas abas; a situação e a busca, só
// para Entregas. Cada aba tem a sua página.
export type CashListFilters = {
  period: CashPeriod;
  driverId: string | null;
  situacao: CashSituation;
  search: string;
  deliveriesPage: number;
  receiptsPage: number;
};
export const initialCashListFilters: CashListFilters = {
  period: { preset: 'semana' }, driverId: null, situacao: 'todas', search: '', deliveriesPage: 1, receiptsPage: 1,
};

// Trocar qualquer filtro volta as duas abas para a página 1.
export function cashListChange(filters: CashListFilters, change: Partial<CashListFilters>): CashListFilters {
  const next = { ...filters, ...change };
  const filtered = 'period' in change || 'driverId' in change || 'situacao' in change || 'search' in change;
  return filtered ? { ...next, deliveriesPage: 1, receiptsPage: 1 } : next;
}

// Parâmetros de GET /api/financeiro/caixa?lista=... A busca vazia fica de fora (o servidor recusa busca vazia); situação e
// busca só vão nas entregas.
export function cashListQuery(params: {
  lista: 'entregas' | 'recebimentos'; range: CashRange; page: number; driverId: string | null; situacao: CashSituation; search: string;
}): string {
  const query = new URLSearchParams({ lista: params.lista, de: params.range.from, ate: params.range.to });
  if (params.lista === 'entregas') query.set('situacao', params.situacao);
  if (params.driverId) query.set('entregador', params.driverId);
  const search = params.search.trim().slice(0, 100).trim();
  if (params.lista === 'entregas' && search) query.set('busca', search);
  query.set('pagina', String(params.page));
  return query.toString();
}

const emptyInfo = (range: CashRange, startDay: string): CashListPageInfo =>
  ({ page: 1, pageSize: CASH_LIST_PAGE_SIZE, stale: false, from: range.from, to: range.to, startDay });

// Páginas vazias do período todo fora da janela do controle (a tela não pede nada ao servidor).
export function emptyCashDeliveries(range: CashRange, startDay: string): CashDeliveriesPage {
  return {
    ...emptyInfo(range, startDay), total: 0, counts: { open: 0, settled: 0, all: 0, partial: 0 },
    openCents: 0, settledCents: 0, collectedCents: 0, deliveries: 0, drivers: 0, rows: [],
  };
}

export function emptyCashReceipts(range: CashRange, startDay: string): CashReceiptsPage {
  return { ...emptyInfo(range, startDay), total: 0, activeCount: 0, activeCents: 0, voidedCount: 0, rows: [] };
}
