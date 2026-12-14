import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { defaultPagePermissions, getAllPages } from '../src/lib/permissions.ts';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

type Props = Record<string, unknown>;
type Component = (props: Props) => unknown;
const options = { bundle: true, external: ['react', 'react-dom'], mainFields: ['module', 'main'], platform: 'node', format: 'cjs', jsx: 'automatic', write: false };
function load(code: string) {
  const module = { exports: {} as Record<string, Component> };
  runInNewContext(code, { module, exports: module.exports, require, process, crypto });
  return module.exports;
}
function bundle(file: string) {
  return load(esbuild.buildSync({ ...options, entryPoints: [resolve(file)] }).outputFiles[0].text);
}
const render = (node: unknown) => (renderToStaticMarkup(node) as string).replace(/\u00a0/g, ' ');
// Só o texto, sem as tags (partes escondidas na tela, como "Entregue às", continuam no texto lido).
const text = (html: string) => html.replace(/<[^>]+>/g, '');

const openTab = bundle('src/components/earnings/cash-open-tab.tsx');
const CashOpenView = openTab.CashOpenView;
const cashOpenDrivers = openTab.cashOpenDrivers as unknown as (drivers: unknown[]) => { driverId: string }[];
const cashMark = openTab.cashMark as unknown as (previous: Record<string, string[]>, driverId: string, stopKeys: string[], on: boolean) => Record<string, string[]>;

const ids = {
  lucas: '11111111-1111-4111-8111-111111111111',
  marcos: '22222222-2222-4222-8222-222222222222',
  joana: '33333333-3333-4333-8333-333333333333',
  paula: '44444444-4444-4444-8444-444444444444',
  rafael: '55555555-5555-4555-8555-555555555555',
};
// Hoje é sexta, 11/12 (a prévia aprovada).
const overview = {
  enabled: true, startDay: '2026-12-01', today: '2026-12-11', missingWeeks: [], recheckWeeks: [], receivedTodayCents: 18000, receivedTodayPixCents: 0, receivedTodayCount: 1,
  drivers: [
    { driverId: ids.lucas, name: 'Lucas Barreto', pendingCents: 28070, openCents: 28070, creditCents: 0, pendingCount: 4, oldestPendingDay: '2026-12-08', lastReceipt: null },
    { driverId: ids.marcos, name: 'Marcos Silva', pendingCents: 16590, openCents: 16590, creditCents: 0, pendingCount: 3, oldestPendingDay: '2026-12-09', lastReceipt: { receivedOn: '2026-12-10', cents: 12000 } },
    { driverId: ids.joana, name: 'Joana Lima', pendingCents: 9200, openCents: 9200, creditCents: 0, pendingCount: 2, oldestPendingDay: '2026-12-10', lastReceipt: { receivedOn: '2026-12-11', cents: 18000 } },
    // Em dia e sem crédito: fica fora do Em aberto.
    { driverId: ids.paula, name: 'Paula Reis', pendingCents: 0, openCents: 0, creditCents: 0, pendingCount: 0, oldestPendingDay: null, lastReceipt: { receivedOn: '2026-12-09', cents: 5000 } },
    // Só crédito a conferir: aparece, sem Receber tudo.
    { driverId: ids.rafael, name: 'Rafael Torres', pendingCents: -1200, openCents: 0, creditCents: 1200, pendingCount: 0, oldestPendingDay: null, lastReceipt: { receivedOn: '2026-12-09', cents: 21000 } },
  ],
  unlinked: [{ sourceUid: 'u-paulo', name: 'Paulo Henrique Rocha', count: 2, cents: 9600 }],
  updatedAt: '2026-12-11T17:32:00.000Z', stale: false,
};

// Cenário da Task 1 (horários de São Paulo, UTC-3): terça 08/12 com P5173 e P5180, quarta 09/12 com P5197 e P5205.
const item = (stopKey: string, routeDay: string, routeCode: string, orderNumber: string, customerName: string, deliveredAt: string | null, cents: number,
  coveredCents = 0, settledOn: string | null = null) => ({ stopKey, routeDay, routeCode, orderNumber, customerName, deliveredAt, cents, coveredCents, settledOn });
const d1 = item('d1', '2026-12-08', 'LNS-0442-B', 'P5173', 'Renata Alves', '2026-12-08T13:20:00Z', 9690);
const d2 = item('d2', '2026-12-08', 'LNS-0442-B', 'P5180', 'Adriana Lopes', '2026-12-08T14:05:00Z', 6690);
const d3 = item('d3', '2026-12-09', 'LNS-0444-B', 'P5197', 'Helena Prado', '2026-12-09T17:10:00Z', 700);
const d4 = item('d4', '2026-12-09', 'LNS-0444-B', 'P5205', 'Simone Rocha', '2026-12-09T19:45:00Z', 10990);
const paid = <T extends { cents: number }>(c: T) => ({ ...c, coveredCents: c.cents, settledOn: '2026-12-11' });
const ledger = (collections: ReturnType<typeof item>[], extra: Props = {}) => {
  const openCents = collections.reduce((sum, c) => sum + c.cents - c.coveredCents, 0);
  return { status: 'ready', detail: { pendingCents: openCents, collectedCents: 0, receivedCents: 0, openCents, creditCents: 0, collections, receipts: [], credits: [], ...extra } };
};
// Cena 1: tudo em aberto (fora de ordem de propósito).
const scene1 = ledger([d2, d4, d1, d3]);
// Cena 3: terça recebida; quarta com as duas em aberto.
const scene3 = ledger([paid(d1), paid(d2), d3, d4]);
// Cena 4: P5197 recebida; P5173 recebida por R$ 96,90 e o valor subiu para R$ 107,00 depois.
const scene4 = ledger([{ ...d1, cents: 10700, coveredCents: 9690 }, d2, paid(d3), d4]);

