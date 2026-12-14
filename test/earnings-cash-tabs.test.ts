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

const A = 'aaaaaaaa-0000-4000-8000-00000000000';
const item = (stopKey: string, routeDay: string, orderNumber: string | null, customerName: string | null, cents: number, extra: Props = {}) =>
  ({ stopKey, routeDay, routeCode: 'LNS-0442-B', orderNumber, customerName, dueCents: cents, cents, method: 'dinheiro', rest: null, ...extra });
const receipt = (id: string, driverName: string, receivedOn: string, cents: number, createdAt: string, items: Props[], extra: Props = {}) =>
  ({ id: A + id, driverId: '11111111-1111-4111-8111-111111111111', driverName, receivedOn, cents, note: null, createdByName: 'Carla Mendes', createdAt,
    voidedAt: null, voidedByName: null, voidReason: null, items, ...extra });
const rows = [
  receipt('1', 'Lucas Barreto', '2026-12-10', 16380, '2026-12-10T17:50:00.000Z',
    [item('r8|0', '2026-12-08', 'P5173', 'Renata Alves', 9690), item('r8|1', '2026-12-08', 'P5180', 'Adriana Lopes', 6690)], { note: 'Entregou no fim do turno.' }),
  receipt('2', 'Marcos Silva', '2026-12-10', 12000, '2026-12-10T21:30:00.000Z', []),
  receipt('3', 'Marcos Silva', '2026-12-10', 4500, '2026-12-10T21:35:00.000Z', [], { createdByName: 'Carla' }),
  receipt('4', 'Diego Ramos', '2026-12-08', 4500, '2026-12-08T21:55:00.000Z', [item('r8|2', '2026-12-08', 'P5107', 'José Pinto', 4500)],
    { voidedAt: '2026-12-08T22:30:00.000Z', voidedByName: 'Ana', voidReason: 'lançado em dobro' }),
];
rows[1].receivedOn = '2026-12-10';
rows[2].receivedOn = '2026-12-10';
// O recebimento de outro dia: Quinta, 10/12 com hoje = 11/12.
const page = { page: 1, pageSize: 20, total: 23, rows };
const noop = () => {};
const reject = async () => ({ ok: false, message: 'teste', code: null });

const ReceiptsView = await component('src/components/earnings/cash-receipts-tab.tsx', 'CashReceiptsView');
const ReceiptsTab = await component('src/components/earnings/cash-receipts-tab.tsx', 'CashReceiptsTab');
const pathOf = (await component('src/components/earnings/cash-receipts-tab.tsx', 'cashReceiptsPath')) as unknown as (search: string, page: number) => string;

const viewProps = (props: Props = {}) => ({
  list: { page, loading: false, error: '' }, search: '', startDay: '2026-12-07', today: '2026-12-11', expanded: [], canVoid: true, busy: false,
  onSearch: noop, onPage: noop, onToggle: noop, onVoid: reject, onRetry: noop, ...props,
});
const view = (props: Props = {}) => render(React.createElement(ReceiptsView, viewProps(props)));
const pagerButton = (html: string, which: 'previous' | 'next') => {
  const found = html.match(new RegExp('<button[^>]*data-pager="' + which + '"[^>]*>'));
  assert.ok(found, 'botão ' + which);
  return found[0];
};
const row = (html: string, id: string) => {
  const found = html.match(new RegExp('<tr[^>]*data-receipt="' + A + id + '"[\\s\\S]*?</tr>'));
  assert.ok(found, 'recebimento ' + id);
  return found[0];
};

test('Recebidas: cabeçalho, linhas na ordem que vieram, dia, entregas, valor e quem confirmou', () => {
  const html = view();
  assert.match(html, /23 recebimentos desde 07\/12/);
  const order = ['1', '2', '3', '4'].map(id => html.indexOf('data-receipt="' + A + id + '"'));
  assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1])), order.join(','));
  const first = row(html, '1');
  assert.match(first, /Quinta, 10\/12/);
  assert.match(first, /Lucas Barreto/);
  assert.match(first, /Terça, 08\/12 · 2 entregas/);
  assert.match(first, /Entregou no fim do turno\./);
  assert.match(first, /R\$ 163,80/);
  assert.match(first, /Carla Mendes às 14:50/);
  assert.match(first, />Desfazer</);
  assert.ok(!first.includes('line-through'));
  assert.match(row(view({ today: '2026-12-10' }), '1'), />Hoje</);
  assert.match(row(html, '2'), /Sem entregas ligadas/);
});

