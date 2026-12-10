// Contrato compartilhado (tela e servidor) do fechamento de caixa. Valores em centavos inteiros; datas 'AAAA-MM-DD'.
import { z } from 'zod';
import { isRouteDate } from './weekly.ts';

export const CASH_MAX_CENTS = 100_000_000;
const uuid = z.string().uuid();
const day = z.string().refine(isRouteDate, 'cash_invalid_day');

// Recebimento confirmado pelo financeiro. O banco confere a data (início do controle até hoje), o pendente esperado
// (tela desatualizada) e o valor (até o pendente); requestId repetido não grava duas vezes.
export const cashReceiveSchema = z.object({
  kind: z.literal('receive'),
  driverId: uuid,
  cents: z.number().int().min(1).max(CASH_MAX_CENTS),
  receivedOn: day,
  // Observação interna (o entregador não vê). Vazia ou só espaços vai como null.
  note: z.string().trim().max(300).nullable().optional(),
  expectedPendingCents: z.number().int().safe(),
  requestId: uuid,
}).strict();

// Desfazer um recebimento: só admin e sócio, com motivo.
export const cashVoidSchema = z.object({
  kind: z.literal('void'),
  receiptId: uuid,
  reason: z.string().trim().min(1).max(600),
}).strict();

export const cashCommandSchema = z.discriminatedUnion('kind', [cashReceiveSchema, cashVoidSchema]);
export type CashReceiveInput = z.infer<typeof cashReceiveSchema>;
export type CashVoidInput = z.infer<typeof cashVoidSchema>;
export type CashCommand = z.infer<typeof cashCommandSchema>;

// Entrega em dinheiro guardada, na ordem do abatimento (mais antiga primeiro). coveredCents é quanto dela já foi repassado;
// settledOn é a data do recebimento que a completou (null enquanto falta valor).
export type CashCollection = {
  stopKey: string;
  routeDay: string;
  routeCode: string | null;
  orderNumber: string | null;
  customerName: string | null;
  deliveredAt: string | null;
  cents: number;
  coveredCents: number;
  settledOn: string | null;
};

// Recebimento como o entregador vê: só data e valor.
export type CashReceipt = { receivedOn: string; cents: number };

// Recebimento como o financeiro vê, inclusive os desfeitos.
export type CashStaffReceipt = CashReceipt & {
  id: string;
  note: string | null;
  createdByName: string | null;
  createdAt: string;
  voidedAt: string | null;
  voidReason: string | null;
  voidedByName: string | null;
};

// Conta do entregador: pendingCents = coletado − recebido (negativo é crédito). Coletas: as não quitadas de qualquer data
// e as quitadas dos últimos 60 dias. Recebimentos: os ativos dos últimos 60 dias, do mais novo ao mais antigo.
export type CashLedger = {
  pendingCents: number;
  collectedCents: number;
  receivedCents: number;
  collections: CashCollection[];
  receipts: CashReceipt[];
};

// Resposta de GET /api/driver/earnings/caixa. stale: as rotas não puderam ser lidas agora; a conta é a última cópia guardada.
export type CashDriverCash = CashLedger & { stale: boolean };

// Resposta de GET /api/financeiro/caixa?entregador=<uuid>: a conta com os recebimentos do financeiro (com os desfeitos).
export type CashDriverDetail = Omit<CashLedger, 'receipts'> & { receipts: CashStaffReceipt[] };

export type CashDriverRow = {
  driverId: string;
  name: string;
  pendingCents: number;
  // Entregas ainda não totalmente repassadas e o dia da rota da mais antiga delas.
  pendingCount: number;
  oldestPendingDay: string | null;
  lastReceipt: CashReceipt | null;
};

// Entregador sem conta vinculada com dinheiro nas semanas lidas agora (não fica guardado; aviso da tela). As semanas com
// entregador sem conta são relidas a cada abertura (recheckWeeks) até a conta ser vinculada, então o aviso não some.
export type CashUnlinked = { sourceUid: string; name: string; count: number; cents: number };

