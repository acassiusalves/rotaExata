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
  runInNewContext(code, { module, exports: module.exports, require, process });
  return module.exports;
}
function component(file: string, name: string) {
  return load(esbuild.buildSync({ ...options, entryPoints: [resolve(file)] }).outputFiles[0].text)[name];
}
const render = (node: unknown) => (renderToStaticMarkup(node) as string).replace(/ /g, ' ');

const CashClosingView = component('src/components/earnings/cash-closing-screen.tsx', 'CashClosingView');
const ReceiveSummary = component('src/components/earnings/cash-receive-dialog.tsx', 'ReceiveSummary');

const ids = {
  ana: '11111111-1111-4111-8111-111111111111',
  diego: '22222222-2222-4222-8222-222222222222',
  joana: '33333333-3333-4333-8333-333333333333',
  marcos: '44444444-4444-4444-8444-444444444444',
  rafael: '55555555-5555-4555-8555-555555555555',
};
const overview = {
  enabled: true, startDay: '2026-12-01', today: '2026-12-10', missingWeeks: [], recheckWeeks: [], receivedTodayCents: 32000, receivedTodayCount: 1,
  drivers: [
    { driverId: ids.ana, name: 'Ana Paula Souza', pendingCents: 18790, pendingCount: 3, oldestPendingDay: '2026-12-09', lastReceipt: { receivedOn: '2026-12-08', cents: 25000 } },
    { driverId: ids.diego, name: 'Diego Ramos', pendingCents: 58920, pendingCount: 9, oldestPendingDay: '2026-12-07', lastReceipt: { receivedOn: '2026-12-04', cents: 41000 } },
    { driverId: ids.joana, name: 'Joana Lima', pendingCents: 0, pendingCount: 0, oldestPendingDay: null, lastReceipt: { receivedOn: '2026-12-10', cents: 32000 } },
    { driverId: ids.marcos, name: 'Marcos Silva', pendingCents: 41240, pendingCount: 6, oldestPendingDay: '2026-12-08', lastReceipt: { receivedOn: '2026-12-09', cents: 15000 } },
    { driverId: ids.rafael, name: 'Rafael Torres', pendingCents: -1200, pendingCount: 0, oldestPendingDay: null, lastReceipt: { receivedOn: '2026-12-09', cents: 21000 } },
  ],
  unlinked: [{ sourceUid: 'u-paulo', name: 'Paulo Henrique Rocha', count: 2, cents: 9600 }],
  updatedAt: '2026-12-10T17:32:00.000Z', stale: false,
};
const collection = (stopKey: string, routeDay: string, routeCode: string, orderNumber: string, customerName: string, cents: number, coveredCents = 0, settledOn: string | null = null) =>
  ({ stopKey, routeDay, routeCode, orderNumber, customerName, deliveredAt: routeDay + 'T15:00:00.000Z', cents, coveredCents, settledOn });
const marcos = {
  pendingCents: 41240, collectedCents: 56240, receivedCents: 15000,
  collections: [
    collection('r8|0', '2026-12-08', 'LNS-0512-A', 'P5101', 'Renata Alves', 8990, 8990, '2026-12-09'),
    collection('r8|1', '2026-12-08', 'LNS-0512-A', 'P5107', 'José Carlos Pinto', 12060, 6010),
    collection('r9|0', '2026-12-09', 'LNS-0519-B', 'P5133', 'Mariana Duarte', 4500),
    collection('r9|1', '2026-12-09', 'LNS-0519-B', 'P5140', 'Sérgio Moura', 7690),
    collection('r9|2', '2026-12-09', 'LNS-0519-B', 'P5144', 'Lúcia Ferreira', 11000),
    collection('r10|0', '2026-12-10', 'LNS-0526-A', 'P5162', 'Paulo Teixeira', 7200),
    collection('r10|1', '2026-12-10', 'LNS-0526-A', 'P5170', 'Beatriz Nunes', 4800),
  ],
  receipts: [
    { id: 'aaaaaaaa-0000-4000-8000-000000000001', receivedOn: '2026-12-09', cents: 15000, note: 'Repassou parte, o resto amanhã.', createdByName: 'Carla Mendes',
      createdAt: '2026-12-09T21:40:00.000Z', voidedAt: null, voidReason: null, voidedByName: null },
    { id: 'aaaaaaaa-0000-4000-8000-000000000000', receivedOn: '2026-12-03', cents: 9500, note: null, createdByName: 'Carla Mendes',
      createdAt: '2026-12-03T20:00:00.000Z', voidedAt: '2026-12-03T21:00:00.000Z', voidReason: 'valor digitado errado', voidedByName: 'Ana Souza' },
  ],
};
const noop = () => {};
const reject = async () => ({ ok: false, message: 'teste', code: null });
const view = (props: Props = {}) => render(React.createElement(CashClosingView, {
  overview, filter: 'all', query: '', expanded: null, details: {}, canVoid: true, busy: false,
  onFilter: noop, onQuery: noop, onToggle: noop, onOpenReceive: noop, onReceive: reject, onVoid: reject, ...props,
}));
const row = (html: string, driverId: string) => {
  const found = html.match(new RegExp('<tr[^>]*data-driver="' + driverId + '"[\\s\\S]*?</tr>'));
  assert.ok(found, 'linha ' + driverId);
  return found[0];
};

