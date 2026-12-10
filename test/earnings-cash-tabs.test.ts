import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

type Props = Record<string, unknown>;
type Component = (props: Props) => unknown;
const render = (node: unknown) => (renderToStaticMarkup(node) as string).replace(/\u00a0/g, ' ');

// Popover e Select (portais do Radix) abertos no lugar, para o teste ler o menu de período e os entregadores do seletor.
const stubs: Record<string, string> = {
  '@/components/ui/popover': "import * as React from 'react'; const Pass = ({ children }) => React.createElement(React.Fragment, null, children);"
    + " export const Popover = Pass, PopoverTrigger = Pass; export const PopoverContent = ({ children }) => React.createElement('div', { 'data-popover': '' }, children);",
  '@/components/ui/select': "import * as React from 'react'; const Pass = ({ children }) => React.createElement(React.Fragment, null, children);"
    + " export const Select = Pass, SelectContent = Pass, SelectGroup = Pass;"
    + " export const SelectTrigger = ({ children, ...rest }) => React.createElement('button', { type: 'button', 'data-select': '', 'aria-label': rest['aria-label'] }, children);"
    + " export const SelectValue = ({ children }) => React.createElement('span', { 'data-value': '' }, children);"
    + " export const SelectItem = ({ value, children }) => React.createElement('div', { 'data-option': value }, children);",
};
async function component(file: string, name: string): Promise<Component> {
  const result = await esbuild.build({
    bundle: true, external: ['react', 'react-dom'], mainFields: ['module', 'main'], platform: 'node', format: 'cjs', jsx: 'automatic', write: false,
    entryPoints: [resolve(file)],
    plugins: [{ name: 'stubs', setup(build: {
      onResolve: (o: { filter: RegExp }, f: (a: { path: string }) => unknown) => void;
      onLoad: (o: { filter: RegExp; namespace: string }, f: (a: { path: string }) => unknown) => void;
    }) {
      build.onResolve({ filter: /^@\/components\/ui\/(popover|select)$/ }, args => ({ path: args.path, namespace: 'stub' }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: process.cwd() }));
    } }],
  });
  const module = { exports: {} as Record<string, Component> };
  runInNewContext(result.outputFiles[0].text, { module, exports: module.exports, require, process, URLSearchParams });
  return module.exports[name];
}

// Acha um elemento na árvore do React chamando os componentes (sem renderizar), para pegar o onClick de um botão. Componentes
// com hooks não rodam fora do React e ficam de fora da busca (o aviso do React sobre hooks é silenciado aqui).
type Element = { type: unknown; props: Props };
function findElement(node: unknown, match: (props: Props) => boolean): Element | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) { const found = findElement(child, match); if (found) return found; }
    return null;
  }
  const element = node as Element;
  if (!element.props) return null;
  if (match(element.props)) return element;
  const type = element.type as ((props: Props) => unknown) | { render?: (props: Props, ref: null) => unknown } | string | symbol;
  let next: unknown = element.props.children;
  try {
    if (typeof type === 'function') next = type(element.props);
    else if (type && typeof type === 'object' && typeof type.render === 'function') next = type.render(element.props, null);
  } catch { return null; }
  return findElement(next, match);
}
function find(node: unknown, match: (props: Props) => boolean): Element {
  const error = console.error;
  console.error = () => {};
  try {
    const found = findElement(node, match);
    assert.ok(found, 'elemento não encontrado');
    return found;
  } finally { console.error = error; }
}