// Resposta de GET /api/financeiro/caixa.
export type CashOverview = {
  enabled: true;
  startDay: string;
  today: string;
  // Semanas desde o início que nunca foram lidas por inteiro, em ordem crescente (depois da leitura desta resposta).
  missingWeeks: string[];
  // Semanas lidas que tinham entrega de entregador sem conta vinculada, da mais nova para a mais antiga (depois da leitura
  // desta resposta). O servidor relê essas semanas a cada abertura, dentro do teto de 10 semanas.
  recheckWeeks: string[];
  receivedTodayCents: number;
  receivedTodayCount: number;
  drivers: CashDriverRow[];
  unlinked: CashUnlinked[];
  // Hora (ISO) da cópia mais antiga entre as semanas lidas; null se nenhuma semana pôde ser lida neste servidor.
  updatedAt: string | null;
  // true quando a leitura das rotas ou o sync falhou em alguma semana e a resposta usa a última cópia guardada.
  stale: boolean;
};

export type CashReceiveResult = { status: 'ok'; receiptId: string };
export type CashVoidResult = { status: 'ok' };

// Listas do caixa por período (abas Entregas e Recebimentos): 50 linhas por página, período de até 93 dias contando o
// primeiro e o último dia.
export const CASH_LIST_PAGE_SIZE = 50;
export const CASH_LIST_MAX_DAYS = 93;
// Teto da página pedida, para o deslocamento caber num inteiro do banco.
export const CASH_LIST_MAX_PAGE = 100_000;

// Página da URL: só dígitos ("1.5", "1e2", "0x10" e " 2" são recusados).
const listPage = z.preprocess(
  value => (typeof value === 'string' && /^\d{1,7}$/.test(value) ? Number(value) : value),
  z.number().int().min(1).max(CASH_LIST_MAX_PAGE),
);

// Parâmetros de GET /api/financeiro/caixa?lista=... (os valores chegam como texto da URL; os outros parâmetros são
// ignorados). A busca vale só para as entregas; a situação também. O limite de 93 dias é conferido no servidor, com
// erro próprio (earnings_cash_period_too_long).
export const cashListQuerySchema = z.object({
  lista: z.enum(['entregas', 'recebimentos']),
  de: day,
  ate: day,
  situacao: z.enum(['aberto', 'repassado', 'todas']).default('todas'),
  entregador: uuid.optional(),
  // Número do pedido ou nome do cliente, sem os espaços das pontas; vazia é recusada (a tela não manda o parâmetro).
  busca: z.string().trim().min(1).max(100).optional(),
  pagina: listPage.default(1),
}).refine(query => query.de <= query.ate, 'cash_invalid_period');
export type CashListQuery = z.infer<typeof cashListQuerySchema>;

// Campos comuns das duas páginas. from e to são o período efetivo, depois do corte pela data de início (startDay) e por
// hoje; se o período pedido cai todo fora dessa janela, from > to e a página vem vazia.
export type CashListPageInfo = {
  page: number;
  pageSize: typeof CASH_LIST_PAGE_SIZE;
  // true quando a leitura das rotas ou o sync de alguma semana do período falhou e a lista usa a última cópia guardada.
  // Sempre false nos recebimentos (não dependem das rotas).
  stale: boolean;
  from: string;
  to: string;
  startDay: string;
};

// Entrega em dinheiro na lista do período. Em aberto quando coveredCents < cents (inclusive a parcial); repassada quando
// coveredCents = cents.
export type CashListDelivery = CashCollection & { driverId: string; driverName: string };

// Resposta de GET /api/financeiro/caixa?lista=entregas. total conta as linhas com o filtro de situação (é a base da
// paginação); counts e os totais em centavos seguem período, entregador e busca, mas ignoram a situação. openCents soma o
// que falta das abertas; settledCents, o valor das repassadas. counts.partial conta as abertas com parte repassada
// (0 < coveredCents < cents): collectedCents = openCents + settledCents + o que já foi repassado dessas entregas.
export type CashDeliveriesPage = CashListPageInfo & {
  total: number;
  counts: { open: number; settled: number; all: number; partial: number };
  openCents: number;
  settledCents: number;
  collectedCents: number;
  deliveries: number;
  drivers: number;
  rows: CashListDelivery[];
};

// Recebimento na lista do período, inclusive os desfeitos (voidedAt preenchido).
export type CashListReceipt = CashStaffReceipt & { driverId: string; driverName: string };

// Resposta de GET /api/financeiro/caixa?lista=recebimentos. total conta todas as linhas (ativas e desfeitas); activeCount
// e activeCents contam só as ativas.
export type CashReceiptsPage = CashListPageInfo & {
  total: number;
  activeCount: number;
  activeCents: number;
  voidedCount: number;
  rows: CashListReceipt[];
};