const noop = () => {};
const view = (props: Props = {}) => render(React.createElement(CashOpenView, {
  overview, query: '', expanded: null, details: {}, selections: {}, busy: false,
  onQuery: noop, onToggle: noop, onSelect: noop, onClear: noop, onReceive: noop, ...props,
}));
const row = (html: string, driverId: string) => {
  const found = html.match(new RegExp('<tr[^>]*data-driver="' + driverId + '"[\\s\\S]*?</tr>'));
  assert.ok(found, 'linha ' + driverId);
  return found[0];
};
// O painel aberto vem logo depois da linha do entregador e vai até a linha do próximo entregador.
const panel = (html: string, driverId: string) => {
  const start = html.indexOf('data-ledger="' + driverId + '"');
  assert.ok(start > 0, 'painel ' + driverId);
  const end = html.indexOf('data-driver="', start);
  return html.slice(start, end < 0 ? undefined : end);
};
// O código empacotado roda em outro contexto: objetos dele viram objetos comuns para comparar.
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const drivers = (html: string) => [...html.matchAll(/data-driver="([^"]+)"/g)].map(m => m[1]);
const lucasOpen = (state: unknown, selection?: string[]) => panel(view({
  expanded: ids.lucas, details: { [ids.lucas]: state }, selections: selection ? { [ids.lucas]: selection } : {},
}), ids.lucas);

test('indicadores: em aberto com os entregadores (soma do em aberto), recebido hoje e pendente mais antigo', () => {
  const html = view();
  assert.match(html, /Em aberto com os entregadores/);
  assert.match(html, /R\$ 538,60/);
  assert.match(html, /3 entregadores com dinheiro em aberto/);
  assert.match(html, /Recebido hoje/);
  assert.match(html, /R\$ 180,00/);
  assert.match(html, /Tudo em dinheiro · 1 recebimento confirmado/);
  assert.match(html, /Pendente mais antigo/);
  assert.match(html, /Lucas Barreto · há 3 dias/);
  const none = view({ overview: { ...overview, drivers: [overview.drivers[3]], receivedTodayCents: 0, receivedTodayPixCents: 0, receivedTodayCount: 0 } });
  assert.match(none, /Nenhum entregador com dinheiro em aberto/);
  assert.match(none, /Nenhum recebimento hoje/);
  assert.match(none, /Nada pendente/);
});

test('só entram entregadores com algo em aberto ou crédito; o crédito sem nada em aberto não tem Receber tudo', () => {
  const html = view();
  assert.deepEqual(drivers(html), [ids.lucas, ids.marcos, ids.joana, ids.rafael]);
  assert.ok(!html.includes('Paula Reis'));
  assert.deepEqual(cashOpenDrivers(overview.drivers).map(d => d.driverId), [ids.lucas, ids.marcos, ids.joana, ids.rafael]);
  assert.match(html, /3 entregadores com dinheiro em aberto · 1 com crédito a conferir/);
  const rafael = row(html, ids.rafael);
  assert.match(rafael, /R\$ 12,00 a conferir/);
  assert.ok(!rafael.includes('Receber tudo'), rafael);
  // Sem os chips A repassar, Em dia e Todos.
  assert.ok(!html.includes('aria-pressed'));
  assert.equal((html.match(/>Receber tudo</g) ?? []).length, 3);
  const lucas = row(html, ids.lucas);
  assert.match(lucas, /Lucas Barreto/);
  assert.match(lucas, />4</);
  assert.match(lucas, /Terça, 08\/12[\s\S]*há 3 dias/);
  assert.match(lucas, /R\$ 280,70/);
  assert.match(lucas, /Nenhum ainda/);
  assert.match(lucas, /aria-label="Abrir as entregas de Lucas Barreto"/);
  const marcos = row(html, ids.marcos);
  assert.match(marcos, /10\/12 · R\$ 120,00/);
  assert.ok(!marcos.includes('há 2 dias'), marcos);
  assert.match(row(html, ids.joana), /Hoje · R\$ 180,00/);
  // Em aberto e crédito ao mesmo tempo: o valor, o selo do crédito e o Receber tudo.
  const both = { ...overview, drivers: [{ ...overview.drivers[0], creditCents: 500 }] };
  const mixed = row(view({ overview: both }), ids.lucas);
  assert.match(mixed, /R\$ 280,70[\s\S]*R\$ 5,00 a conferir/);
  assert.match(mixed, />Receber tudo</);
  // A visão sem os campos novos (banco antigo): o pendente positivo fica em aberto e o negativo é crédito; zero fica fora.
  const legacy = { ...overview, drivers: [{ driverId: ids.paula, name: 'Paula Reis', pendingCents: 0, pendingCount: 0, oldestPendingDay: null, lastReceipt: null }] };
  assert.match(view({ overview: legacy }), /Nenhum entregador com dinheiro em aberto\./);
  const old = view({ overview: { ...overview, drivers: [
    { driverId: ids.lucas, name: 'Lucas Barreto', pendingCents: 11690, pendingCount: 2, oldestPendingDay: '2026-12-09', lastReceipt: null },
    { driverId: ids.rafael, name: 'Rafael Torres', pendingCents: -700, pendingCount: 0, oldestPendingDay: null, lastReceipt: null },
    { driverId: ids.paula, name: 'Paula Reis', pendingCents: 0, pendingCount: 0, oldestPendingDay: null, lastReceipt: null },
  ] } });
  assert.deepEqual(drivers(old), [ids.lucas, ids.rafael]);
  assert.match(old, /R\$ 116,90/);
  assert.match(old, /1 entregador com dinheiro em aberto · 1 com crédito a conferir/);
  assert.match(row(old, ids.lucas), />Receber tudo</);
  assert.ok(!row(old, ids.lucas).includes('a conferir'));
  assert.match(row(old, ids.rafael), /R\$ 7,00 a conferir/);
  assert.ok(!row(old, ids.rafael).includes('Receber tudo'));
  assert.deepEqual(cashOpenDrivers([{ pendingCents: 11690 }, { pendingCents: -700 }, { pendingCents: 0 }] as unknown[]).length, 2);
});