const ids = {
  ana: '11111111-1111-4111-8111-111111111111',
  diego: '22222222-2222-4222-8222-222222222222',
  joana: '33333333-3333-4333-8333-333333333333',
  marcos: '44444444-4444-4444-8444-444444444444',
  rafael: '55555555-5555-4555-8555-555555555555',
};
const overview = {
  enabled: true, startDay: '2026-12-07', today: '2026-12-10', missingWeeks: [], recheckWeeks: [], receivedTodayCents: 32000, receivedTodayCount: 1,
  drivers: [
    { driverId: ids.marcos, name: 'Marcos Silva', pendingCents: 41240, pendingCount: 6, oldestPendingDay: '2026-12-08', lastReceipt: { receivedOn: '2026-12-09', cents: 15000 } },
    { driverId: ids.ana, name: 'Ana Paula Souza', pendingCents: 18790, pendingCount: 3, oldestPendingDay: '2026-12-09', lastReceipt: { receivedOn: '2026-12-08', cents: 25000 } },
    { driverId: ids.diego, name: 'Diego Ramos', pendingCents: 58920, pendingCount: 9, oldestPendingDay: '2026-12-07', lastReceipt: { receivedOn: '2026-12-04', cents: 41000 } },
    { driverId: ids.joana, name: 'Joana Lima', pendingCents: 0, pendingCount: 0, oldestPendingDay: null, lastReceipt: { receivedOn: '2026-12-10', cents: 32000 } },
    { driverId: ids.rafael, name: 'Rafael Torres', pendingCents: -1200, pendingCount: 0, oldestPendingDay: null, lastReceipt: { receivedOn: '2026-12-09', cents: 21000 } },
  ],
  unlinked: [], updatedAt: '2026-12-10T17:32:00.000Z', stale: false,
};
const info = { page: 1, pageSize: 50, stale: false, from: '2026-12-07', to: '2026-12-10', startDay: '2026-12-07' };
const delivery = (stopKey: string, driverId: string, driverName: string, routeDay: string, routeCode: string, orderNumber: string, customerName: string,
  cents: number, coveredCents = 0, settledOn: string | null = null) =>
  ({ stopKey, driverId, driverName, routeDay, routeCode, orderNumber, customerName, deliveredAt: routeDay + 'T15:00:00.000Z', cents, coveredCents, settledOn });
const deliveries = {
  ...info, total: 3, counts: { open: 2, settled: 1, all: 3, partial: 1 }, openCents: 10550, settledCents: 18000, collectedCents: 34560, deliveries: 3, drivers: 2,
  rows: [
    delivery('r10|0', ids.joana, 'Joana Lima', '2026-12-10', 'LNS-0528-B', 'P5168', 'Otávio Reis', 18000, 18000, '2026-12-10'),
    delivery('r9|0', ids.marcos, 'Marcos Silva', '2026-12-09', 'LNS-0519-B', 'P5133', 'Mariana Duarte', 4500),
    delivery('r8|1', ids.marcos, 'Marcos Silva', '2026-12-08', 'LNS-0512-A', 'P5107', 'José Carlos Pinto', 12060, 6010),
  ],
};
const emptyDeliveries = { ...deliveries, total: 0, counts: { open: 0, settled: 0, all: 0, partial: 0 }, openCents: 0, settledCents: 0, collectedCents: 0, deliveries: 0, drivers: 0, rows: [] };
const receipt = (id: string, driverId: string, driverName: string, receivedOn: string, cents: number, createdAt: string, extra: Props = {}) =>
  ({ id, driverId, driverName, receivedOn, cents, note: null, createdByName: 'Carla Mendes', createdAt, voidedAt: null, voidedByName: null, voidReason: null, ...extra });
const receipts = {
  ...info, total: 3, activeCount: 2, activeCents: 47000, voidedCount: 1,
  rows: [
    receipt('aaaaaaaa-0000-4000-8000-000000000001', ids.joana, 'Joana Lima', '2026-12-10', 32000, '2026-12-10T21:10:00.000Z', { note: 'Entregou no fim do turno.' }),
    receipt('aaaaaaaa-0000-4000-8000-000000000002', ids.marcos, 'Marcos Silva', '2026-12-09', 15000, '2026-12-09T21:40:00.000Z'),
    receipt('aaaaaaaa-0000-4000-8000-000000000003', ids.diego, 'Diego Ramos', '2026-12-08', 9500, '2026-12-08T21:55:00.000Z',
      { voidedAt: '2026-12-08T22:30:00.000Z', voidedByName: 'Ana Souza', voidReason: 'valor digitado errado' }),
  ],
};
const filters = { period: { preset: 'semana' }, driverId: null, situacao: 'todas', search: '', deliveriesPage: 1, receiptsPage: 1 };
const noop = () => {};
const reject = async () => ({ ok: false, message: 'teste', code: null });

