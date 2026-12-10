import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { wallet, week } from './support/driver-earnings-fixtures.ts';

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

type Props = Record<string, unknown>;
const PaymentsView = component<(props: Props) => unknown>('src/components/earnings/driver/payments-view.tsx', 'PaymentsView');
const render = (props: Props) => (renderToStaticMarkup(React.createElement(PaymentsView, props)) as string).replace(/\u00a0/g, ' ');

test('Pagamentos mostra os dois cartões da carteira de exemplo', () => {
  const html = render({ wallet });
  assert.match(html, /A receber/);
  assert.match(html, /R\$ 920,00/);
  assert.match(html, /1 semana fechada/);
  assert.match(html, /Recebido em dezembro/);
  assert.match(html, /1 semana e 1 adiantamento/);
});

test('Pagamentos lista dezembro: semana de 30/11, adiantamento, semana de 23/11', () => {
  const html = render({ wallet });
  const a = html.indexOf('Semana de 30/11 a 06/12');
  const b = html.indexOf('Adiantamento');
  const c = html.indexOf('Semana de 23/11 a 29/11');
  assert.ok(a > 0 && a < b && b < c, [a, b, c].join(','));
  assert.match(html, /Fechada em 08\/12 · total bruto R\$ 1\.020,00 menos adiantamento/);
  assert.match(html, /Pago em 02\/12 · Pix/);
  assert.match(html, /Aguardando pagamento/);
});

test('o adiantamento não mostra a forma de pagamento', () => {
  const html = render({ wallet });
  assert.match(html, /Pago em 03\/12 · descontado da semana de 30\/11/);
  const line = html.match(/Pago em 03\/12[^<]*/)![0];
  assert.ok(!line.includes('Pix'), line);
});

test('Pagamentos por rota leva ao extrato antigo', () => {
  const html = render({ wallet });
  assert.match(html, /Pagamentos por rota/);
  assert.match(html, /Sistema anterior, até 22\/11/);
  assert.match(html, /href="\/driver\/earnings\/por-rota"/);
});

test('semana negativa de novembro mostra Saldo negativo e fica fora do a receber', () => {
  const html = render({ wallet });
  assert.match(html, /Novembro/);
  assert.match(html, /Saldo negativo/);
  assert.ok(!html.includes('R$ 900,00'));
});

test('carteira vazia: nada a receber e nenhum pagamento ainda', () => {
  const html = render({ wallet: { today: '2026-12-09', weeks: [], advances: [] } });
  assert.match(html, /Nada a receber/);
  assert.match(html, /Nenhum pagamento ainda/);
});

test('a nota explica quando a semana em andamento entra', () => {
  assert.match(render({ wallet }), /A semana em andamento entra aqui quando o financeiro fechar\. O pagamento aparece no dia em que for registrado\./);
});

test('a página de pagamentos usa a chave, a carteira e o voltar', () => {
  const file = 'src/app/(earnings)/driver/earnings/pagamentos/page.tsx';
  assert.ok(existsSync(file));
  const source = readFileSync(file, 'utf8');
  assert.ok(!source.includes('useEarnings('));
  assert.match(source, /driverEarningsHomeEnabled/);
  assert.match(source, /Esta tela ainda não está disponível\./);
  assert.match(source, /useDriverWallet/);
  assert.match(source, /earningsErrorText/);
  assert.match(source, /Meus ganhos/);
});

test('semana aguardando sem total bruto mostra só "Fechada em"', () => {
  const awaiting = week({ weekStart: '2026-11-30', grossCents: null, balanceCents: 92000, closedAt: '2026-12-08T13:00:00Z' });
  const html = render({ wallet: { today: '2026-12-09', weeks: [awaiting], advances: [] } });
  assert.match(html, /Fechada em 08\/12/);
  assert.ok(!html.includes('total bruto'), html);
});