test('linha com crédito mostra "Crédito de R$ 12,00" e não tem botão de confirmar', () => {
  const html = view();
  const rafael = row(html, ids.rafael);
  assert.match(rafael, /Crédito de R\$ 12,00/);
  assert.ok(!rafael.includes('Confirmar recebimento'), rafael);
  assert.match(rafael, /Uma entrega mudou depois do repasse/);
  assert.match(row(html, ids.marcos), /Confirmar recebimento/);
  // Só as três linhas com valor a repassar têm o botão.
  assert.equal((html.match(/Confirmar recebimento/g) ?? []).length, 3);
});

test('linha zerada mostra "Em dia" e sem botão', () => {
  const joana = row(view(), ids.joana);
  assert.match(joana, /Em dia/);
  assert.match(joana, /Hoje · R\$ 320,00/);
  assert.ok(!joana.includes('Confirmar recebimento'));
});

test('linha com pendente mostra entregas, pendente desde, valor e último recebimento', () => {
  const html = view();
  const marcosRow = row(html, ids.marcos);
  assert.match(marcosRow, /Marcos Silva/);
  assert.match(marcosRow, />6</);
  assert.match(marcosRow, /Terça, 08\/12/);
  assert.match(marcosRow, /R\$ 412,40/);
  assert.match(marcosRow, /09\/12 · R\$ 150,00/);
  assert.ok(!marcosRow.includes('há 2 dias'));
  assert.match(row(html, ids.diego), /Segunda, 07\/12[\s\S]*há 3 dias/);
});

test('aviso do entregador sem conta lista nome, quantidade e valor', () => {
  const html = view();
  assert.match(html, /Paulo Henrique Rocha recebeu R\$ 96,00 em dinheiro em 2 entregas, mas não tem conta vinculada\./);
  assert.match(html, /Vincule a conta em Motoristas para confirmar o recebimento\./);
  const single = view({ overview: { ...overview, unlinked: [{ sourceUid: 'u-x', name: 'Bruno Lima', count: 1, cents: 4700 }] } });
  assert.match(single, /Bruno Lima recebeu R\$ 47,00 em dinheiro em 1 entrega, mas não tem conta vinculada\./);
  assert.ok(!view({ overview: { ...overview, unlinked: [] } }).includes('conta vinculada'));
});

test('indicadores: a repassar, recebido hoje e pendente mais antigo', () => {
  const html = view();
  assert.match(html, /A repassar pelos entregadores/);
  assert.match(html, /R\$ 1\.189,50/);
  assert.match(html, /3 entregadores com dinheiro a repassar/);
  assert.match(html, /Recebido hoje/);
  assert.match(html, /1 recebimento confirmado/);
  assert.match(html, /Pendente mais antigo/);
  assert.match(html, /Diego Ramos · há 3 dias/);
});

const chips = (html: string) => [...html.matchAll(/aria-pressed="(true|false)"[^>]*>([^<]+)<\/button>/g)].map(m => (m[1] === 'true' ? '*' : '') + m[2]);
const drivers = (html: string) => [...html.matchAll(/data-driver="([^"]+)"/g)].map(m => m[1]);

test('filtros da prévia: A repassar (padrão), Crédito, Em dia e Todos, com as contagens', () => {
  assert.deepEqual(chips(view({ filter: 'pending' })), ['*A repassar 3', 'Crédito 1', 'Em dia 1', 'Todos 5']);
  // "A repassar" bate com o indicador: só quem tem pendente positivo, sem o crédito.
  assert.deepEqual(drivers(view({ filter: 'pending' })), [ids.ana, ids.diego, ids.marcos]);
  assert.match(view({ filter: 'pending' }), /3 entregadores com dinheiro a repassar/);
  assert.deepEqual(drivers(view({ filter: 'credit' })), [ids.rafael]);
  assert.deepEqual(chips(view({ filter: 'credit' })), ['A repassar 3', '*Crédito 1', 'Em dia 1', 'Todos 5']);
  assert.deepEqual(drivers(view({ filter: 'settled' })), [ids.joana]);
  assert.deepEqual(drivers(view({ filter: 'all' })), [ids.ana, ids.diego, ids.joana, ids.marcos, ids.rafael]);
  // A tela abre em "A repassar".
  assert.match(readFileSync('src/components/earnings/cash-closing-screen.tsx', 'utf8'), /useState<CashFilter>\('pending'\)/);
});