test('Recebidas: linha aberta mostra as entregas; fechada, não', () => {
  assert.ok(!view().includes('Renata Alves'));
  const html = view({ expanded: [A + '1'] });
  assert.match(html, /Terça, 08\/12[\s\S]*?P5173[\s\S]*?Renata Alves[\s\S]*?R\$ 96,90/);
  assert.match(html, /P5180[\s\S]*?Adriana Lopes[\s\S]*?R\$ 66,90/);
  assert.match(html, /aria-expanded="true"[^>]*aria-label="Fechar as entregas de Lucas Barreto, [^"]*"|aria-label="Fechar as entregas de Lucas Barreto, [^"]*"[^>]*aria-expanded="true"/);
  assert.match(html, /aria-expanded="false"[^>]*aria-label="Abrir as entregas de Marcos Silva, [^"]*"|aria-label="Abrir as entregas de Marcos Silva, [^"]*"[^>]*aria-expanded="false"/);
  assert.match(view({ expanded: [A + '2'] }), /Sem entregas ligadas[\s\S]*?Sem entregas ligadas/);
  // Com todo o valor nas entregas, nenhuma linha sem entrega.
  assert.ok(!html.includes('sem entrega ligada'));
});

test('Recebidas: recebimento antigo maior que as entregas mostra a parte sem entrega na linha aberta', () => {
  const extra = receipt('5', 'Lucas Barreto', '2026-12-09', 10500, '2026-12-09T17:50:00.000Z',
    [item('r9|0', '2026-12-08', 'P6001', 'Renata Alves', 8990), item('r9|1', '2026-12-08', 'P6002', 'Adriana Lopes', 1010)]);
  const list = { page: { ...page, rows: [extra] }, loading: false, error: '' };
  assert.ok(!view({ list }).includes('sem entrega ligada'));
  const html = view({ list, expanded: [A + '5'] });
  assert.match(html, /P6002[\s\S]*?R\$ 10,10[\s\S]*?R\$ 5,00 sem entrega ligada/);
  assert.equal((html.match(/sem entrega ligada/g) ?? []).length, 1);
});

test('clicar na seta chama onToggle com o id do recebimento', () => {
  const calls: unknown[] = [];
  const button = find(React.createElement(ReceiptsView, viewProps({ onToggle: (id: unknown) => calls.push(id) })), props => props['aria-expanded'] === false);
  (button.props.onClick as () => void)();
  assert.deepEqual(calls, [A + '1']);
});