test('busca sem acento e sem diferença de maiúsculas; vazio e busca sem resultado', () => {
  assert.deepEqual(drivers(view({ query: 'LÚCAS' })), [ids.lucas]);
  assert.deepEqual(drivers(view({ query: 'joána  lima' })), [ids.joana]);
  // Quem está em dia não aparece nem na busca.
  assert.match(view({ query: 'Paula' }), /Nenhum entregador com esse nome\./);
  assert.match(view({ overview: { ...overview, drivers: [overview.drivers[3]] } }), /Nenhum entregador com dinheiro em aberto\./);
});

test('avisos: entregador sem conta, leitura desatualizada e semanas que faltam ler', () => {
  const html = view();
  assert.match(html, /Paulo Henrique Rocha recebeu R\$ 96,00 em dinheiro em 2 entregas, mas não tem conta vinculada\./);
  assert.match(html, /Vincule a conta em Motoristas para confirmar o recebimento\./);
  assert.ok(!view({ overview: { ...overview, unlinked: [] } }).includes('conta vinculada'));
  assert.ok(!html.includes('desatualizados'));
  const stale = view({ overview: { ...overview, stale: true, missingWeeks: ['2026-11-30', '2026-12-07'] } });
  assert.match(stale, /Os valores podem estar desatualizados\./);
  assert.match(stale, /Ainda falta ler 2 semanas desde o início do controle\. Atualize a tela para continuar\./);
});

test('linha aberta: dias do mais novo ao mais antigo, entregas pelo horário, Receber o dia e o total de cada dia', () => {
  const html = lucasOpen(scene1);
  const wed = html.indexOf('Quarta, 09/12');
  const tue = html.indexOf('Terça, 08/12');
  assert.ok(wed > 0 && wed < tue, [wed, tue].join(','));
  const order = ['P5197', 'P5205', 'P5173', 'P5180'].map(code => html.indexOf('>' + code + '<'));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.ok(order[0] > wed && order[2] > tue);
  assert.equal((html.match(/>Receber o dia</g) ?? []).length, 2);
  assert.match(text(html), /2 entregas em aberto · R\$ 116,90/);
  assert.match(text(html), /2 entregas em aberto · R\$ 163,80/);
  assert.match(text(html), /Entregue às 14:10/);
  assert.match(text(html), /Entregue às 16:45/);
  assert.match(html, /Helena Prado/);
  assert.match(html, /LNS-0444-B/);
  assert.match(html, /R\$ 7,00/);
  // Nada recebido nesses dias, nada parcial e nada marcado: sem aviso, sem "Falta" e sem barra.
  assert.ok(!html.includes('já recebida'));
  assert.ok(!html.includes('Falta'));
  assert.ok(!html.includes('Confirmar recebimento de'));
  assert.match(html, /aria-checked="false"[^>]*aria-label="Marcar o dia Quarta, 09\/12"/);
  assert.match(html, /aria-checked="false"[^>]*aria-label="Marcar a entrega P5197"/);
  // Entregas sem pedido: o rótulo da caixa leva o cliente e o horário, para cada uma ser diferente.
  const noOrder = lucasOpen(ledger([{ ...d3, orderNumber: null }, { ...d4, orderNumber: null }]));
  assert.match(noOrder, /aria-label="Marcar a entrega sem pedido de Helena Prado às 14:10"/);
  assert.match(noOrder, /aria-label="Marcar a entrega sem pedido de Simone Rocha às 16:45"/);
});