test('o chip Crédito só aparece com alguém com crédito', () => {
  const noCredit = { ...overview, drivers: overview.drivers.filter(driver => driver.pendingCents >= 0) };
  assert.deepEqual(chips(view({ overview: noCredit, filter: 'pending' })), ['*A repassar 3', 'Em dia 1', 'Todos 4']);
  // Com "Crédito" escolhido e o crédito zerado depois de atualizar, a lista volta para "A repassar".
  const html = view({ overview: noCredit, filter: 'credit' });
  assert.deepEqual(chips(html), ['*A repassar 3', 'Em dia 1', 'Todos 4']);
  assert.deepEqual(drivers(html), [ids.ana, ids.diego, ids.marcos]);
  assert.match(view({ overview: { ...overview, drivers: overview.drivers.filter(d => d.pendingCents !== 0) }, filter: 'settled' }), /Nenhum entregador em dia\./);
});

test('a busca acha sem acento e sem diferença de maiúsculas', () => {
  assert.deepEqual(drivers(view({ query: 'MARCOS' })), [ids.marcos]);
  assert.deepEqual(drivers(view({ query: 'ána  páula' })), [ids.ana]);
  assert.match(view({ query: 'Lúcia' }), /Nenhum entregador com esse nome\./);
});

test('linha aberta: entregas por dia, do mais novo ao mais antigo, com a situação de cada uma', () => {
  const all = view({ expanded: ids.marcos, details: { [ids.marcos]: { status: 'ready', detail: marcos } } });
  // A linha aberta vem logo depois da linha do Marcos.
  const html = all.slice(all.indexOf('data-ledger="' + ids.marcos + '"'));
  const a = html.indexOf('Quinta, 10/12');
  const b = html.indexOf('Quarta, 09/12');
  const c = html.indexOf('Terça, 08/12');
  assert.ok(a > 0 && a < b && b < c, [a, b, c].join(','));
  assert.ok(html.indexOf('José Carlos Pinto') > c);
  assert.match(html, /2 entregas · <b[^>]*>R\$ 120,00<\/b>/);
  assert.match(html, /LNS-0519-B/);
  assert.match(html, /Falta R\$ 60,50/);
  assert.match(html, /Repassado em 09\/12/);
  assert.match(html, /José Carlos Pinto/);
  assert.match(html, /P5107/);
});

test('linha aberta: recebimentos com quem confirmou, observação, desfeitos e Desfazer só para admin e sócio', () => {
  const details = { [ids.marcos]: { status: 'ready', detail: marcos } };
  const admin = view({ expanded: ids.marcos, details, canVoid: true });
  assert.match(admin, /Recebimentos/);
  assert.match(admin, /Confirmado por Carla Mendes às 18:40/);
  assert.match(admin, /Repassou parte, o resto amanhã\./);
  assert.match(admin, /Desfeito por Ana Souza: valor digitado errado\./);
  assert.equal((admin.match(/>Desfazer</g) ?? []).length, 1);
  const manager = view({ expanded: ids.marcos, details, canVoid: false });
  assert.ok(!manager.includes('Desfazer'), 'gestor não vê Desfazer');
});

test('linha aberta carregando e com erro', () => {
  assert.match(view({ expanded: ids.marcos, details: { [ids.marcos]: { status: 'loading' } } }), /Carregando as entregas/);
  assert.match(view({ expanded: ids.marcos, details: { [ids.marcos]: { status: 'error', message: 'Falhou aqui.' } } }), /Falhou aqui\./);
});