const DeliveriesView = await component('src/components/earnings/cash-deliveries-tab.tsx', 'CashDeliveriesView');
const DeliveriesTab = await component('src/components/earnings/cash-deliveries-tab.tsx', 'CashDeliveriesTab');
const ReceiptsView = await component('src/components/earnings/cash-receipts-tab.tsx', 'CashReceiptsView');
const ReceiptsTab = await component('src/components/earnings/cash-receipts-tab.tsx', 'CashReceiptsTab');

const deliveriesProps = (props: Props = {}) => ({
  overview, filters, list: { page: deliveries, loading: false, error: '' },
  onPeriod: noop, onDriver: noop, onSituacao: noop, onSearch: noop, onPage: noop, onRetry: noop, ...props,
});
const deliveriesView = (props: Props = {}) => render(React.createElement(DeliveriesView, deliveriesProps(props)));
const receiptsView = (props: Props = {}) => render(React.createElement(ReceiptsView, {
  overview, filters, list: { page: receipts, loading: false, error: '' }, canVoid: true, busy: false,
  onPeriod: noop, onDriver: noop, onPage: noop, onVoid: reject, onRetry: noop, ...props,
}));
const chips = (html: string) => {
  const start = html.indexOf('aria-label="Filtrar entregas por situação"');
  assert.ok(start > 0, 'chips de situação');
  const group = html.slice(start, html.indexOf('</div>', start));
  return [...group.matchAll(/aria-pressed="(true|false)"[^>]*>([^<]+)<\/button>/g)].map(m => (m[1] === 'true' ? '*' : '') + m[2]);
};
const pagerButton = (html: string, which: 'previous' | 'next') => {
  const found = html.match(new RegExp('<button[^>]*data-pager="' + which + '"[^>]*>'));
  assert.ok(found, 'botão ' + which);
  return found[0];
};
const receiptRow = (html: string, id: string) => {
  const found = html.match(new RegExp('<tr[^>]*data-receipt="' + id + '"[\\s\\S]*?</tr>'));
  assert.ok(found, 'recebimento ' + id);
  return found[0];
};

test('aba Entregas: dias do mais novo ao mais antigo, situação de cada entrega, chips com contagem, totais e paginação', () => {
  const html = deliveriesView();
  const a = html.indexOf('Quinta, 10/12');
  const b = html.indexOf('Quarta, 09/12');
  const c = html.indexOf('Terça, 08/12');
  assert.ok(a > 0 && a < b && b < c, [a, b, c].join(','));
  assert.match(html, /Falta R\$ 60,50/);
  assert.match(html, /Repassado em 10\/12/);
  assert.match(html, />A repassar</);
  assert.ok(html.indexOf('José Carlos Pinto') > c);
  assert.match(html, /P5107/);
  assert.match(html, /LNS-0512-A/);
  assert.deepEqual(chips(html), ['Em aberto 2', 'Repassadas 1', '*Todas 3']);
  assert.deepEqual(chips(deliveriesView({ filters: { ...filters, situacao: 'aberto' } })), ['*Em aberto 2', 'Repassadas 1', 'Todas 3']);
  // Em aberto + repassado + o que já foi repassado da entrega com "Falta" (60,10) = total: o cartão diz quantas têm parte repassada.
  assert.match(html, /Em aberto no período[\s\S]*?R\$ 105,50<\/div><div[^>]*>2 entregas, 1 com parte repassada</);
  assert.match(html, /Repassado no período[\s\S]*?R\$ 180,00[\s\S]*?1 entrega quitada/);
  assert.match(html, /Total recebido em dinheiro[\s\S]*?R\$ 345,60[\s\S]*?3 entregas de 2 entregadores/);
  assert.match(html, /Mostrando 1 a 3 de 3 entregas/);
  assert.match(html, /Página 1 de 1/);
  assert.match(pagerButton(html, 'previous'), / disabled=""/);
  assert.match(pagerButton(html, 'next'), / disabled=""/);
});