test('linha aberta: o dia avisa as entregas já recebidas e a entrega com valor maior mostra o que falta', () => {
  const html = lucasOpen(scene4);
  assert.match(html, /1 entrega deste dia já recebida \(R\$ 7,00\)/);
  // A P5197 recebida sai do Em aberto.
  assert.ok(!html.includes('P5197'));
  assert.match(html, /Falta R\$ 10,10/);
  assert.match(text(html), /1 entrega em aberto · R\$ 109,90/);
  assert.match(text(html), /2 entregas em aberto · R\$ 77,00/);
  // O aviso de já recebidas só aparece no dia que tem.
  assert.equal((html.match(/já recebida/g) ?? []).length, 1);
});

test('marcação: dia com uma de duas marcadas fica parcial, e a barra mostra o marcado e o que fica em aberto', () => {
  const html = lucasOpen(scene3, ['d3']);
  assert.match(html, /aria-checked="mixed"[^>]*aria-label="Marcar o dia Quarta, 09\/12"/);
  assert.match(html, /aria-checked="true"[^>]*aria-label="Marcar a entrega P5197"/);
  assert.match(html, /aria-checked="false"[^>]*aria-label="Marcar a entrega P5205"/);
  // A terça já recebida não aparece.
  assert.ok(!html.includes('Terça, 08/12'));
  assert.match(text(html), /1 entrega marcada · R\$ 7,00 · fica em aberto R\$ 109,90/);
  assert.match(html, />Limpar</);
  assert.match(html, />Confirmar recebimento de R\$ 7,00</);
  // O dia inteiro marcado fica cheio; chave que não está mais em aberto não conta.
  const full = lucasOpen(scene3, ['d3', 'd4', 'd1']);
  assert.match(full, /aria-checked="true"[^>]*aria-label="Marcar o dia Quarta, 09\/12"/);
  assert.match(text(full), /2 entregas marcadas · R\$ 116,90 · fica em aberto R\$ 0,00/);
  // Sem marcação, sem barra.
  for (const selection of [undefined, [], ['d1']]) {
    const empty = lucasOpen(scene3, selection);
    assert.ok(!empty.includes('marcada'), String(selection));
    assert.ok(!empty.includes('Confirmar recebimento de'), String(selection));
  }
});

test('marcação: a barra soma o que falta das marcadas, inclusive de entrega recebida em parte', () => {
  // scene4: P5173 de R$ 107,00 com R$ 96,90 já cobertos (falta R$ 10,10); P5180 em aberto por R$ 66,90.
  const html = lucasOpen(scene4, ['d1', 'd2']);
  assert.match(text(html), /2 entregas marcadas · R\$ 77,00 · fica em aberto R\$ 109,90/);
  assert.match(html, />Confirmar recebimento de R\$ 77,00</);
});

test('marcar e desmarcar entregas de um entregador', () => {
  const one = cashMark({}, ids.lucas, ['d3'], true);
  assert.deepEqual(plain(one), { [ids.lucas]: ['d3'] });
  // "Marcar o dia" com uma já marcada marca as que faltam, sem repetir.
  const day = cashMark(one, ids.lucas, ['d3', 'd4'], true);
  assert.deepEqual(plain(day), { [ids.lucas]: ['d3', 'd4'] });
  assert.deepEqual(plain(cashMark(day, ids.lucas, ['d3', 'd4'], false)), { [ids.lucas]: [] });
  // A marcação de um entregador não mexe na de outro, e o original não muda.
  assert.deepEqual(plain(cashMark(day, ids.joana, ['j1'], true)), { [ids.lucas]: ['d3', 'd4'], [ids.joana]: ['j1'] });
  assert.deepEqual(plain(one), { [ids.lucas]: ['d3'] });
});

test('linha aberta com crédito: o aviso e as linhas de cada recebimento a conferir; conta sem os campos novos não quebra', () => {
  const credits = [
    { stopKey: 'r1', routeDay: '2026-12-08', orderNumber: 'P5150', customerName: 'Cliente', receivedOn: '2026-12-09', cents: 700 },
    { stopKey: null, routeDay: null, orderNumber: null, customerName: null, receivedOn: '2026-12-09', cents: 500 },
  ];
  const state = { status: 'ready', detail: { pendingCents: -1200, collectedCents: 0, receivedCents: 1200, openCents: 0, creditCents: 1200, collections: [], receipts: [], credits } };
  const html = panel(view({ expanded: ids.rafael, details: { [ids.rafael]: state } }), ids.rafael);
  assert.match(html, /R\$ 12,00 foram recebidos de entregas que mudaram depois do recebimento\. Se o dinheiro voltou para o entregador, desfaça o recebimento em Recebidas\./);
  assert.match(html, /Pedido P5150 · recebido em 09\/12 · R\$ 7,00/);
  assert.match(html, /Recebimento sem entrega · recebido em 09\/12 · R\$ 5,00/);
  assert.match(html, /Nenhuma entrega em aberto\./);
  assert.ok(!html.includes('Receber o dia'));
  // Com entregas em aberto, o aviso vem junto com os dias.
  const lucas = lucasOpen(ledger([d3, d4], { creditCents: 700, credits: [credits[0]] }));
  assert.match(lucas, /R\$ 7,00 foram recebidos de entregas que mudaram/);
  assert.match(lucas, />Receber o dia</);
  // Conta sem credits, openCents e creditCents (servidor antigo): sem aviso, sem quebrar.
  const { credits: _c, openCents: _o, creditCents: _r, ...legacy } = scene1.detail;
  const old = lucasOpen({ status: 'ready', detail: legacy });
  assert.ok(!old.includes('a conferir') && !old.includes('foram recebidos'), old);
  assert.match(old, />Receber o dia</);
  // Conta antiga com pendente negativo: o crédito aparece (sem a lista, que o banco antigo não manda).
  const credit = lucasOpen({ status: 'ready', detail: { ...legacy, pendingCents: -700, collections: [] } });
  assert.match(credit, /R\$ 7,00 foram recebidos de entregas que mudaram/);
});