test('resumo do diálogo: valor igual ao pendente, valor menor, carregando e erro', () => {
  const ready = { status: 'ready', detail: marcos };
  // Passar undefined de propósito testa a conta ainda não pedida (sem o padrão "ready").
  const summary = (cents: number | null, ...ledger: unknown[]) =>
    render(React.createElement(ReceiveSummary, { ledger: ledger.length ? ledger[0] : ready, pendingCents: 41240, cents, onRetry: noop }));
  const full = summary(41240);
  assert.match(full, /Quita as 6 entregas de 08\/12 a 10\/12\./);
  assert.match(full, /Fica a repassar: R\$ 0,00\./);
  const partial = summary(30000);
  assert.match(partial, /Quita as entregas até 09\/12 e parte de 10\/12\./);
  assert.match(partial, /Fica a repassar: R\$ 112,40\./);
  assert.match(summary(10550), /Quita as entregas até 08\/12 e parte de 09\/12\./);
  assert.match(summary(50000), /O valor é maior que o que falta repassar\./);
  assert.match(summary(41240, undefined), /Carregando as entregas/);
  assert.match(summary(41240, { status: 'loading' }), /Carregando as entregas/);
  assert.match(summary(41240, { status: 'ready', detail: { ...marcos, pendingCents: 30000 } }), /O valor a repassar mudou\. Atualize a tela e confira de novo\./);
  assert.equal(summary(null), '');
  // Erro ao ler a conta: mostra o erro e deixa tentar de novo, em vez de "Carregando" para sempre.
  for (const cents of [41240, null]) {
    const failed = summary(cents, { status: 'error', message: 'O serviço está indisponível. Tente novamente.' });
    assert.match(failed, /As entregas não carregaram\. O serviço está indisponível\. Tente novamente\./);
    assert.match(failed, /role="alert"/);
    assert.match(failed, />Tentar de novo</);
    assert.ok(!failed.includes('Carregando'), failed);
  }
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

// Menu: a barra lateral e o cabeçalho com o Next e a sessão trocados por versões simples.
const stubs: Record<string, string> = {
  'next/navigation': "export const usePathname = () => '/financeiro/fechamento-de-caixa'; export const useRouter = () => ({ push() {} });",
  'next/link': "import * as React from 'react'; export default function Link({ href, children, ...rest }) { return React.createElement('a', { href, ...rest }, children); }",
  'next/image': "import * as React from 'react'; export default function Image({ src, alt }) { return React.createElement('img', { src, alt }); }",
  '@/components/staff/staff-session': "export function useLayoutIdentity() { return { user: null, userRole: 'admin', signOut() {}, canNavigate: () => true }; }",
  // O menu do celular fica numa gaveta (portal); aqui ela abre no lugar para o teste ler os itens.
  '@/components/ui/sheet': "import * as React from 'react'; const Pass = ({ children }) => React.createElement(React.Fragment, null, children);"
    + ' export const Sheet = Pass, SheetTrigger = Pass, SheetContent = Pass, SheetHeader = Pass, SheetTitle = Pass, SheetDescription = Pass;',
  // Diálogos (portal) abertos no lugar, para o teste ler o conteúdo do "Confirmar recebimento".
  '@/components/ui/dialog': "import * as React from 'react'; const Pass = ({ children }) => React.createElement(React.Fragment, null, children);"
    + ' export const Dialog = Pass, DialogTrigger = Pass, DialogContent = Pass, DialogHeader = Pass, DialogFooter = Pass, DialogTitle = Pass,'
    + ' DialogDescription = Pass, DialogClose = Pass;',
};
async function menu(file: string, name: string) {
  const result = await esbuild.build({ ...options, entryPoints: [resolve(file)], plugins: [{ name: 'stubs', setup(build: {
    onResolve: (o: { filter: RegExp }, f: (a: { path: string }) => unknown) => void;
    onLoad: (o: { filter: RegExp; namespace: string }, f: (a: { path: string }) => unknown) => void;
  }) {
    build.onResolve({ filter: /^(next\/(navigation|link|image)|@\/components\/staff\/staff-session|@\/components\/ui\/(sheet|dialog))$/ }, args => ({ path: args.path, namespace: 'stub' }));
    build.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: process.cwd() }));
  } }] });
  return load(result.outputFiles[0].text)[name];
}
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
  const Sidebar = await menu('src/components/layout/sidebar.tsx', 'Sidebar');
  const Header = await menu('src/components/layout/header.tsx', 'Header');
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

test('o diálogo da linha recebe a conta: valor e data preenchidos, resumo, carregando e erro com Tentar de novo', async () => {
  const OpenView = await menu('src/components/earnings/cash-closing-screen.tsx', 'CashClosingView');
  const draw = (details: Props) => render(React.createElement(OpenView, {
    overview, filter: 'all', query: '', expanded: null, details, canVoid: true, busy: false,
    onFilter: noop, onQuery: noop, onToggle: noop, onOpenReceive: noop, onReceive: reject, onVoid: reject,
  }));
  const ready = row(draw({ [ids.marcos]: { status: 'ready', detail: marcos } }), ids.marcos);
  assert.match(ready, /value="412,40"/);
  assert.match(ready, /value="2026-12-10"/);
  assert.match(ready, /Marcos Silva · R\$ 412,40 a repassar em 6 entregas/);
  assert.match(ready, /Quita as 6 entregas de 08\/12 a 10\/12\./);
  assert.match(row(draw({}), ids.marcos), /Carregando as entregas/);
  const failed = row(draw({ [ids.marcos]: { status: 'error', message: 'Falhou aqui.' } }), ids.marcos);
  assert.match(failed, /As entregas não carregaram\. Falhou aqui\./);
  assert.match(failed, />Tentar de novo</);
  assert.match(failed, />Cancelar</);
  assert.ok(!failed.includes('Carregando'), failed);
});