test('cartão Em aberto no período: sem entrega com parte repassada, só a contagem; no singular, "1 entrega"', () => {
  const page = (counts: Props) => deliveriesView({ list: { page: { ...deliveries, counts: { ...deliveries.counts, ...counts } }, loading: false, error: '' } });
  assert.match(page({ partial: 0 }), /Em aberto no período[\s\S]*?R\$ 105,50<\/div><div[^>]*>2 entregas</);
  assert.ok(!page({ partial: 0 }).includes('com parte repassada'));
  assert.match(page({ open: 1, partial: 1 }), /Em aberto no período[\s\S]*?R\$ 105,50<\/div><div[^>]*>1 entrega, 1 com parte repassada</);
  assert.match(deliveriesView({ list: { page: emptyDeliveries, loading: false, error: '' } }),
    /Em aberto no período[\s\S]*?R\$ 0,00<\/div><div[^>]*>Nenhuma entrega em aberto</);
});

test('aba Entregas: filtros de período, entregador (com os entregadores da visão) e busca', () => {
  const html = deliveriesView({ filters: { ...filters, search: 'P51' } });
  assert.match(html, /Período:[\s\S]*?Esta semana · 07\/12 a 10\/12/);
  assert.deepEqual([...html.matchAll(/data-option="([^"]+)">([^<]+)</g)].map(m => m[2]),
    ['Todos', 'Ana Paula Souza', 'Diego Ramos', 'Joana Lima', 'Marcos Silva', 'Rafael Torres']);
  assert.match(html, /Entregador:[\s\S]*?data-value="">Todos</);
  assert.match(deliveriesView({ filters: { ...filters, driverId: ids.marcos } }), /Entregador:[\s\S]*?data-value="">Marcos Silva</);
  assert.match(html, /placeholder="Buscar pedido ou cliente"[^>]*value="P51"|value="P51"[^>]*placeholder="Buscar pedido ou cliente"/);
  // O menu de período diz quando o controle começa; com o período cortado no início, o aviso aparece também fora do menu.
  const notice = /O controle começa em 07\/12\/2026\./g;
  assert.equal((html.match(notice) ?? []).length, 1);
  const month = deliveriesView({ filters: { ...filters, period: { preset: 'mes' } } });
  assert.match(month, /Este mês · 07\/12 a 10\/12/);
  assert.equal((month.match(notice) ?? []).length, 2);
});

test('clicar no entregador de uma linha chama onDriver com o id dele', () => {
  const calls: unknown[] = [];
  const button = find(React.createElement(DeliveriesView, deliveriesProps({ onDriver: (id: unknown) => calls.push(id) })),
    props => props['data-driver-id'] === ids.marcos);
  (button.props.onClick as () => void)();
  assert.deepEqual(calls, [ids.marcos]);
  assert.match(deliveriesView(), /data-driver-id="44444444-4444-4444-8444-444444444444"[^>]*>Marcos Silva</);
});

test('estado vazio nas duas abas', () => {
  const html = deliveriesView({ list: { page: emptyDeliveries, loading: false, error: '' } });
  assert.match(html, /Nenhuma entrega neste período\./);
  assert.deepEqual(chips(html), ['Em aberto 0', 'Repassadas 0', '*Todas 0']);
  assert.ok(!html.includes('Mostrando'), 'sem paginação');
  assert.ok(!html.includes('data-pager'), 'sem botões de página');
  const none = receiptsView({ list: { page: { ...receipts, total: 0, activeCount: 0, activeCents: 0, voidedCount: 0, rows: [] }, loading: false, error: '' } });
  assert.match(none, /Nenhum recebimento neste período\./);
  assert.ok(!none.includes('Mostrando'));
});

