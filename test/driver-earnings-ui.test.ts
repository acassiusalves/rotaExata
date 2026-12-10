import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { existsSync,readdirSync,readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const { buildSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function component<T>(file: string, name: string) {
  const compiled = buildSync({ entryPoints: [resolve(file)], bundle: true, external: ['react', 'react-dom'],
    mainFields: ['module', 'main'], platform: 'node', format: 'cjs', jsx: 'automatic', write: false });
  const module = { exports: {} as Record<string, T> };
  runInNewContext(compiled.outputFiles[0].text, { module, exports: module.exports, require, process });
  return module.exports[name];
}

const ui = 'src/components/earnings/driver/earnings-ui.tsx';
const StateChip = component<(props: Record<string, unknown>) => unknown>(ui, 'StateChip');
const DriverOnlyNotice = component<(props: Record<string, unknown>) => unknown>(ui, 'DriverOnlyNotice');
const ScreenMessage = component<(props: Record<string, unknown>) => unknown>(ui, 'ScreenMessage');

test('StateChip mostra o texto com a cor do tom', () => {
  const html = renderToStaticMarkup(React.createElement(StateChip, { label: 'Fechada · aguardando pagamento', tone: 'amber' }));
  assert.match(html, /Fechada · aguardando pagamento/);
  assert.match(html, /bg-amber-100/);
});

test('DriverOnlyNotice avisa e leva de volta para Meus ganhos', () => {
  const html = renderToStaticMarkup(React.createElement(DriverOnlyNotice));
  assert.match(html, /Disponível só na conta do entregador\./);
  assert.match(html, /href="\/driver\/earnings"/);
});

test('ScreenMessage com retry tem o botão Tentar novamente', () => {
  const html = renderToStaticMarkup(React.createElement(ScreenMessage, { title: 'Sem conexão', retry() {} }));
  assert.match(html, /<button[^>]*>Tentar novamente<\/button>/);
});

test('telas novas leem só com o request do app (modo operador)', () => {
  const files = [...readdirSync('src/components/earnings/driver').map(f => 'src/components/earnings/driver/' + f),
    'src/app/(earnings)/driver/earnings/pagamentos/page.tsx', 'src/app/(earnings)/driver/earnings/semana/[semana]/[dia]/page.tsx',
    'src/app/(earnings)/driver/earnings/semana/[semana]/[dia]/pedido/page.tsx'].filter(existsSync);
  for (const file of files) assert.ok(!readFileSync(file, 'utf8').includes('useEarnings('), file);
});

// ---- Meus ganhos (tarefa 4) ----
import { emptyLiveWeekPage, liveWeekPage, page as samplePage, statement as sampleStatement, wallet as sampleWallet, weekByStart } from './support/driver-earnings-fixtures.ts';

type Props = Record<string, unknown>;
const walletCard = 'src/components/earnings/driver/wallet-card.tsx';
const WalletCard = component<(props: Props) => unknown>(walletCard, 'WalletCard');
const DayChart = component<(props: Props) => unknown>('src/components/earnings/driver/day-chart.tsx', 'DayChart');
const WeekSummary = component<(props: Props) => unknown>('src/components/earnings/driver/week-summary.tsx', 'WeekSummary');
const render = (node: unknown) => (renderToStaticMarkup(node) as string).replace(/ /g, ' ');

test('WalletCard mostra o a receber, a semana, o recebido no mês e o link de pagamentos', () => {
  const html = render(React.createElement(WalletCard, { wallet: sampleWallet }));
  assert.match(html, /R\$ 920,00/);
  assert.match(html, /Semana de 30\/11 a 06\/12 · fechada em 08\/12/);
  assert.match(html, /Recebido em dezembro/);
  assert.match(html, /R\$ 912,00/);
  assert.match(html, /href="\/driver\/earnings\/pagamentos"/);
  assert.match(html, /Semana atual, até agora/);
  assert.match(html, /R\$ 385,00/);
});

test('WalletCard com duas semanas a receber e sem nenhuma', () => {
  const second = { ...weekByStart('2026-11-30'), weekStart: '2026-11-23', payout: null };
  const two = { ...sampleWallet, weeks: [weekByStart('2026-11-30'), second] };
  assert.match(render(React.createElement(WalletCard, { wallet: two })), /2 semanas fechadas/);
  const none = { ...sampleWallet, weeks: [weekByStart('2026-11-23')], advances: [] };
  const html = render(React.createElement(WalletCard, { wallet: none }));
  assert.match(html, /Nada a receber agora/);
  assert.match(html, /R\$ 0,00/);
  assert.ok(!html.includes('Semana atual'));
});

test('DayChart zerado não tem NaN e tem 7 links com R$ 0,00', () => {
  const html = render(React.createElement(DayChart, { days: [], weekStart: '2026-11-30' }));
  assert.ok(!html.includes('NaN'));
  assert.equal((html.match(/<a [^>]*aria-label="[^"]*R\$ 0,00"/g) ?? []).length, 7);
  assert.equal((html.match(/height:3px/g) ?? []).length, 7);
});

test('DayChart com valores: link por dia, rótulo acessível e altura proporcional', () => {
  const html = render(React.createElement(DayChart, { days: sampleStatement.days, weekStart: '2026-11-30', selected: '2026-12-03' }));
  assert.match(html, /href="\/driver\/earnings\/semana\/2026-11-30\/2026-12-03"/);
  assert.match(html, /aria-label="Quinta, R\$ \d+,\d\d"/);
  assert.match(html, /height:120px/);
  assert.match(html, /height:3px/);
});

test('WeekSummary de semana fechada sem pagamento', () => {
  const html = render(React.createElement(WeekSummary, { page: samplePage, week: weekByStart('2026-11-30'), onWeek() {} }));
  assert.match(html, /Fechada · aguardando pagamento/);
  assert.match(html, /Meta batida/);
  assert.match(html, /Saldo da semana/);
  assert.match(html, /href="\/driver\/earnings\/semana\/2026-11-30\/2026-12-03"/);
  assert.match(html, /Adiantamento/);
  assert.match(html, /Pago em 03\/12/);
  assert.match(html, /Quinta, 03\/12/);
  assert.match(html, /1 falha/);
  assert.ok(!html.includes('Semana em conferência'));
});

test('WeekSummary: dica das taxas conta pedidos com taxa; extrato salvo sem paid usa realized', () => {
  const closing = samplePage.closing!;
  const html = render(React.createElement(WeekSummary, { page: samplePage, week: weekByStart('2026-11-30'), onWeek() {} }));
  assert.match(html, new RegExp(closing.statement.totals.paid + ' pedidos com taxa'));
  const { paid: _paid, ...savedTotals } = closing.statement.totals;
  const saved = { ...samplePage, closing: { ...closing, statement: { ...closing.statement, totals: { ...savedTotals, realized: 20 } } } };
  assert.match(render(React.createElement(WeekSummary, { page: saved, week: weekByStart('2026-11-30'), onWeek() {} })), /20 pedidos com taxa/);
});

test('WeekSummary de semana em conferência avisa que os valores mudam', () => {
  const draft = weekByStart('2026-12-07');
  const draftPage = { ...samplePage, closing: { ...samplePage.closing!, weekStart: '2026-12-07', status: 'draft' as const, closedAt: null } };
  const html = render(React.createElement(WeekSummary, { page: draftPage, week: draft, onWeek() {} }));
  assert.match(html, /Em conferência/);
  assert.match(html, /Semana em conferência: os valores podem mudar até o fechamento\./);
});

test('WeekSummary de semana fechada com saldo negativo', () => {
  const negative = weekByStart('2026-11-09');
  const negativePage = { ...samplePage, closing: { ...samplePage.closing!, weekStart: '2026-11-09' } };
  const html = render(React.createElement(WeekSummary, { page: negativePage, week: negative, onWeek() {} }));
  assert.match(html, /Saldo negativo de R\$ 20,00/);
});

test('WeekSummary: setas desabilitadas nas pontas e seletor com todas as semanas', () => {
  const newest = render(React.createElement(WeekSummary, { page: samplePage, week: weekByStart('2026-12-07'), onWeek() {} }));
  assert.match(newest, /<button[^>]*aria-label="Próxima semana"[^>]*disabled|<button[^>]*disabled[^>]*aria-label="Semana mais recente"/);
  assert.equal((newest.match(/<option /g) ?? []).length, 5);
});

test('nenhum arquivo de src/app sem "use client" importa @/lib/earnings/client (virava referência de cliente no servidor)', () => {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? walk(dir + '/' + entry.name) : /\.(ts|tsx)$/.test(entry.name) ? [dir + '/' + entry.name] : []);
  const offenders = walk('src/app').filter(file => {
    const source = readFileSync(file, 'utf8');
    return !/^\s*(\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*['"]use client['"]/.test(source) && source.includes('@/lib/earnings/client');
  });
  assert.deepEqual(offenders, []);
  assert.ok(!readFileSync('src/lib/earnings/flags.ts', 'utf8').includes('use client'));
  assert.match(readFileSync('src/app/(earnings)/driver/earnings/layout.tsx', 'utf8'), /@\/lib\/earnings\/flags/);
});

test('cores explícitas: valores do cartão em branco e totais em texto principal', () => {
  const card = render(React.createElement(WalletCard, { wallet: sampleWallet }));
  assert.match(card, /<p class="[^"]*text-white[^"]*">R\$ /);
  assert.ok(!card.includes('text-white/80'));
  const summary = render(React.createElement(WeekSummary, { page: samplePage, week: weekByStart('2026-11-30'), onWeek() {} }));
  assert.match(summary, /tabular-nums text-foreground">R\$ 440,00/);
});

// ---- prévia da semana atual (etapa 4, tarefa 5) ----
const liveWeek = (livePage: typeof liveWeekPage) => livePage.weeks[0];

test('prévia: selo, aviso, hora e pedidos a confirmar', () => {
  const html = render(React.createElement(WeekSummary, { page: liveWeekPage, week: liveWeek(liveWeekPage), onWeek() {} }));
  assert.match(html, /Prévia · semana em andamento/);
  assert.match(html, /Prévia da semana em andamento: os valores mudam com as entregas/);
  assert.match(html, /Prévia atualizada às/);
  assert.match(html, /\+ 2 pedidos a confirmar/);
  assert.ok(!html.includes('Semana em conferência'));
});

test('prévia: sem linha do bônus e total explicado', () => {
  const html = render(React.createElement(WeekSummary, { page: liveWeekPage, week: liveWeek(liveWeekPage), onWeek() {} }));
  assert.ok(!html.includes('Bônus de entregas realizadas'));
  assert.match(html, /Sem o bônus, que entra no fechamento/);
});

test('prévia vazia: R$ 0,00 e nenhum pedido ainda', () => {
  const html = render(React.createElement(WeekSummary, { page: emptyLiveWeekPage, week: liveWeek(emptyLiveWeekPage), onWeek() {} }));
  assert.match(html, /R\$ 0,00/);
  assert.match(html, /Nenhum pedido ainda nesta semana\./);
  assert.ok(!html.includes('NaN'));
});

test('cartão do saldo usa o total da prévia', () => {
  const html = render(React.createElement(WalletCard, { wallet: sampleWallet, liveWeek: { ...liveWeek(liveWeekPage), grossCents: 18900 } }));
  assert.match(html, /Semana atual, até agora/);
  assert.match(html, /R\$ 189,00/);
  assert.ok(!html.includes('R$ 385,00'));
});

test('rascunho salvo continua com o aviso de conferência', () => {
  const draftPage = { ...samplePage, closing: { ...samplePage.closing!, weekStart: '2026-12-07', status: 'draft' as const, closedAt: null } };
  const html = render(React.createElement(WeekSummary, { page: draftPage, week: weekByStart('2026-12-07'), onWeek() {} }));
  assert.match(html, /Semana em conferência: os valores podem mudar até o fechamento\./);
  assert.ok(!html.includes('Prévia atualizada'));
  assert.match(html, /Bônus de entregas realizadas/);
});