test('linha aberta carregando e com erro', () => {
  assert.match(lucasOpen({ status: 'loading' }), /Carregando as entregas/);
  assert.match(panel(view({ expanded: ids.lucas }), ids.lucas), /Carregando as entregas/);
  const failed = lucasOpen({ status: 'error', message: 'Falhou aqui.' });
  assert.match(failed, /role="alert"[^>]*>Falhou aqui\./);
});

// Diálogos (portal) abertos no lugar, para o teste ler o conteúdo da janela; o menu também troca o Next e a sessão.
const stubs: Record<string, string> = {
  'next/navigation': "export const usePathname = () => '/financeiro/fechamento-de-caixa'; export const useRouter = () => ({ push() {} });",
  'next/link': "import * as React from 'react'; export default function Link({ href, children, ...rest }) { return React.createElement('a', { href, ...rest }, children); }",
  'next/image': "import * as React from 'react'; export default function Image({ src, alt }) { return React.createElement('img', { src, alt }); }",
  '@/components/staff/staff-session': "export function useLayoutIdentity() { return { user: null, userRole: 'admin', signOut() {}, canNavigate: () => true }; }",
  // O menu do celular fica numa gaveta (portal); aqui ela abre no lugar para o teste ler os itens.
  '@/components/ui/sheet': "import * as React from 'react'; const Pass = ({ children }) => React.createElement(React.Fragment, null, children);"
    + ' export const Sheet = Pass, SheetTrigger = Pass, SheetContent = Pass, SheetHeader = Pass, SheetTitle = Pass, SheetDescription = Pass;',
  '@/components/ui/dialog': "import * as React from 'react'; const Pass = ({ children }) => React.createElement(React.Fragment, null, children);"
    + ' export const Dialog = Pass, DialogTrigger = Pass, DialogContent = Pass, DialogHeader = Pass, DialogFooter = Pass, DialogTitle = Pass,'
    + ' DialogDescription = Pass, DialogClose = Pass;',
};
async function stubbed(file: string, name: string) {
  const result = await esbuild.build({ ...options, entryPoints: [resolve(file)], plugins: [{ name: 'stubs', setup(build: {
    onResolve: (o: { filter: RegExp }, f: (a: { path: string }) => unknown) => void;
    onLoad: (o: { filter: RegExp; namespace: string }, f: (a: { path: string }) => unknown) => void;
  }) {
    build.onResolve({ filter: /^(next\/(navigation|link|image)|@\/components\/staff\/staff-session|@\/components\/ui\/(sheet|dialog))$/ }, args => ({ path: args.path, namespace: 'stub' }));
    build.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: process.cwd() }));
  } }] });
  return load(result.outputFiles[0].text)[name];
}

const lucasRow = overview.drivers[0];
async function dialog(props: Props) {
  const Dialog = await stubbed('src/components/earnings/cash-receive-dialog.tsx', 'CashReceiveDialog');
  return render(React.createElement(Dialog, {
    receiving: { driverId: ids.lucas, stopKeys: ['d1', 'd2'] }, driver: lucasRow, ledger: scene1,
    startDay: overview.startDay, today: overview.today, busy: false, onClose: noop, onRetry: noop,
    post: async () => ({ ok: false, message: 'teste', code: null }), ...props,
  }));
}