test('página além da última: lista vazia com o botão Anterior, que volta para a última página', () => {
  const beyond = { ...deliveries, page: 3, rows: [] };
  const html = deliveriesView({ list: { page: beyond, loading: false, error: '' } });
  assert.match(html, /Nenhuma entrega neste período\./);
  assert.ok(!html.includes('Mostrando'));
  assert.ok(!/Página 3 de 1/.test(html));
  assert.ok(!/ disabled=""/.test(pagerButton(html, 'previous')), 'Anterior habilitado');
  assert.match(pagerButton(html, 'next'), / disabled=""/);
  const pages: unknown[] = [];
  const previous = find(React.createElement(DeliveriesView, deliveriesProps({ list: { page: beyond, loading: false, error: '' }, onPage: (n: unknown) => pages.push(n) })),
    props => props['data-pager'] === 'previous');
  (previous.props.onClick as () => void)();
  assert.deepEqual(pages, [1]);
});

test('aviso de leitura desatualizada (stale) na aba Entregas', () => {
  assert.ok(!deliveriesView().includes('Não foi possível ler as rotas agora.'));
  assert.match(deliveriesView({ list: { page: { ...deliveries, stale: true }, loading: false, error: '' } }),
    /role="status"[^>]*>[\s\S]*?Não foi possível ler as rotas agora\. Os valores podem estar desatualizados\./);
});

test('carregando e erro nas duas abas', () => {
  assert.match(deliveriesView({ list: { page: null, loading: true, error: '' } }), /Carregando as entregas…/);
  const failed = deliveriesView({ list: { page: null, loading: false, error: 'Falhou aqui.' } });
  assert.match(failed, /role="alert"[\s\S]*?Falhou aqui\./);
  assert.match(failed, />Tentar novamente</);
  assert.match(receiptsView({ list: { page: null, loading: true, error: '' } }), /Carregando os recebimentos…/);
  assert.match(receiptsView({ list: { page: null, loading: false, error: 'Escolha um período de até 93 dias.' } }), /Escolha um período de até 93 dias\./);
});

