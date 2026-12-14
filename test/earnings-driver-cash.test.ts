import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { cashCardVisible } from '../src/lib/earnings/cash-text.ts';

const require = createRequire(import.meta.url);
const { buildSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function component(file: string, name: string) {
  const compiled = buildSync({ entryPoints: [resolve(file)], bundle: true, external: ['react', 'react-dom'],
    mainFields: ['module', 'main'], platform: 'node', format: 'cjs', jsx: 'automatic', write: false });
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(compiled.outputFiles[0].text, { module, exports: module.exports, require, process });
  return module.exports[name] as (props: Record<string, unknown>) => unknown;
}
const CashCard = component('src/components/earnings/driver/cash-card.tsx', 'CashCard');
const CashView = component('src/components/earnings/driver/cash-view.tsx', 'CashView');
const html = (Component: (props: Record<string, unknown>) => unknown, props: Record<string, unknown>) =>
  (renderToStaticMarkup(React.createElement(Component, props)) as string).replace(/ /g, ' ');

const item = (stopKey: string, routeDay: string, cents: number, coveredCents = 0, settledOn: string | null = null) =>
  ({ stopKey, routeDay, routeCode: 'R-1', orderNumber: '#' + stopKey, customerName: 'Cliente ' + stopKey, deliveredAt: null, cents, coveredCents, settledOn });
const pendingCash = {
  stale: false, pendingCents: 54000, openCents: 54000, creditCents: 0, collectedCents: 60000, receivedCents: 6000,
  collections: [
    item('1', '2026-12-08', 7200), item('2', '2026-12-08', 8000), item('3', '2026-12-09', 12060, 6010), item('4', '2026-12-10', 6000),
    item('5', '2026-12-10', 6000), item('6', '2026-12-10', 6000), item('7', '2026-12-05', 8990, 8990, '2026-12-09'),
  ],
  receipts: [{ receivedOn: '2026-12-09', cents: 15000 }, { receivedOn: '2026-12-02', cents: 9000 }],
};
const zero = { stale: false, pendingCents: 0, openCents: 0, creditCents: 0, collectedCents: 8990, receivedCents: 8990, collections: [item('7', '2026-12-05', 8990, 8990, '2026-12-09')], receipts: [{ receivedOn: '2026-12-09', cents: 8990 }] };

test('o cartão com pendente mostra o valor, o resumo, o último repasse e o link', () => {
  const out = html(CashCard, { cash: pendingCash });
  assert.match(out, /Dinheiro a repassar/);
  assert.match(out, /R\$ 540,00/);
  assert.match(out, /6 entregas em dinheiro desde terça, 08\/12/);
  assert.match(out, /Último repasse confirmado: R\$ 150,00 em 09\/12/);
  assert.match(out, /Ver entregas em dinheiro/);
  assert.match(out, /href="\/driver\/earnings\/caixa"/);
});

test('o cartão zerado mostra Tudo repassado, R$ 0,00, a frase da prévia e o último repasse', () => {
  const out = html(CashCard, { cash: zero });
  assert.match(out, /Tudo repassado[\s\S]*R\$ 0,00[\s\S]*Você não tem dinheiro a repassar\./);
  assert.match(out, /Último repasse confirmado: R\$ 89,90 em 09\/12/);
  assert.ok(!out.includes('Dinheiro a repassar</p>'));
  assert.ok(!out.includes('bg-amber-100'));
});

test('o cartão com crédito mostra o texto de crédito do app', () => {
  const out = html(CashCard, { cash: { ...zero, pendingCents: -1200, creditCents: 1200 } });
  assert.match(out, /Você repassou R\$ 12,00 a mais/);
});

test('sem movimento nos 60 dias o cartão não aparece (R7)', () => {
  assert.equal(cashCardVisible({ pendingCents: 0, openCents: 0, creditCents: 0, collections: [], receipts: [] }), false);
  assert.equal(cashCardVisible(zero), true);
  assert.equal(cashCardVisible(pendingCash), true);
});

test('a página agrupa por dia, do mais novo ao mais antigo, e mostra a entrega parcial', () => {
  const out = html(CashView, { cash: pendingCash });
  const a = out.indexOf('Quinta, 10/12 · R$ 180,00');
  const b = out.indexOf('Quarta, 09/12 · R$ 120,60');
  const c = out.indexOf('Terça, 08/12 · R$ 152,00');
  const d = out.indexOf('Sábado, 05/12 · R$ 89,90');
  assert.ok(a > 0 && a < b && b < c && c < d, [a, b, c, d].join(','));
  assert.match(out, /Falta R\$ 60,50/);
  assert.match(out, /Repassada em 09\/12/);
  assert.match(out, /A repassar/);
  assert.match(out, /Repasse o dinheiro ao financeiro\. Quando ele confirmar, a entrega aparece como repassada\./);
  assert.ok(out.indexOf('#1') < out.indexOf('#2'));
});

test('a página lista os repasses confirmados com o dia da semana, a data e o valor', () => {
  const out = html(CashView, { cash: pendingCash });
  const receipts = out.slice(out.indexOf('Repasses confirmados'));
  assert.ok(receipts.length < out.length);
  assert.match(receipts, /Quarta, 09\/12[\s\S]*R\$ 150,00[\s\S]*Quarta, 02\/12[\s\S]*R\$ 90,00/);
});

test('a página Dinheiro das entregas usa o texto do caixa desligado no erro', () => {
  const page = readFileSync('src/app/(earnings)/driver/earnings/caixa/page.tsx', 'utf8');
  assert.match(page, /driverCashErrorText\(cash\.error, earningsErrorText\)/);
});

test('nada do entregador mostra observação nem quem confirmou', () => {
  const dirty = { ...pendingCash, receipts: [{ receivedOn: '2026-12-09', cents: 100, note: 'SEGREDO', createdByName: 'Carla' }] };
  const out = html(CashView, { cash: dirty }) + html(CashCard, { cash: dirty });
  assert.ok(!/SEGREDO|Carla|Confirmado por/.test(out));
});

test('a tela inicial só monta o cartão com a chave ligada e esconde erro do caixa', () => {
  const home = readFileSync('src/components/earnings/driver/driver-earnings-home.tsx', 'utf8');
  assert.match(home, /NEXT_PUBLIC_ROTA_CASH_ENABLED === 'true' && <DriverCashSection \/>/);
  assert.match(home, /cash\.data && cashCardVisible\(cash\.data\)/);
  assert.ok(!/cash\.error/.test(home));
});

test('cartão em crédito não diz "Dinheiro a repassar" nem usa o ícone âmbar de dívida', () => {
  const out = html(CashCard, { cash: { ...zero, pendingCents: -1200, creditCents: 1200 } });
  assert.ok(!out.includes('Dinheiro a repassar'), out);
  assert.match(out, /Crédito/);
  assert.match(out, /Você repassou R\$ 12,00 a mais/);
  assert.ok(!out.includes('bg-amber-100'));
});

test('página em crédito mostra Crédito e não A repassar', () => {
  const out = html(CashView, { cash: { ...zero, pendingCents: -1200, creditCents: 1200 } });
  assert.match(out, /Crédito/);
  assert.match(out, /Você repassou R\$ 12,00 a mais/);
  assert.ok(!out.includes('A repassar</p>'), out);
});

test('página com saldo zerado mostra Tudo repassado, sem A repassar R$ 0,00', () => {
  const out = html(CashView, { cash: zero });
  assert.match(out, /Tudo repassado/);
  assert.ok(!out.includes('A repassar</p>') && !out.includes('R$ 0,00'), out);
});

test('app: em aberto e crédito ao mesmo tempo mostra o valor em aberto e a linha do crédito', () => {
  const both = { ...pendingCash, pendingCents: 10290, openCents: 10990, creditCents: 700 };
  const card = html(CashCard, { cash: both });
  assert.match(card, /Dinheiro a repassar/);
  assert.match(card, /R\$ 109,90/);
  assert.match(card, /Você repassou R\$ 7,00 a mais/);
  const view = html(CashView, { cash: both });
  assert.match(view, /A repassar/);
  assert.match(view, /R\$ 109,90/);
  assert.match(view, /Você repassou R\$ 7,00 a mais/);
});

test('app: só crédito mostra Crédito, o valor do crédito e a linha', () => {
  const only = { ...zero, pendingCents: -700, openCents: 0, creditCents: 700 };
  for (const out of [html(CashCard, { cash: only }), html(CashView, { cash: only })]) {
    assert.match(out, /Crédito/);
    assert.match(out, /R\$ 7,00/);
    assert.match(out, /Você repassou R\$ 7,00 a mais/);
    assert.ok(!out.includes('Tudo repassado'));
  }
});

test('app: o valor a repassar vem de openCents, não de pendingCents', () => {
  const cash = { ...pendingCash, pendingCents: 0, openCents: 10990, creditCents: 0 };
  assert.match(html(CashCard, { cash }), /Dinheiro a repassar[\s\S]*R\$ 109,90/);
  assert.match(html(CashView, { cash }), /A repassar<\/p>[\s\S]*R\$ 109,90/);
});

test('app: entregas mostram "Repassada em 11/12" e "A repassar"', () => {
  const cash = { ...pendingCash, collections: [item('8', '2026-12-10', 5000, 5000, '2026-12-11'), item('9', '2026-12-10', 5000)] };
  const out = html(CashView, { cash });
  assert.match(out, /Repassada em 11\/12/);
  assert.match(out, /A repassar/);
});

test('app: entrega repassada por Pix mostra "Repassada por Pix em 14/12"', () => {
  const cash = { ...pendingCash, collections: [{ ...item('8', '2026-12-10', 700, 700, '2026-12-14'), receivedVia: 'pix' }] };
  assert.match(html(CashView, { cash }), /Repassada por Pix em 14\/12/);
});