test('janela: as entregas do dia com o total, o que fica em aberto, o botão com o valor e o campo Recebido de cada entrega', async () => {
  const html = await dialog({});
  assert.match(html, /Confirmar recebimento/);
  assert.match(html, /Lucas Barreto · 2 entregas · R\$ 163,80/);
  const tue = html.indexOf('Terça, 08/12');
  assert.ok(tue > 0);
  assert.match(html.slice(tue), /LNS-0442-B[\s\S]*R\$ 163,80[\s\S]*P5173[\s\S]*Renata Alves[\s\S]*R\$ 96,90[\s\S]*P5180[\s\S]*Adriana Lopes[\s\S]*R\$ 66,90/);
  // Só as marcadas entram na janela.
  assert.ok(!html.includes('P5197') && !html.includes('Helena Prado'), html);
  assert.match(text(html), /Depois deste recebimento fica em aberto: Quarta, 09\/12 · 2 entregas · R\$ 116,90/);
  assert.match(html, />Confirmar R\$ 163,80</);
  // Data do recebimento (hoje por padrão, do início do controle até hoje) e observação; nenhum campo de valor.
  assert.match(html, /type="date"[^>]*min="2026-12-01"[^>]*max="2026-12-11"[^>]*value="2026-12-11"/);
  assert.match(html, /Observação/);
  // Cada entrega vem com o campo Recebido (valor da entrega) e a forma Dinheiro marcada.
  assert.match(html, /aria-label="Recebido de P5173"[^>]*value="96,90"|value="96,90"[^>]*aria-label="Recebido de P5173"/);
  assert.match(html, /inputMode="decimal"|inputmode="decimal"/);
  // Entrega não some no celular: linha e cabeçalho usam o mesmo modelo de colunas com mínimo de 9rem, e a lista rola para o lado.
  const template = 'grid-cols-[minmax(9rem,1fr)_5.5rem_8.5rem_9.5rem]';
  const headerAt = html.indexOf('sticky top-0');
  assert.ok(headerAt > 0 && html.slice(headerAt, html.indexOf('>', headerAt)).includes(template));
  assert.match(html, /<div class="grid items-center gap-2 grid-cols-\[minmax\(9rem,1fr\)_5\.5rem_8\.5rem_9\.5rem\]">/);
  assert.ok(!html.includes('minmax(0,1fr)_5.5rem'));
  assert.match(html, /class="max-h-\[45vh\] overflow-auto /);
  assert.ok(html.includes('min-w-[35.5rem]'));
  assert.match(html, /<form[^>]*class="min-w-0 space-y-4"/);
  assert.match(html, /role="group"[^>]*aria-label="Forma de P5173"/);
  assert.match(html, /aria-pressed="true"[^>]*>(?:<svg[^>]*>.*?<\/svg>)?Dinheiro</);
  assert.match(html, /aria-pressed="false"[^>]*>(?:<svg[^>]*>.*?<\/svg>)?Pix</);
  // Receber tudo: todas as entregas em aberto, e nada fica.
  const all = await dialog({ receiving: { driverId: ids.lucas, stopKeys: 'all' } });
  assert.match(all, /Lucas Barreto · 4 entregas · R\$ 280,70/);
  assert.match(all, />Confirmar R\$ 280,70</);
  assert.match(all, /Depois deste recebimento não fica nada em aberto\./);
  assert.ok(all.indexOf('Quarta, 09/12') < all.indexOf('Terça, 08/12'));
});

// A janela com rascunhos iniciais (só para teste): o formulário interno é exportado.
async function form(initialDrafts: Props, props: Props = {}) {
  const ReceiveForm = await stubbed('src/components/earnings/cash-receive-dialog.tsx', 'ReceiveForm');
  return render(React.createElement(ReceiveForm, {
    receiving: { driverId: ids.lucas, stopKeys: ['d1', 'd2'] }, driver: lucasRow, ledger: scene1, initialDrafts,
    startDay: overview.startDay, today: overview.today, busy: false, onClose: noop, onRetry: noop,
    post: async () => ({ ok: false, message: 'teste', code: null }), ...props,
  }));
}

test('janela: a mais mostra a linha verde e o total sobe; mais que o dobro avisa sem impedir', async () => {
  const html = await form({ d1: { text: '100,00', method: 'dinheiro', rest: null } });
  assert.match(text(html), /\+ R\$ 3,10 a mais que o valor da entrega/);
  assert.match(html, />Confirmar R\$ 166,90</);
  assert.match(text(html), /Total recebido\s*R\$ 166,90/);
  assert.match(text(html), /R\$ 3,10 a mais que o valor das entregas\./);
  const high = await form({ d2: { text: '200,00', method: 'dinheiro', rest: null } });
  assert.match(text(high), /Confira o valor: é mais que o dobro do valor da entrega\./);
  assert.match(high, />Confirmar R\$ 296,90</);
});

test('janela: a menos sem escolha mostra a frase e desabilita o botão; com escolha confirma', async () => {
  const none = await form({ d1: { text: '86,90', method: 'dinheiro', rest: null } });
  assert.match(text(none), /Faltam R\$ 10,00 desta entrega\./);
  assert.match(text(none), /Escolha o que fazer com o que falta para poder confirmar\./);
  assert.match(none, /role="group"[^>]*aria-label="O que fazer com o que falta de P5173"/);
  assert.match(none, /aria-pressed="false"[^>]*>Fica em aberto</);
  assert.match(none, /aria-pressed="false"[^>]*>Não cobrar</);
  assert.match(none, /<button[^>]*disabled=""[^>]*type="submit"[^>]*>|<button[^>]*type="submit"[^>]*disabled=""[^>]*>/);
  const open = await form({ d1: { text: '86,90', method: 'dinheiro', rest: 'open' } });
  assert.match(text(open), /Os R\$ 10,00 continuam com o entregador, em aberto\./);
  assert.match(open, /aria-pressed="true"[^>]*>Fica em aberto</);
  assert.match(open, />Confirmar R\$ 153,80</);
  assert.match(text(open), /R\$ 10,00 ficam em aberto\./);
  // O resto em aberto conta no que fica depois do recebimento (a entrega, pelo resto; mais a quarta).
  assert.match(text(open), /Depois deste recebimento fica em aberto: .*R\$ 126,90/);
  const waive = await form({ d1: { text: '86,90', method: 'dinheiro', rest: 'waive' } });
  assert.match(text(waive), /A entrega fecha com R\$ 86,90; os R\$ 10,00 não são cobrados\./);
  assert.match(text(waive), /R\$ 10,00 não cobrados\./);
});

test('janela: Pix, valor inválido e totais por forma', async () => {
  const pix = await form({ d2: { text: '66,90', method: 'pix', rest: null } });
  assert.match(text(pix), /Em dinheiro\s*R\$ 96,90/);
  assert.match(text(pix), /Em Pix\s*R\$ 66,90/);
  assert.match(pix, /aria-pressed="true"[^>]*>(?:<svg[^>]*>.*?<\/svg>)?Pix</);
  const bad = await form({ d1: { text: 'abc', method: 'dinheiro', rest: null } });
  assert.match(bad, /aria-invalid="true"/);
  assert.match(text(bad), /Valor inválido\./);
  const describedBy = /aria-describedby="([^"]+)"/.exec(bad)?.[1];
  assert.ok(describedBy && bad.includes('id="' + describedBy + '"'), 'o campo aponta para a mensagem');
  assert.match(bad, /<button[^>]*disabled=""[^>]*type="submit"|<button[^>]*type="submit"[^>]*disabled=""/);
});