test('aba Recebimentos: cartões, desfeito riscado sem Desfazer e Desfazer só para admin e sócio', () => {
  const html = receiptsView();
  assert.match(html, /Recebido no período[\s\S]*?R\$ 470,00[\s\S]*?2 recebimentos confirmados/);
  assert.match(html, /Ainda a repassar[\s\S]*?R\$ 1\.189,50[\s\S]*?hoje, de 3 entregadores/);
  assert.match(html, /Desfeitos no período[\s\S]*?>1<[\s\S]*?não contam no recebido/);
  assert.match(html, /Mostrando 1 a 3 de 3 recebimentos/);
  assert.ok(!html.includes('Buscar pedido ou cliente'), 'sem busca nos recebimentos');
  const joana = receiptRow(html, 'aaaaaaaa-0000-4000-8000-000000000001');
  assert.match(joana, /Quinta, 10\/12/);
  assert.match(joana, /Joana Lima/);
  assert.match(joana, /R\$ 320,00/);
  assert.match(joana, /Carla Mendes às 18:10/);
  assert.match(joana, /Entregou no fim do turno\./);
  assert.match(joana, />Ativo</);
  assert.match(joana, />Desfazer</);
  assert.ok(!joana.includes('line-through'));
  const voided = receiptRow(html, 'aaaaaaaa-0000-4000-8000-000000000003');
  assert.match(voided, /line-through[^"]*">Terça, 08\/12/);
  assert.match(voided, /line-through[^"]*">R\$ 95,00/);
  assert.match(voided, /Desfeito por Ana Souza: valor digitado errado\./);
  assert.match(voided, />Desfeito</);
  assert.ok(!voided.includes('>Desfazer<'), 'desfeito sem Desfazer');
  assert.equal((html.match(/>Desfazer</g) ?? []).length, 2);
  assert.ok(!receiptsView({ canVoid: false }).includes('Desfazer'), 'gestor não vê Desfazer');
  // Com um entregador escolhido, "Ainda a repassar" é o dele.
  assert.match(receiptsView({ filters: { ...filters, driverId: ids.marcos } }), /Ainda a repassar[\s\S]*?R\$ 412,40[\s\S]*?hoje, de 1 entregador/);
});

test('período todo antes do início do controle: as abas mostram o vazio e o aviso, sem esperar o servidor', () => {
  const request = () => { throw new Error('não deve pedir'); };
  const before = { ...filters, period: { preset: 'mes-passado' } };
  const tab = render(React.createElement(DeliveriesTab, { request, message: String, overview, filters: before, onChange: noop, refresh: 0 }));
  assert.match(tab, /Mês passado · 01\/11 a 30\/11/);
  assert.match(tab, /Nenhuma entrega neste período\./);
  assert.equal((tab.match(/O controle começa em 07\/12\/2026\./g) ?? []).length, 2);
  assert.ok(!tab.includes('Carregando'));
  const list = render(React.createElement(ReceiptsTab, { request, message: String, overview, filters: before, onChange: noop, refresh: 0, canVoid: true, busy: false, onVoid: reject }));
  assert.match(list, /Nenhum recebimento neste período\./);
  // Com um período válido, a aba abre carregando.
  assert.match(render(React.createElement(DeliveriesTab, { request, message: String, overview, filters, onChange: noop, refresh: 0 })), /Carregando as entregas…/);
});

test('a tela ganha as abas Entregadores, Entregas e Recebimentos, com a mensagem de erro das listas, e relê a visão e depois a lista aberta ao confirmar ou desfazer', () => {
  const source = readFileSync('src/components/earnings/cash-closing-screen.tsx', 'utf8');
  for (const [value, label] of [['entregadores', 'Entregadores'], ['entregas', 'Entregas'], ['recebimentos', 'Recebimentos']]) {
    assert.match(source, new RegExp('<TabsTrigger value="' + value + '"[^>]*>' + label + '</TabsTrigger>'));
  }
  assert.match(source, /<CashDeliveriesTab /);
  assert.match(source, /<CashReceiptsTab /);
  // Depois de confirmar ou desfazer, post relê a visão (load) e só então muda refresh; as duas abas recebem refresh e a lista
  // aberta pede a página de novo quando ele muda.
  const post = source.slice(source.indexOf('const post = useCallback('), source.indexOf('const receive = useCallback('));
  assert.match(post, /await load\(false\);\s*setRefresh\(n => n \+ 1\);/);
  assert.match(source, /<CashDeliveriesTab [^>]*refresh=\{refresh\}/);
  assert.match(source, /<CashReceiptsTab [^>]*refresh=\{refresh\}/);
  assert.match(readFileSync('src/components/earnings/cash-shared.tsx', 'utf8'), /\}, \[request, path, refresh, retry, message\]\);/);
  // As abas usam a mensagem das listas ("Confira os filtros…"); o diálogo de recebimento continua com a mensagem dele.
  assert.match(source, /const listMessage = useCallback\(\(error: unknown\) => cashListErrorText\(error, fallbackMessage\), \[fallbackMessage\]\);/);
  assert.match(source, /<CashDeliveriesTab [^>]*message=\{listMessage\}/);
  assert.match(source, /<CashReceiptsTab [^>]*message=\{listMessage\}/);
  assert.match(post, /message: message\(reason\)/);
  // O diálogo de desfazer fica num arquivo só, usado pelas duas abas.
  assert.ok(!source.includes('function VoidReceiptDialog'));
  assert.match(readFileSync('src/components/earnings/cash-receipts-tab.tsx', 'utf8'), /from '@\/components\/earnings\/cash-void-dialog'/);
});
