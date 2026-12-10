import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { liveOpenDay, threeStopDay } from './support/driver-earnings-fixtures.ts';
import { computeWeeklyStatement, WEEKLY_POLICY_V1, type WeeklyStopInput } from '../src/lib/earnings/weekly.ts';
import { WEEKLY_RULE_IN_FORCE_V1 } from '../src/lib/earnings/weekly-rule.ts';

const require = createRequire(import.meta.url);
const { buildSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

type Props = Record<string, unknown>;
function component<T>(file: string, name: string) {
  const compiled = buildSync({ entryPoints: [resolve(file)], bundle: true, external: ['react', 'react-dom'],
    mainFields: ['module', 'main'], platform: 'node', format: 'cjs', jsx: 'automatic', write: false });
  const module = { exports: {} as Record<string, T> };
  runInNewContext(compiled.outputFiles[0].text, { module, exports: module.exports, require, process });
  return module.exports[name];
}
const render = (node: unknown) => (renderToStaticMarkup(node) as string).replace(/\u00a0/g, ' ');
const DayView = component<(props: Props) => unknown>('src/components/earnings/driver/day-view.tsx', 'DayView');
const EmptyDay = component<(props: Props) => unknown>('src/components/earnings/driver/day-view.tsx', 'EmptyDay');
const StopDetail = component<(props: Props) => unknown>('src/components/earnings/driver/stop-detail.tsx', 'StopDetail');

const dayProps = { day: threeStopDay, weekStart: '2026-11-30', status: 'closed', filter: 'all', onFilter() {} };

test('DayView mostra cabeçalho, quadro de valores, filtros e a lista', () => {
  const html = render(React.createElement(DayView, dayProps));
  assert.match(html, /Quinta, 3 de dezembro/);
  assert.match(html, /3 pedidos · rota LNS-03/);
  assert.match(html, /Taxas de entrega/);
  assert.match(html, /2 pedidos com taxa/);
  assert.match(html, /O bônus é da semana e entra no total semanal\./);
  assert.match(html, /Todos 3/);
  assert.match(html, /Entregues 1/);
  assert.match(html, /Falhas 2/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /Cliente ausente · foi ao local/);
  assert.match(html, /Endereço incorreto · não foi ao local/);
  assert.match(html, /Sem taxa/);
  assert.match(html, /href="\/driver\/earnings\/semana\/2026-11-30\/2026-12-03\/pedido\?parada=r-2026-12-03%7C1"/);
  assert.ok(!html.includes('Semana em conferência'));
});

test('DayView com filtro de falhas esconde a entrega; semana aberta mostra o aviso', () => {
  const html = render(React.createElement(DayView, { ...dayProps, filter: 'failed', status: 'draft' }));
  assert.ok(!html.includes('P033') && !html.includes('r-2026-12-03%7C0'));
  assert.match(html, /r-2026-12-03%7C1/);
  assert.match(html, /Semana em conferência: os valores podem mudar até o fechamento\./);
});

test('StopDetail de falha com ida ao local mostra ganhos, distância da loja e explicação', () => {
  const stop = threeStopDay.stops.find(item => item.sequence === 1)!;
  const html = render(React.createElement(StopDetail, { stop, rule: WEEKLY_RULE_IN_FORCE_V1.definition, adjustedVisit: false }));
  assert.match(html, /R\$ 12,00/);
  assert.match(html, /Distância da loja/);
  assert.match(html, /9,1 km/);
  assert.match(html, /Informado por você no app/);
  assert.match(html, /Faixa de 7 a 15 km/);
  assert.match(html, /Falha com ida ao local: a taxa é paga, mas conta como falha na meta do bônus\./);
  assert.match(html, /Cliente ausente/);
  assert.ok(!html.includes('Abrir chamado'));
  assert.ok(!html.replace('Cliente ausente', '').toLowerCase().includes('cliente'));
});

test('StopDetail com visita ajustada pelo financeiro', () => {
  const stop = threeStopDay.stops.find(item => item.sequence === 1)!;
  const html = render(React.createElement(StopDetail, { stop, rule: WEEKLY_RULE_IN_FORCE_V1.definition, adjustedVisit: true }));
  assert.match(html, /Ajustado pelo financeiro/);
});

test('contagens dos filtros batem com as linhas da lista em cada filtro', () => {
  for (const [filter, label] of [['all', 'Todos'], ['delivered', 'Entregues'], ['failed', 'Falhas']] as const) {
    const html = render(React.createElement(DayView, { ...dayProps, filter }));
    const rows = (html.match(/pedido\?parada=/g) ?? []).length;
    assert.match(html, new RegExp(label + ' ' + rows + '<|' + label + ' ' + rows + '$|' + label + ' ' + rows + '[^0-9]'), filter);
  }
});

test('dia vazio mostra o cabeçalho, R$ 0,00 e a mensagem', () => {
  const html = render(React.createElement(EmptyDay, { date: '2026-12-05' }));
  assert.match(html, /<h1[^>]*>Sábado, 5 de dezembro<\/h1>/);
  assert.match(html, /R\$ 0,00/);
  assert.match(html, /Nenhum pedido neste dia\./);
});

test('extrato salvo antes da mudança (sem paid) usa realized como pedidos com taxa', () => {
  const { paid: _paid, ...saved } = threeStopDay;
  const html = render(React.createElement(DayView, { ...dayProps, day: { ...saved, realized: 2 } }));
  assert.match(html, /2 pedidos com taxa/);
});

test('1 pedido usa o singular', () => {
  const one = { ...threeStopDay, stops: threeStopDay.stops.slice(0, 1), paid: 1, realized: 1 };
  const html = render(React.createElement(DayView, { ...dayProps, day: one }));
  assert.match(html, /1 pedido · rota/);
  assert.match(html, /1 pedido com taxa</);
});

const openStop = liveOpenDay.stops.find(item => item.status === 'open')!;
const liveDayProps = { day: liveOpenDay, weekStart: '2026-12-07', status: 'draft', filter: 'all', onFilter() {}, live: true };
const liveNote = 'Prévia da semana em andamento: os valores mudam com as entregas e só valem depois do fechamento.';

test('dia da prévia: parada sem resultado é pendente, a entregar', () => {
  const html = render(React.createElement(DayView, liveDayProps));
  assert.match(html, />Pendente</);
  assert.match(html, />A entregar</);
  assert.ok(!html.includes('Sem resultado'));
  assert.ok(!html.includes('Sem taxa'));
});

test('dia da prévia: parada aberta que não é pedido não mostra Pendente nem A entregar', () => {
  const input: WeeklyStopInput = {
    stopKey: 'n1', routeId: 'r1', routeCode: 'R1', routeDate: '2026-12-08', sequence: 1, orderNumber: null,
    city: 'Goiânia', neighborhood: 'Centro', status: 'open', failureReason: null, wentToLocation: null,
    cancelled: false, notOrder: false, distanceMeters: 3000, distanceNeedsReview: false,
  };
  const day = computeWeeklyStatement({ weekStart: '2026-12-07', stops: [input], advances: [], paidBefore: [] }, WEEKLY_POLICY_V1).days[0];
  assert.equal(day.stops[0].classification, 'not_order');
  const html = render(React.createElement(DayView, { ...liveDayProps, day }));
  assert.ok(!html.includes('Pendente') && !html.includes('A entregar'));
  assert.match(html, /Não é pedido, sem taxa/);
  const detail = render(React.createElement(StopDetail, { stop: day.stops[0], rule: WEEKLY_RULE_IN_FORCE_V1.definition, adjustedVisit: false, live: true }));
  assert.ok(!detail.includes('A entregar') && !detail.includes('Pendente'));
});

test('dia da prévia: bônus entra no fechamento; semana salva mantém a frase antiga', () => {
  const html = render(React.createElement(DayView, liveDayProps));
  assert.match(html, /O bônus é da semana e entra no fechamento\./);
  assert.ok(!html.includes('total semanal'));
});

test('dia da prévia: aviso de prévia no lugar do de conferência', () => {
  const html = render(React.createElement(DayView, liveDayProps));
  assert.ok(html.includes(liveNote));
  assert.ok(!html.includes('Semana em conferência'));
});

test('pedido da prévia: sem resultado mostra a entregar e a nota', () => {
  const html = render(React.createElement(StopDetail, { stop: openStop, rule: WEEKLY_RULE_IN_FORCE_V1.definition, adjustedVisit: false, live: true }));
  assert.match(html, />A entregar</);
  assert.match(html, /A taxa entra quando você registrar a entrega/);
  assert.ok(!html.includes('Sem taxa'));
  assert.match(html, />Pendente</);
  assert.match(html, /Conta na meta quando você registrar o resultado\./);
  assert.ok(!html.includes('Não conta na meta do bônus'));
});

test('pedido da prévia: ida ao local ajustada pelo financeiro', () => {
  const stop = threeStopDay.stops.find(item => item.sequence === 1)!;
  const html = render(React.createElement(StopDetail, { stop, rule: WEEKLY_RULE_IN_FORCE_V1.definition, adjustedVisit: true, live: true }));
  assert.match(html, /Ajustado pelo financeiro/);
});

test('dia de semana salva continua com Sem resultado e Sem taxa', () => {
  const html = render(React.createElement(DayView, { ...liveDayProps, live: false, status: 'closed' }));
  assert.match(html, /Sem resultado/);
  assert.match(html, />Sem taxa</);
  assert.ok(!html.includes('Pendente') && !html.includes('A entregar'));
  const detail = render(React.createElement(StopDetail, { stop: openStop, rule: WEEKLY_RULE_IN_FORCE_V1.definition, adjustedVisit: false }));
  assert.match(detail, /Sem taxa/);
  assert.ok(!detail.includes('A entregar'));
});