test('janela: a chave do recebimento muda com valor, forma, resto, data e observação, e se repete com os mesmos dados', async () => {
  const key = await stubbed('src/components/earnings/cash-receive-dialog.tsx', 'cashReceiveKey') as unknown as
    (driverId: string, items: unknown[], receivedOn: string, note: string) => string;
  const base = { stopKey: 'd1', dueCents: 9690, cents: 8690, method: 'dinheiro', rest: 'open' };
  const same = key(ids.lucas, [{ ...base }], '2026-12-11', 'ok');
  assert.equal(key(ids.lucas, [{ ...base }], '2026-12-11', 'ok'), same);
  for (const [name, other] of Object.entries({
    cents: key(ids.lucas, [{ ...base, cents: 8000 }], '2026-12-11', 'ok'),
    method: key(ids.lucas, [{ ...base, method: 'pix' }], '2026-12-11', 'ok'),
    rest: key(ids.lucas, [{ ...base, rest: 'waive' }], '2026-12-11', 'ok'),
    date: key(ids.lucas, [{ ...base }], '2026-12-10', 'ok'),
    note: key(ids.lucas, [{ ...base }], '2026-12-11', 'outra'),
    driver: key(ids.marcos, [{ ...base }], '2026-12-11', 'ok'),
  })) assert.notEqual(other, same, name);
});

test('janela: o requestId se repete com os mesmos dados e muda com dados diferentes ou sem tentativa anterior', async () => {
  const pick = await stubbed('src/components/earnings/cash-receive-dialog.tsx', 'cashRequestId') as unknown as
    (attempt: { fields: string; requestId: string } | null, fields: string, newId: () => string) => string;
  let n = 0;
  const newId = () => 'novo-' + ++n;
  assert.equal(pick(null, 'a', newId), 'novo-1');
  assert.equal(pick({ fields: 'a', requestId: 'velho' }, 'a', newId), 'velho');
  assert.equal(n, 1);
  assert.equal(pick({ fields: 'a', requestId: 'velho' }, 'b', newId), 'novo-2');
});

test('janela: carregando, erro com Tentar de novo e entregas que mudaram', async () => {
  for (const ledgerState of [undefined, { status: 'loading' }]) {
    const loading = await dialog({ ledger: ledgerState });
    assert.match(loading, /role="status"[^>]*>Carregando as entregas…/);
    assert.ok(!loading.includes('Confirmar R$'), loading);
  }
  const failed = await dialog({ ledger: { status: 'error', message: 'Falhou aqui.' } });
  assert.match(failed, /role="alert"/);
  assert.match(failed, /As entregas não carregaram\. Falhou aqui\./);
  assert.match(failed, />Tentar de novo</);
  assert.match(failed, />Cancelar</);
  assert.ok(!failed.includes('Carregando') && !failed.includes('Confirmar R$'), failed);
  // Uma entrega marcada não está mais em aberto: a janela pede para conferir de novo e não confirma.
  const changed = await dialog({ ledger: scene3 });
  assert.match(changed, /As entregas em aberto mudaram\. Feche a janela e confira de novo\./);
  assert.ok(!changed.includes('Confirmar R$'), changed);
});

test('a tela: abas Em aberto (com os entregadores listados) e Recebidas; sem as listas por período', () => {
  const source = readFileSync('src/components/earnings/cash-closing-screen.tsx', 'utf8');
  assert.match(source, /<TabsTrigger value="aberto"[^>]*>Em aberto<span[^>]*>\{listed\}<\/span><\/TabsTrigger>/);
  assert.match(source, /const listed = [^;\n]*cashOpenDrivers\(overview\.drivers\)\.length/);
  assert.match(source, /<TabsTrigger value="recebidas"[^>]*>Recebidas<\/TabsTrigger>/);
  assert.match(source, /<CashOpenView /);
  assert.match(source, /<CashReceiveDialog /);
  assert.ok(source.includes('<CashReceiptsTab request={request} message={listMessage} refresh={refresh} startDay={overview.startDay} today={overview.today} canVoid={canVoid} busy={busy} onVoid={voidReceipt} />'));
  for (const gone of ['cash-deliveries-tab', 'cash-period', 'CashDeliveriesTab', 'changeLists', 'value="entregadores"', 'value="entregas"']) {
    assert.ok(!source.includes(gone), gone);
  }
});

