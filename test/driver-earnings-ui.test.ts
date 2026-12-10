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
