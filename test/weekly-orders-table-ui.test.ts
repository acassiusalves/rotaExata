import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { computeWeeklyStatement, type WeeklyStopInput } from '../src/lib/earnings/weekly.ts';
import { WEEKLY_RULE_V1 } from '../src/lib/earnings/weekly-rule.ts';

const require = createRequire(import.meta.url);
const { buildSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const compiled = buildSync({ entryPoints: [resolve('src/components/earnings/weekly-orders-table.tsx')], bundle: true, external: ['react', 'react-dom'],
  mainFields: ['module', 'main'], platform: 'node', format: 'cjs', jsx: 'automatic', write: false });
const bundle = { exports: {} as Record<string, unknown> };
runInNewContext(compiled.outputFiles[0].text, { module: bundle, exports: bundle.exports, require, process });

const stop = (extra: Partial<WeeklyStopInput>): WeeklyStopInput => ({
  stopKey: 'r|0', routeId: 'r', routeCode: 'LNS-1', routeDate: '2026-12-11', sequence: 0, orderNumber: 'P1', city: 'Goiânia', neighborhood: null,
  status: 'completed', failureReason: null, wentToLocation: null, cancelled: false, notOrder: false, distanceMeters: 3000, distanceNeedsReview: false, ...extra,
});
const missed = { orderNumber: 'P5271', status: 'failed' as const, failureReason: 'recusou', wentToLocation: false };

function row(extra: Partial<WeeklyStopInput>, readOnly = false) {
  const statement = computeWeeklyStatement({ weekStart: '2026-12-07', stops: [stop(extra)], advances: [], paidBefore: [] });
  const noop = () => {};
  const html: string = renderToStaticMarkup(React.createElement(bundle.exports.WeeklyOrdersTable, {
    driver: { statement, marks: [], credits: {}, relatedFees: {}, reviews: {}, stopDetails: {}, reviewSummary: { total: 1, confirmed: 0, pending: 1, disputed: 0 } },
    rule: WEEKLY_RULE_V1, readOnly, busy: false, onReview: noop, onDispute: noop, onShowMap: noop, onFee: noop, rowMenu: noop,
  }));
  return html.replace(/\u00a0/g, ' ');
}

test('falha sem ida ao local mostra o lápis e o motivo do zero', () => {
  const html = row(missed);
  assert.match(html, /aria-label="Ajustar frete de P5271 em 11\/12, R\$ 0,00"/);
  assert.match(html, />Não foi ao local</);
});

test('parada sem número mostra o lápis e o motivo do zero', () => {
  const html = row({ orderNumber: null });
  assert.match(html, /aria-label="Ajustar frete da parada sem número em 11\/12, R\$ 0,00"/);
  assert.match(html, />Sem número de pedido</);
});

test('com o frete avulso a linha mostra o valor e troca o motivo do zero pelo aviso do lançamento', () => {
  const paidMiss = row({ ...missed, manualCreditCents: 1200 });
  assert.match(paidMiss, /R\$ 12,00/);
  assert.match(paidMiss, />Manual</);
  assert.match(paidMiss, />Frete sem ida ao local</);
  assert.ok(!paidMiss.includes('>Não foi ao local<'));
  const paidLoose = row({ orderNumber: null, manualCreditCents: 1200 });
  assert.match(paidLoose, />Frete avulso</);
  assert.ok(!paidLoose.includes('>Sem número de pedido<'));
});

test('semana fechada não mostra o lápis, mas explica o zero', () => {
  const html = row(missed, true);
  assert.ok(!html.includes('Ajustar frete'));
  assert.match(html, />Não foi ao local</);
});