test('depois de confirmar: a janela fecha, a marcação limpa, e a visão e a conta são relidas antes de liberar os botões', () => {
  const source = readFileSync('src/components/earnings/cash-closing-screen.tsx', 'utf8');
  const post = source.slice(source.indexOf('const post = useCallback('), source.indexOf('const receive = useCallback('));
  assert.ok(post.length > 0);
  const order = ['setReceiving(null)', 'setSelections(', "setNotice(done)", 'await load(false, undefined, driverId)', 'setRefresh(n => n + 1)', 'setBusy(false);\n    return { ok: true }']
    .map(fragment => post.indexOf(fragment));
  assert.ok(order.every(i => i > 0), order.join(','));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(source, /post\(command, 'Recebimento confirmado'\)/);
  // Recusa por entregas que mudaram: ao fechar a janela, a tela relê a visão e a conta.
  assert.match(source, /earnings_cash_pending_changed/);
  const close = source.slice(source.indexOf('const closeReceive = useCallback('));
  assert.match(close, /load\(false, undefined, driverId\)/);
  // A conta relida vem junto com a visão (a conta do entregador que recebeu).
  const loadFn = source.slice(source.indexOf('const load = useCallback('), source.indexOf('useEffect('));
  assert.match(loadFn, /readDetail\(reread\)/);
});

test('a página usa a chave do caixa, a sessão do financeiro e o papel para o Desfazer', () => {
  const file = 'src/app/(earnings)/financeiro/fechamento-de-caixa/page.tsx';
  assert.ok(existsSync(file));
  const source = readFileSync(file, 'utf8');
  assert.match(source, /process\.env\.NEXT_PUBLIC_ROTA_CASH_ENABLED [!=]== 'true'/);
  assert.match(source, /O fechamento de caixa ainda não está disponível\./);
  assert.match(source, /useEarnings\(\)/);
  assert.match(source, /useLayoutIdentity\(\)/);
  assert.match(source, /userRole === 'admin' \|\| userRole === 'socio'/);
});

test('permissão da página Fechamento de caixa para admin, sócio e gestor', () => {
  assert.deepEqual(defaultPagePermissions['/financeiro/fechamento-de-caixa'], ['admin', 'socio', 'gestor']);
  const page = getAllPages().find(item => item.path === '/financeiro/fechamento-de-caixa');
  assert.deepEqual(page && { name: page.name, description: page.description, group: page.group },
    { name: 'Fechamento de caixa', description: 'Confirmar o dinheiro repassado pelos entregadores', group: 'Financeiro' });
  assert.deepEqual(defaultPagePermissions['/financeiro/pagamentos'], ['admin', 'socio', 'gestor']);
});

function withEnv<T>(name: string, value: string | undefined, run: () => T): T {
  const before = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { return run(); } finally {
    if (before === undefined) delete process.env[name]; else process.env[name] = before;
  }
}
const withCash = <T>(value: string | undefined, run: () => T) => withEnv('NEXT_PUBLIC_ROTA_CASH_ENABLED', value, run);
const withWeekly = <T>(value: string | undefined, run: () => T) => withEnv('NEXT_PUBLIC_ROTA_EARNINGS_WEEKLY_ENABLED', value, run);

test('os itens Fechamento de caixa e Fechamento semanal somem do menu e do cabeçalho sem as chaves', async () => {
  const Sidebar = await stubbed('src/components/layout/sidebar.tsx', 'Sidebar');
  const Header = await stubbed('src/components/layout/header.tsx', 'Header');
  const sidebar = () => render(React.createElement(Sidebar, { isOpen: true, onToggleSidebar: noop }));
  const header = () => render(React.createElement(Header, {}));
  for (const [name, draw] of [['sidebar', sidebar], ['header', header]] as const) {
    const on = withCash('true', draw);
    assert.match(on, /href="\/financeiro\/fechamento-de-caixa"[^>]*>[\s\S]*?Fechamento de caixa/, name);
    for (const off of [undefined, 'false', '1']) assert.ok(!withCash(off, draw).includes('fechamento-de-caixa'), name + ' ' + String(off));
    const weekly = withWeekly('true', draw);
    assert.match(weekly, /href="\/financeiro\/pagamentos\/semanal"[^>]*>[\s\S]*?Fechamento semanal/, name);
    for (const off of [undefined, 'false', '1']) assert.ok(!withWeekly(off, draw).includes('pagamentos/semanal'), name + ' ' + String(off));
  }
});

test('Recebido hoje com Pix separa dinheiro e Pix na dica', () => {
  const html = view({ overview: { ...overview, receivedTodayCents: 40580, receivedTodayPixCents: 700, receivedTodayCount: 2 } });
  assert.match(html, /R\$ 405,80/);
  assert.match(html, /R\$ 398,80 em dinheiro · R\$ 7,00 em Pix/);
  assert.ok(!html.includes('Tudo em dinheiro'));
});

test('dia em aberto avisa "por Pix" quando as quitadas dele foram todas por Pix', () => {
  const pixPaid = { ...paid(d3), receivedVia: 'pix' };
  const html = lucasOpen(ledger([{ ...d1, cents: 10700, coveredCents: 9690 }, d2, pixPaid, d4]));
  assert.match(html, /1 entrega deste dia já recebida \(R\$ 7,00 por Pix\)/);
});
