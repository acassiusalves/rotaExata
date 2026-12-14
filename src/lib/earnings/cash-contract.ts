// Contrato compartilhado (tela e servidor) do fechamento de caixa. Valores em centavos inteiros; datas 'AAAA-MM-DD'.
import { z } from 'zod';
import { isRouteDate } from './weekly.ts';

export const CASH_MAX_CENTS = 100_000_000;
const uuid = z.string().uuid();
const day = z.string().refine(isRouteDate, 'cash_invalid_day');

// Teto de entregas por recebimento (a tela manda as que o financeiro marcou).
export const CASH_RECEIVE_MAX_ITEMS = 300;

export type CashMethod = 'dinheiro' | 'pix';
export type CashRest = 'open' | 'waive';

// Uma entrega marcada: a chave da parada, o que faltava dela na tela (dueCents, a conferência de hoje: entrega inteira,
// nunca parte), o que o entregador trouxe por ela (cents), a forma como o dinheiro chegou e, só quando trouxe menos que o
// valor, o que fazer com o resto ('open' fica com o entregador, 'waive' não cobra). Trouxe igual ou mais: sem rest.
export const cashReceiveItemSchema = z.object({
  stopKey: z.string().min(1).max(300),
  dueCents: z.number().int().min(1).max(CASH_MAX_CENTS),
  cents: z.number().int().min(1).max(CASH_MAX_CENTS),
  method: z.enum(['dinheiro', 'pix']),
  rest: z.enum(['open', 'waive']).optional(),
}).strict().refine(item => (item.cents < item.dueCents) === (item.rest !== undefined), 'cash_invalid_rest');
export type CashReceiveItem = z.infer<typeof cashReceiveItemSchema>;

// Recebimento confirmado pelo financeiro, marcando entregas. O banco confere a data (início do controle até hoje) e cada
// item (entrega do entregador com exatamente dueCents faltando; senão earnings_cash_pending_changed); requestId
// repetido não grava duas vezes. O valor do recebimento é a soma dos cents dos itens (o que entrou de verdade).
export const cashReceiveSchema = z.object({
  kind: z.literal('receive'),
  driverId: uuid,
  items: z.array(cashReceiveItemSchema).min(1).max(CASH_RECEIVE_MAX_ITEMS)
    .refine(items => new Set(items.map(item => item.stopKey)).size === items.length, 'cash_duplicate_stop'),
  receivedOn: day,
  // Observação interna (o entregador não vê). Vazia ou só espaços vai como null.
  note: z.string().trim().max(300).nullable().optional(),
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

// Entrega em dinheiro guardada, na ordem do banco (dia da rota, horário com os sem horário por último, e chave). coveredCents
// é quanto dela os recebimentos que a marcaram já cobrem; settledOn é a maior data desses recebimentos quando cobrem a entrega
// inteira (null enquanto falta valor). receivedVia diz como as entregas foram repassadas: só Pix, só dinheiro, os dois
// ('misto') ou null sem recebimento que a marcou.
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
  receivedVia: CashMethod | 'misto' | null;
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

// Conta do entregador: pendingCents = coletado − recebido (negativo é crédito). openCents é o que falta das entregas
// (limitado ao valor de cada uma) e creditCents é o recebido ativo que sobrou sem entrega que o cubra (crédito a conferir).
// Coletas: as não quitadas de qualquer data e as quitadas dos últimos 60 dias. Recebimentos: os ativos dos últimos 60
// dias, do mais novo ao mais antigo.
export type CashLedger = {
  pendingCents: number;
  collectedCents: number;
  receivedCents: number;
  openCents: number;
  creditCents: number;
  collections: CashCollection[];
  receipts: CashReceipt[];
};

// Resposta de GET /api/driver/earnings/caixa. stale: as rotas não puderam ser lidas agora; a conta é a última cópia guardada.
export type CashDriverCash = CashLedger & { stale: boolean };

// Crédito a conferir: recebimento ativo que sobrou sem entrega que o cubra (a entrega mudou ou saiu do dinheiro depois de
// recebida). Os dados da entrega podem faltar.
export type CashCredit = {
  stopKey: string | null;
  routeDay: string | null;
  orderNumber: string | null;
  customerName: string | null;
  receivedOn: string;
  cents: number;
};

// Resposta de GET /api/financeiro/caixa?entregador=<uuid>: a conta com os créditos a conferir. O banco manda em receipts os
// recebimentos do financeiro (CashStaffReceipt, inclusive os desfeitos) para a tela anterior; a tela nova não usa e mostra os
// recebimentos na página de Recebidas.
export type CashDriverDetail = CashLedger & { credits: CashCredit[] };

export type CashDriverRow = {
  driverId: string;
  name: string;
  pendingCents: number;
  openCents: number;
  creditCents: number;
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
  // Parte do recebido hoje que veio por Pix.
  receivedTodayPixCents: number;
  drivers: CashDriverRow[];
  unlinked: CashUnlinked[];
  // Hora (ISO) da cópia mais antiga entre as semanas lidas; null se nenhuma semana pôde ser lida neste servidor.
  updatedAt: string | null;
  // true quando a leitura das rotas ou o sync falhou em alguma semana e a resposta usa a última cópia guardada.
  stale: boolean;
};

export type CashReceiveResult = { status: 'ok'; receiptId: string };
export type CashVoidResult = { status: 'ok' };

// Página de Recebidas: 20 por página, do mais novo ao mais antigo.
export const CASH_RECEIPTS_PAGE_SIZE = 20;
// Teto da página pedida, para o deslocamento caber num inteiro do banco.
const CASH_RECEIPTS_MAX_PAGE = 100_000;

// Página da URL: só dígitos ("1.5", "1e2", "0x10" e " 2" são recusados).
const receiptsPage = z.preprocess(
  value => (typeof value === 'string' && /^\d{1,7}$/.test(value) ? Number(value) : value),
  z.number().int().min(1).max(CASH_RECEIPTS_MAX_PAGE),
);

// Parâmetros de GET /api/financeiro/caixa?lista=recebidas (os valores chegam como texto da URL; os outros parâmetros são
// ignorados). Busca pelo nome do entregador, sem os espaços das pontas; vazia é recusada (a tela não manda o parâmetro).
export const cashReceiptsQuerySchema = z.object({
  lista: z.literal('recebidas'),
  busca: z.string().trim().min(1).max(100).optional(),
  pagina: receiptsPage.default(1),
});
export type CashReceiptsQuery = z.infer<typeof cashReceiptsQuerySchema>;

// Entrega de um recebimento, com os dados guardados no momento do recebimento: dueCents é o que faltava dela, cents o que
// entrou, method a forma e rest o que ficou decidido sobre a diferença (null quando não faltou nada).
export type CashReceiptItem = {
  stopKey: string;
  routeDay: string;
  routeCode: string | null;
  orderNumber: string | null;
  customerName: string | null;
  dueCents: number;
  cents: number;
  method: CashMethod;
  rest: CashRest | null;
};

// Recebimento na lista de Recebidas, inclusive os desfeitos (voidedAt preenchido). Os desfeitos antigos podem vir sem itens.
export type CashListReceipt = CashStaffReceipt & { driverId: string; driverName: string | null; items: CashReceiptItem[] };

// Resposta de GET /api/financeiro/caixa?lista=recebidas. total conta todas as linhas (ativas e desfeitas) com a busca.
export type CashReceiptsPage = {
  page: number;
  pageSize: typeof CASH_RECEIPTS_PAGE_SIZE;
  total: number;
  rows: CashListReceipt[];
};