test('Recebidas: desfeito riscado com quem desfez e sem Desfazer; sem canVoid nenhum Desfazer', () => {
  const html = view();
  const voided = row(html, '4');
  assert.match(voided, /line-through[^"]*">Terça, 08\/12/);
  assert.match(voided, /line-through[^"]*">R\$ 45,00/);
  assert.match(voided, /Desfeito por Ana: lançado em dobro\./);
  assert.ok(!voided.includes('>Desfazer<'));
  assert.equal((html.match(/>Desfazer</g) ?? []).length, 3);
  assert.ok(!view({ canVoid: false }).includes('>Desfazer<'));
});

test('Recebidas: paginação, busca e estados', () => {
  const html = view();
  assert.match(html, /Mostrando 1 a 4 de 23 recebimentos/);
  assert.match(html, /Página 1 de 2/);
  assert.match(pagerButton(html, 'previous'), / disabled=""/);
  assert.ok(!/ disabled=""/.test(pagerButton(html, 'next')));
  assert.match(html, /aria-label="Buscar entregador"/);
  assert.match(view({ search: 'lucas' }), /value="lucas"/);
  const empty = { page: { ...page, total: 0, rows: [] }, loading: false, error: '' };
  assert.match(view({ list: empty }), /Nenhum recebimento ainda\./);
  assert.match(view({ list: empty, search: 'zé' }), /Nenhum recebimento desse entregador\./);
  assert.match(view({ list: { page: null, loading: true, error: '' } }), /Carregando os recebimentos…/);
  const failed = view({ list: { page: null, loading: false, error: 'Falhou aqui.' } });
  assert.match(failed, /role="alert"[\s\S]*?Falhou aqui\./);
  assert.match(failed, />Tentar novamente</);
});

test('o caminho da lista leva busca (codificada) e página', () => {
  assert.equal(pathOf('', 1), '/api/financeiro/caixa?lista=recebidas&pagina=1');
  assert.equal(pathOf('lúcas b', 3), '/api/financeiro/caixa?lista=recebidas&busca=l%C3%BAcas%20b&pagina=3');
});

test('a aba abre carregando e usa o CashPager e o diálogo de desfazer', () => {
  const request = () => new Promise(() => {});
  assert.match(render(React.createElement(ReceiptsTab, { request, message: String, refresh: 0, startDay: '2026-12-07', today: '2026-12-11', canVoid: true, busy: false, onVoid: reject })),
    /Carregando os recebimentos…/);
  const source = readFileSync('src/components/earnings/cash-receipts-tab.tsx', 'utf8');
  assert.match(source, /from '@\/components\/earnings\/cash-void-dialog'/);
  assert.match(source, /setTimeout\([\s\S]*?, 300\)/);
});

// Recebimentos da prévia (cena 5): Lucas com Pix e resto em aberto; Rafael com valor a mais.
const lucas = receipt('6', 'Lucas Barreto', '2026-12-11', 27080, '2026-12-11T17:50:00.000Z', [
  item('r8|0', '2026-12-08', 'P5173', 'Renata Alves', 9690, { dueCents: 10680, rest: 'open' }),
  item('r8|1', '2026-12-08', 'P5180', 'Adriana Lopes', 6690),
  item('r8|2', '2026-12-09', 'P5197', 'Helena Prado', 700, { method: 'pix' }),
  item('r8|3', '2026-12-09', 'P5205', 'Simone Rocha', 10000, { dueCents: 10990, rest: 'open' }),
]);
const rafael = receipt('7', 'Rafael Torres', '2026-12-11', 10310, '2026-12-11T18:10:00.000Z', [
  item('r9|0', '2026-12-09', 'P5300', 'Paulo Reis', 10310, { dueCents: 10000 }),
]);
const adjusted = { page: { ...page, rows: [lucas, rafael] }, loading: false, error: '' };

test('Recebidas: coluna Valor mostra a forma e a divisão; Entregas mostra as diferenças', () => {
  const html = view({ list: adjusted });
  const first = row(html, '6');
  assert.match(first, /R\$ 270,80[\s\S]*?R\$ 263,80 dinheiro · R\$ 7,00 Pix/);
  // P5173 e P5205 ficaram R$ 9,90 abaixo cada uma.
  assert.match(first, /R\$ 19,80 ficou em aberto/);
  assert.ok(!first.includes('sem entrega ligada'));
  const second = row(html, '7');
  assert.match(second, /R\$ 103,10[\s\S]*?Dinheiro/);
  assert.match(second, /R\$ 3,10 a mais que as entregas/);
  // Sem diferença nem Pix, as linhas antigas só mostram "Dinheiro".
  assert.match(row(view(), '1'), /Dinheiro/);
  assert.ok(!row(view(), '1').includes('a mais que as entregas'));
});

test('Recebidas: linha aberta com Valor, Recebido, Forma e Diferença', () => {
  const html = view({ list: adjusted, expanded: [A + '6', A + '7'] });
  const panel = (id: string) => html.match(new RegExp('<tr[^>]*data-receipt-items="' + A + id + '"[\\s\\S]*?</table>'))![0];
  const lucasPanel = panel('6');
  for (const head of ['Dia', 'Pedido', 'Cliente', 'Valor', 'Recebido', 'Forma', 'Diferença']) assert.match(lucasPanel, new RegExp('>' + head + '<'));
  assert.match(lucasPanel, /P5173[\s\S]*?R\$ 106,80[\s\S]*?R\$ 96,90[\s\S]*?Dinheiro[\s\S]*?R\$ 9,90 ficou em aberto/);
  assert.match(lucasPanel, /P5197[\s\S]*?>Pix</);
  assert.match(lucasPanel, /P5180[\s\S]*?—/);
  assert.match(panel('7'), /P5300[\s\S]*?R\$ 100,00[\s\S]*?R\$ 103,10[\s\S]*?\+ R\$ 3,10/);
  assert.match(html, /overflow-x-auto/);
});

test('Recebidas: desfeito com Pix mantém riscado e apagado', () => {
  const voided = { ...lucas, voidedAt: '2026-12-11T19:00:00.000Z', voidedByName: 'Ana', voidReason: 'erro' };
  const html = view({ list: { ...adjusted, page: { ...adjusted.page, rows: [voided] } } });
  const r = row(html, '6');
  assert.match(r, /line-through[^"]*">R\$ 270,80/);
  assert.match(r, /text-muted-foreground[^>]*>R\$ 263,80 dinheiro · R\$ 7,00 Pix/);
});
