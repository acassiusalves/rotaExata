import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addressKey, computeWeeklyStatement, mondayOf, routeDayFromInstant, stopFee, weeklyFeeMode,
  type WeeklyAdvance, type WeeklyInput, type WeeklyStatement, type WeeklyStopInput,
} from '../src/lib/earnings/weekly.ts';
import { unpaidReason, weeklyOutcomeCounts, weeklyStopFacts, weeklyStopSituation } from '../src/lib/earnings/weekly-contract.ts';

// st: ok = entregue; foi = falhou, foi até o local (ausente); recus = falhou, foi até o local (recusou);
// falha = falhou, não foi até o local; jun = falhou, foi até o local, pedido pago em outra parada; aberta = pendente.
type Fixture = { p: string; cidade: string; bairro: string; km: number | null; taxa: number; st: 'ok' | 'foi' | 'recus' | 'falha' | 'jun' | 'aberta'; motivo?: 'ausente' | 'recusou' };
type FixtureDay = { data: string; rota: string; itens: Fixture[] };

function toStops(days: FixtureDay[]): WeeklyStopInput[] {
  return days.flatMap(day => day.itens.map((item, sequence) => {
    const failed = item.st === 'foi' || item.st === 'recus' || item.st === 'falha' || item.st === 'jun';
    return {
      stopKey: day.rota + '|' + sequence,
      routeId: day.rota,
      routeCode: day.rota,
      routeDate: day.data,
      sequence,
      orderNumber: item.p,
      city: item.cidade,
      neighborhood: item.bairro,
      status: item.st === 'ok' ? 'completed' : item.st === 'aberta' ? 'open' : 'failed',
      failureReason: failed ? (item.motivo ?? (item.st === 'recus' || item.st === 'jun' ? 'recusou' : 'ausente')) : null,
      wentToLocation: failed ? item.st !== 'falha' : null,
      cancelled: false,
      notOrder: false,
      distanceMeters: item.km === null ? null : Math.round(item.km * 1000),
      distanceNeedsReview: false,
    } satisfies WeeklyStopInput;
  }));
}

const DAYS_RAFAEL: FixtureDay[] = [
  { data: '2026-11-24', rota: 'LNS-0428-A', itens: [
    { p: 'P4973', cidade: 'Senador Canedo', bairro: 'Jardim Liberdade', km: null, taxa: 22, st: 'ok' },
    { p: 'P4970', cidade: 'Goiânia', bairro: 'Goiânia 2', km: 11.4, taxa: 12, st: 'ok' },
    { p: 'P4962', cidade: 'Goiânia', bairro: 'Jardim Curitiba', km: 19.7, taxa: 15, st: 'ok' },
    { p: 'P4967', cidade: 'Goianira', bairro: 'Residencial Triunfo', km: null, taxa: 22, st: 'ok' },
    { p: 'P4969', cidade: 'Goiânia', bairro: 'Tropical Ville', km: 17.4, taxa: 15, st: 'ok' },
    { p: 'P4950', cidade: 'Trindade', bairro: 'Residencial Nova Canaã', km: null, taxa: 22, st: 'ok' },
  ] },
  { data: '2026-11-26', rota: 'LNS-0430-A', itens: [
    { p: 'P4992', cidade: 'Goiânia', bairro: 'Setor Oeste', km: 4.8, taxa: 7, st: 'ok' },
    { p: 'P4986', cidade: 'Goiânia', bairro: 'Setor Oeste', km: 4.9, taxa: 7, st: 'ok' },
    { p: 'P4985', cidade: 'Goiânia', bairro: 'Ipiranga', km: 10.4, taxa: 12, st: 'ok' },
    { p: 'P4989', cidade: 'Goiânia', bairro: 'Jardim Balneário Meia Ponte', km: 15.4, taxa: 15, st: 'ok' },
    { p: 'P4982', cidade: 'Goiânia', bairro: 'São Domingos', km: 21.7, taxa: 15, st: 'ok' },
    { p: 'P4987', cidade: 'Goiânia', bairro: 'São Carlos', km: 22.7, taxa: 15, st: 'ok' },
    { p: 'P4978', cidade: 'Aparecida de Goiânia', bairro: 'Jardim Maria Inês', km: 6.5, taxa: 7, st: 'ok' },
  ] },
  { data: '2026-11-27', rota: 'LNS-0431-A', itens: [
    { p: 'P5004', cidade: 'Goiânia', bairro: 'Setor Bueno', km: 2.8, taxa: 7, st: 'foi' },
    { p: 'P5000', cidade: 'Goiânia', bairro: 'Setor Sul', km: 2.5, taxa: 7, st: 'ok' },
    { p: 'P4998', cidade: 'Goiânia', bairro: 'Setor Oeste', km: 5.1, taxa: 7, st: 'ok' },
    { p: 'P5009', cidade: 'Goiânia', bairro: 'Vila da Vitória', km: 12.5, taxa: 12, st: 'ok' },
    { p: 'P5008', cidade: 'Goiânia', bairro: 'Floresta', km: 21.2, taxa: 15, st: 'ok' },
    { p: 'P4995', cidade: 'Goianira', bairro: 'Residencial Lago Azul II', km: null, taxa: 22, st: 'ok' },
    { p: 'P4996', cidade: 'Goianira', bairro: 'Residencial São Pedro', km: null, taxa: 22, st: 'ok' },
  ] },
];
const ADIANTAMENTOS_RAFAEL: WeeklyAdvance[] = [{ id: 'adv-rafael-1', paidOn: '2026-11-25', cents: 43000, note: null }];

const DAYS_LUCAS: FixtureDay[] = [
  { data: '2026-11-23', rota: 'LNS-0427-A', itens: [
    { p: 'P4957', cidade: 'Aparecida de Goiânia', bairro: 'Vila Santa', km: 5.2, taxa: 7, st: 'ok' },
    { p: 'P4953', cidade: 'Goiânia', bairro: 'Setor Marista', km: 2.0, taxa: 7, st: 'foi' },
    { p: 'P4947', cidade: 'Goiânia', bairro: 'Setor Oeste', km: 4.7, taxa: 7, st: 'ok' },
    { p: 'P4965', cidade: 'Goiânia', bairro: 'Setor Bueno', km: 4.5, taxa: 7, st: 'ok' },
    { p: 'P4964', cidade: 'Goiânia', bairro: 'Conjunto Vera Cruz', km: 19.8, taxa: 15, st: 'ok' },
    { p: 'P4963', cidade: 'Goiânia', bairro: 'Residencial Fidelis', km: 16.9, taxa: 0, st: 'jun' },
    { p: 'P4966', cidade: 'Aparecida de Goiânia', bairro: 'Polo Empresarial de Goiás', km: 13.6, taxa: 12, st: 'foi' },
  ] },
  { data: '2026-11-24', rota: 'LNS-0428-B', itens: [
    { p: 'P4968', cidade: 'Goiânia', bairro: 'Setor Leste Universitário', km: 5.8, taxa: 7, st: 'ok' },
    { p: 'P4971', cidade: 'Goiânia', bairro: 'Parque Anhanguera', km: 6.4, taxa: 7, st: 'ok' },
    { p: 'P4972', cidade: 'Aparecida de Goiânia', bairro: 'Cidade Vera Cruz', km: 8.3, taxa: 12, st: 'ok' },
    { p: 'P4963', cidade: 'Goiânia', bairro: 'Residencial Fidelis', km: 16.9, taxa: 15, st: 'ok' },
    { p: 'P4912', cidade: 'Aparecida de Goiânia', bairro: 'Parque das Nações', km: 12.8, taxa: 12, st: 'foi' },
  ] },
  { data: '2026-11-25', rota: 'LNS-0429-A', itens: [
    { p: 'P4981', cidade: 'Goiânia', bairro: 'Parque Amazônia', km: 4.6, taxa: 7, st: 'ok' },
    { p: 'P4977', cidade: 'Goiânia', bairro: 'Setor Sul', km: 2.8, taxa: 7, st: 'foi' },
    { p: 'P4974', cidade: 'Goiânia', bairro: 'Setor Sul', km: 3.8, taxa: 7, st: 'ok' },
    { p: 'P4911', cidade: 'Goiânia', bairro: 'Setor Leste Universitário', km: 4.6, taxa: 0, st: 'falha', motivo: 'recusou' },
    { p: 'P4983', cidade: 'Goiânia', bairro: 'Residencial Mar del Plata', km: 11.8, taxa: 12, st: 'ok' },
    { p: 'P4978', cidade: 'Aparecida de Goiânia', bairro: 'Jardim Maria Inês', km: null, taxa: 0, st: 'aberta' },
    { p: 'P4976', cidade: 'Aparecida de Goiânia', bairro: 'Jardim Buriti Sereno', km: null, taxa: 0, st: 'aberta' },
    { p: 'P4975', cidade: 'Aparecida de Goiânia', bairro: 'Residencial Village Garavelo', km: 14.1, taxa: 12, st: 'recus' },
    { p: 'P4980', cidade: 'Aparecida de Goiânia', bairro: 'Chácara São Pedro', km: null, taxa: 0, st: 'falha' },
  ] },
  { data: '2026-11-26', rota: 'LNS-0430-B', itens: [
    { p: 'P4991', cidade: 'Goiânia', bairro: 'Setor Pedro Ludovico', km: 1.9, taxa: 7, st: 'ok' },
    { p: 'P4984', cidade: 'Goiânia', bairro: 'Parque das Laranjeiras', km: 4.5, taxa: 7, st: 'ok' },
    { p: 'P4903', cidade: 'Goiânia', bairro: 'Residencial Buena Vista III', km: null, taxa: 0, st: 'falha' },
    { p: 'P4988', cidade: 'Aparecida de Goiânia', bairro: 'Madre Germana', km: 22.5, taxa: 15, st: 'ok' },
    { p: 'P4976', cidade: 'Aparecida de Goiânia', bairro: 'Jardim Buriti Sereno', km: 12.5, taxa: 12, st: 'ok' },
    { p: 'P4912', cidade: 'Aparecida de Goiânia', bairro: 'Parque das Nações', km: null, taxa: 0, st: 'falha' },
  ] },
  { data: '2026-11-27', rota: 'LNS-0431-B', itens: [
    { p: 'P4997', cidade: 'Goiânia', bairro: 'Setor Bueno', km: 3.5, taxa: 7, st: 'ok' },
    { p: 'P5006', cidade: 'Goiânia', bairro: 'Setor Castelo Branco', km: 7.3, taxa: 12, st: 'ok' },
    { p: 'P5002', cidade: 'Goiânia', bairro: 'Setor Nossa Senhora Aparecida', km: null, taxa: 0, st: 'falha' },
    { p: 'P5010', cidade: 'Goiânia', bairro: 'Residencial Jardins do Cerrado', km: 23.8, taxa: 15, st: 'ok' },
    { p: 'P5003', cidade: 'Goiânia', bairro: 'Parque Santa Rita', km: 16.5, taxa: 15, st: 'ok' },
    { p: 'P4994', cidade: 'Goiânia', bairro: 'Residencial Forteville', km: 16.2, taxa: 15, st: 'ok' },
    { p: 'P5001', cidade: 'Goiânia', bairro: 'Condomínio das Esmeraldas', km: 17.2, taxa: 15, st: 'ok' },
    { p: 'P5007', cidade: 'Aparecida de Goiânia', bairro: 'Madre Germana', km: 22.5, taxa: 15, st: 'ok' },
    { p: 'P4912', cidade: 'Aparecida de Goiânia', bairro: 'Parque das Nações', km: null, taxa: 0, st: 'falha' },
    { p: 'P4993', cidade: 'Aparecida de Goiânia', bairro: 'Mansões Paraíso', km: 9.3, taxa: 12, st: 'foi' },
  ] },
];
const ADIANTAMENTOS_LUCAS: WeeklyAdvance[] = [{ id: 'adv-lucas-1', paidOn: '2026-11-25', cents: 15000, note: null }];

function run(days: FixtureDay[], advances: WeeklyAdvance[], extra: Partial<WeeklyInput> = {}): WeeklyStatement {
  return computeWeeklyStatement({ weekStart: '2026-11-23', stops: toStops(days), advances, paidBefore: [], ...extra });
}
function stopOf(statement: WeeklyStatement, date: string, order: string) {
  const stop = statement.days.find(day => day.date === date)?.stops.find(item => item.orderNumber === order);
  assert.ok(stop, date + ' ' + order);
  return stop;
}

test('Rafael 23-27/11: saldo R$ 28,00', () => {
  const statement = run(DAYS_RAFAEL, ADIANTAMENTOS_RAFAEL);
  assert.deepEqual(statement.days.map(day => [day.date, day.feesCents]), [['2026-11-24', 10800], ['2026-11-26', 7800], ['2026-11-27', 9200]]);
  assert.equal(statement.totals.feesCents, 27800);
  assert.equal(statement.totals.allowanceCents, 9000);
  // P5004 (falha com ida ao local, taxa paga) agora conta como falha na meta: 19 de 20 = 95%, meta exata, bônus igual.
  assert.equal(statement.totals.paid, 20);
  assert.equal(statement.totals.realized, 19);
  assert.equal(statement.totals.failures, 1);
  assert.equal(statement.totals.realizedBasisPoints, 9500);
  assert.equal(statement.totals.targetMet, true);
  assert.equal(statement.totals.bonusDays, 3);
  assert.equal(statement.totals.bonusCents, 9000);
  assert.equal(statement.totals.grossCents, 45800);
  assert.equal(statement.totals.advancesCents, 43000);
  assert.equal(statement.totals.balanceCents, 2800);
  assert.equal(statement.provisional, false);
  assert.equal(stopOf(statement, '2026-11-27', 'P5004').classification, 'visited_absent');
  assert.equal(stopOf(statement, '2026-11-27', 'P5004').feeCents, 700);
});

test('Lucas 23-27/11: saldo R$ 300,00 e bônus zero com 62,8%', () => {
  const statement = run(DAYS_LUCAS, ADIANTAMENTOS_LUCAS);
  assert.deepEqual(statement.days.map(day => day.feesCents), [5500, 5300, 4500, 4100, 10600]);
  assert.equal(statement.totals.feesCents, 30000);
  assert.equal(statement.totals.allowanceCents, 15000);
  // Agora toda falha conta: 6 sem ida + 6 com ida ao local (taxa paga) + P4963 de segunda (pago na terça) = 13.
  assert.equal(statement.totals.paid, 28);
  assert.equal(statement.totals.realized, 22);
  assert.equal(statement.totals.failures, 13);
  assert.equal(statement.totals.realizedBasisPoints, 6285);
  assert.equal(statement.totals.targetMet, false);
  assert.equal(statement.totals.bonusCents, 0);
  assert.equal(statement.totals.grossCents, 45000);
  assert.equal(statement.totals.balanceCents, 30000);
  assert.equal(statement.totals.open, 2);
  assert.equal(statement.totals.paidElsewhere, 1);
  assert.equal(statement.provisional, false);
  const failures = statement.days.flatMap(day => day.stops.filter(stop => stop.classification === 'failure').map(stop => day.date + ':' + stop.orderNumber));
  assert.deepEqual(failures, ['2026-11-25:P4911', '2026-11-25:P4980', '2026-11-26:P4903', '2026-11-26:P4912', '2026-11-27:P5002', '2026-11-27:P4912']);
});

test('P4963: recusado com entregador no local na segunda e entregue na terça paga só na terça', () => {
  const statement = run(DAYS_LUCAS, ADIANTAMENTOS_LUCAS);
  const monday = stopOf(statement, '2026-11-23', 'P4963');
  assert.equal(monday.classification, 'paid_elsewhere');
  assert.equal(monday.feeCents, 0);
  assert.equal(monday.paidElsewhereOn, '2026-11-24');
  const tuesday = stopOf(statement, '2026-11-24', 'P4963');
  assert.equal(tuesday.classification, 'delivered');
  assert.equal(tuesday.feeCents, 1500);
});

test('P4912: paga na terça (foi até o local) e vira falha na quinta e na sexta', () => {
  const statement = run(DAYS_LUCAS, ADIANTAMENTOS_LUCAS);
  assert.equal(stopOf(statement, '2026-11-24', 'P4912').classification, 'visited_absent');
  assert.equal(stopOf(statement, '2026-11-24', 'P4912').feeCents, 1200);
  assert.equal(stopOf(statement, '2026-11-26', 'P4912').classification, 'failure');
  assert.equal(stopOf(statement, '2026-11-27', 'P4912').classification, 'failure');
});

test('P4978 e P4976 pendentes na quarta ficam fora; P4976 paga na quinta; P4975 recusado no local paga', () => {
  const statement = run(DAYS_LUCAS, ADIANTAMENTOS_LUCAS);
  assert.equal(stopOf(statement, '2026-11-25', 'P4978').classification, 'open');
  assert.equal(stopOf(statement, '2026-11-25', 'P4976').classification, 'open');
  assert.equal(stopOf(statement, '2026-11-25', 'P4976').payable, false);
  assert.equal(stopOf(statement, '2026-11-26', 'P4976').feeCents, 1200);
  assert.equal(stopOf(statement, '2026-11-25', 'P4975').classification, 'visited_refused');
  assert.equal(stopOf(statement, '2026-11-25', 'P4975').feeCents, 1200);
});

test('faixas: 7 km, 7,001 km, 15 km, 15,001 km, cidades fixas e cidade fora da tabela', () => {
  assert.deepEqual(stopFee({ city: 'Goiânia', distanceMeters: 7000 }), { cents: 700, reason: 'distance_band' });
  assert.deepEqual(stopFee({ city: 'Goiânia', distanceMeters: 7001 }), { cents: 1200, reason: 'distance_band' });
  assert.deepEqual(stopFee({ city: 'Aparecida de Goiânia', distanceMeters: 15000 }), { cents: 1200, reason: 'distance_band' });
  assert.deepEqual(stopFee({ city: 'GOIANIA', distanceMeters: 15001 }), { cents: 1500, reason: 'distance_band' });
  assert.deepEqual(stopFee({ city: 'Senador Canedo', distanceMeters: 40000 }), { cents: 2200, reason: 'fixed_city' });
  assert.deepEqual(stopFee({ city: 'Trindade', distanceMeters: null }), { cents: 2200, reason: 'fixed_city' });
  assert.deepEqual(stopFee({ city: 'Goianira', distanceMeters: null }), { cents: 2200, reason: 'fixed_city' });
  assert.deepEqual(stopFee({ city: 'Abadia de Goiás', distanceMeters: 3000 }), { cents: 3000, reason: 'fixed_city' });
  assert.deepEqual(stopFee({ city: 'Hidrolândia', distanceMeters: 20000 }), { cents: null, reason: 'city_not_in_policy' });
  assert.deepEqual(stopFee({ city: 'Goiânia', distanceMeters: null }), { cents: null, reason: 'missing_distance' });
});

test('distância inválida (NaN, infinita, negativa) vira taxa a confirmar; zero é válido; cidade fixa ignora a distância', () => {
  for (const distanceMeters of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1]) {
    assert.deepEqual(stopFee({ city: 'Goiânia', distanceMeters }), { cents: null, reason: 'missing_distance' });
    assert.deepEqual(stopFee({ city: 'Aparecida de Goiânia', distanceMeters }), { cents: null, reason: 'missing_distance' });
  }
  assert.deepEqual(stopFee({ city: 'Goiânia', distanceMeters: 0 }), { cents: 700, reason: 'distance_band' });
  assert.deepEqual(stopFee({ city: 'Senador Canedo', distanceMeters: Number.NaN }), { cents: 2200, reason: 'fixed_city' });
  assert.deepEqual(stopFee({ city: 'Abadia de Goiás', distanceMeters: -5 }), { cents: 3000, reason: 'fixed_city' });
  assert.deepEqual(stopFee({ city: 'Hidrolândia', distanceMeters: Number.NaN }), { cents: null, reason: 'city_not_in_policy' });
});

const one = (overrides: Partial<WeeklyStopInput>): WeeklyStopInput => ({
  stopKey: 'r1|0', routeId: 'r1', routeCode: 'LNS-1', routeDate: '2026-11-23', sequence: 0, orderNumber: 'P1',
  city: 'Goiânia', neighborhood: null, status: 'completed', failureReason: null, wentToLocation: null,
  cancelled: false, notOrder: false, distanceMeters: 3000, distanceNeedsReview: false, ...overrides,
});
const week = (stops: WeeklyStopInput[], extra: Partial<WeeklyInput> = {}) =>
  computeWeeklyStatement({ weekStart: '2026-11-23', stops, advances: [], paidBefore: [], ...extra });

test('taxa a confirmar deixa o extrato provisório e fica fora do saldo', () => {
  const statement = week([one({}), one({ stopKey: 'r1|1', sequence: 1, orderNumber: 'P2', distanceMeters: null })]);
  assert.equal(statement.provisional, true);
  assert.equal(statement.totals.pendingFees, 1);
  assert.equal(statement.totals.feesCents, 700);
  assert.equal(statement.totals.paid, 2);
  assert.equal(statement.totals.realized, 2);
  assert.equal(statement.days[0].pendingFees, 1);
});

test('cancelada e parada que não é pedido ficam fora da conta e da meta', () => {
  const statement = week([
    one({}),
    one({ stopKey: 'r1|1', sequence: 1, orderNumber: 'P2', status: 'failed', wentToLocation: false, cancelled: true }),
    one({ stopKey: 'r1|2', sequence: 2, orderNumber: null }),
    one({ stopKey: 'r1|3', sequence: 3, orderNumber: 'P3', notOrder: true }),
  ]);
  assert.equal(statement.totals.cancelled, 1);
  assert.equal(statement.totals.notOrder, 2);
  assert.equal(statement.totals.failures, 0);
  assert.equal(statement.totals.realized, 1);
  assert.equal(statement.totals.feesCents, 700);
});

test('falha sem informação de ida ao local conta como falha e deixa o extrato provisório', () => {
  const statement = week([one({}), one({ stopKey: 'r1|1', sequence: 1, orderNumber: 'P2', status: 'failed', wentToLocation: null })]);
  assert.equal(statement.totals.failures, 1);
  assert.equal(statement.totals.unknownVisits, 1);
  assert.equal(statement.provisional, true);
});

test('status desconhecido fica fora da conta, aparece na lista do dia, gera pendência e deixa o extrato provisório', () => {
  const weird = one({ stopKey: 'r1|1', sequence: 1, orderNumber: 'P2', status: 'weird' as unknown as WeeklyStopInput['status'] });
  const statement = week([one({}), weird]);
  const stop = statement.days[0].stops.find(item => item.stopKey === 'r1|1');
  assert.ok(stop);
  assert.equal(stop.classification, 'open');
  assert.equal(stop.payable, false);
  assert.equal(stop.feeCents, 0);
  assert.equal(statement.totals.failures, 0);
  assert.equal(statement.totals.realized, 1);
  assert.equal(statement.totals.open, 1);
  assert.equal(statement.totals.feesCents, 700);
  assert.deepEqual(statement.issues, [{ code: 'unknown_status', stopKey: 'r1|1' }]);
  assert.equal(statement.provisional, true);
  assert.equal(statement.days[0].failures, 0);
  assert.equal(statement.days[0].open, 1);
  const clean = week([one({})]);
  assert.deepEqual(clean.issues, []);
  assert.equal(clean.provisional, false);
});

test('status desconhecido não disputa o pagamento do pedido com a entrega', () => {
  const weird = one({ stopKey: 'r0|0', routeId: 'r0', routeDate: '2026-11-23', status: 'weird' as unknown as WeeklyStopInput['status'] });
  const statement = week([weird, one({ stopKey: 'r1|0', routeDate: '2026-11-24' })]);
  const delivered = statement.days.find(day => day.date === '2026-11-24')?.stops[0];
  assert.ok(delivered);
  assert.equal(delivered.classification, 'delivered');
  assert.equal(delivered.payable, true);
  assert.equal(delivered.feeCents, 700);
  assert.equal(statement.totals.paidElsewhere, 0);
  assert.equal(statement.totals.feesCents, 700);
  assert.deepEqual(statement.issues, [{ code: 'unknown_status', stopKey: 'r0|0' }]);
});

test('pedido entregue duas vezes paga uma vez; pedido pago em semana anterior não paga de novo', () => {
  const twice = week([one({}), one({ stopKey: 'r2|0', routeId: 'r2', routeDate: '2026-11-24' })]);
  assert.equal(twice.totals.feesCents, 700);
  assert.equal(twice.totals.paidElsewhere, 1);
  const before = week([one({})], { paidBefore: ['p1'] });
  assert.equal(before.totals.feesCents, 0);
  assert.equal(before.days[0].stops[0].classification, 'paid_elsewhere');
  assert.equal(before.days[0].stops[0].paidElsewhereOn, null);
  assert.equal(before.totals.allowanceCents, 0);
});

test('meta exata de 95% paga o bônus; dia só com falhas não conta ajuda nem dia trabalhado', () => {
  const stops = Array.from({ length: 20 }, (_, index) => one({
    stopKey: 'r1|' + index, sequence: index, orderNumber: 'P' + index,
    ...(index === 19 ? { status: 'failed' as const, wentToLocation: false } : {}),
  }));
  const statement = week([...stops, one({ stopKey: 'r9|0', routeId: 'r9', routeDate: '2026-11-24', orderNumber: 'P99', status: 'failed', wentToLocation: false })]);
  assert.equal(statement.totals.realized, 19);
  assert.equal(statement.totals.failures, 2);
  assert.equal(statement.totals.targetMet, false);
  const exact = week(stops);
  assert.equal(exact.totals.realizedBasisPoints, 9500);
  assert.equal(exact.totals.targetMet, true);
  assert.equal(exact.totals.daysWorked, 1);
  assert.equal(exact.totals.bonusCents, 3000);
  assert.equal(statement.totals.daysWorked, 1);
});

test('bônus limitado a 5 dias e saldo pode ficar negativo', () => {
  const stops = Array.from({ length: 6 }, (_, index) => one({ stopKey: 'r' + index + '|0', routeId: 'r' + index, routeDate: '2026-11-2' + (3 + index), orderNumber: 'P' + index }));
  const statement = week(stops, { advances: [{ id: 'a', paidOn: '2026-11-23', cents: 100000, note: null }] });
  assert.equal(statement.totals.daysWorked, 6);
  assert.equal(statement.totals.bonusDays, 5);
  assert.equal(statement.totals.bonusCents, 15000);
  assert.equal(statement.totals.balanceCents, 4200 + 18000 + 15000 - 100000);
});

test('semana inválida, parada fora da semana e parada repetida', () => {
  assert.throws(() => computeWeeklyStatement({ weekStart: '2026-11-24', stops: [], advances: [], paidBefore: [] }), /weekly_invalid_week_start/);
  const statement = week([one({}), one({}), one({ stopKey: 'x|0', routeDate: '2026-11-30' })]);
  assert.deepEqual(statement.issues, [{ code: 'duplicate_stop', stopKey: 'r1|0' }, { code: 'stop_outside_week', stopKey: 'x|0' }]);
  assert.equal(statement.totals.realized, 1);
});

test('adiantamento inválido (centavos ou data fora da semana) é recusado; primeiro e último dia e zero centavos valem', () => {
  const advance = (overrides: Partial<WeeklyAdvance>): WeeklyAdvance => ({ id: 'a1', paidOn: '2026-11-25', cents: 1000, note: null, ...overrides });
  for (const cents of [-1, 10.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => week([], { advances: [advance({ cents })] }), /weekly_invalid_advance/);
  }
  for (const paidOn of ['2026-11-22', '2026-11-30', '27/11/2026', '2026-02-31', '']) {
    assert.throws(() => week([], { advances: [advance({ paidOn })] }), /weekly_invalid_advance/);
  }
  assert.throws(() => week([], { advances: [advance({}), advance({ id: 'a2', cents: -5 })] }), /weekly_invalid_advance/);
  const accepted = week([], { advances: [advance({ id: 'a1', paidOn: '2026-11-23' }), advance({ id: 'a2', paidOn: '2026-11-29', cents: 250 }), advance({ id: 'a3', cents: 0 })] });
  assert.equal(accepted.totals.advancesCents, 1250);
  assert.equal(accepted.totals.balanceCents, -1250);
});

test('extrato devolve cópia dos adiantamentos: mudar a entrada depois não altera o extrato', () => {
  const input: WeeklyAdvance[] = [{ id: 'a1', paidOn: '2026-11-25', cents: 1000, note: 'vale' }];
  const statement = week([], { advances: input });
  assert.deepEqual(statement.advances, input);
  assert.notEqual(statement.advances, input);
  assert.notEqual(statement.advances[0], input[0]);
  input[0].cents = 99999;
  input.push({ id: 'a2', paidOn: '2026-11-26', cents: 1, note: null });
  assert.equal(statement.advances.length, 1);
  assert.equal(statement.advances[0].cents, 1000);
});

test('datas: segunda da semana, dia da rota em São Paulo e chave de endereço', () => {
  assert.equal(mondayOf('2026-11-29'), '2026-11-23');
  assert.equal(mondayOf('2026-11-23'), '2026-11-23');
  assert.equal(mondayOf('2026-11-27'), '2026-11-23');
  assert.equal(routeDayFromInstant('2026-11-24T02:30:00.000Z'), '2026-11-23');
  assert.equal(routeDayFromInstant('2026-11-24T03:00:00.000Z'), '2026-11-24');
  assert.equal(addressKey('Rua T-30, Nº 12', '74.823-020'), 'rua t-30 nº 12|74823020');
  assert.equal(addressKey('Av. Circular', '74823020'), 'av circular|74823020');
  assert.equal(addressKey('Rua A', '7482'), null);
  assert.equal(addressKey(null, '74823020'), null);
});

// ---- Taxa manual por parada ----
test('taxa manual: Goiânia sem distância e cidade fora da tabela deixam de ficar a confirmar', () => {
  const goiania = week([one({ distanceMeters: null, manualFeeCents: 1700 })]);
  const stop = goiania.days[0].stops[0];
  assert.equal(stop.payable, true);
  assert.equal(stop.feeCents, 1700);
  assert.equal(stop.feeReason, 'manual');
  assert.equal(goiania.provisional, false);
  assert.equal(goiania.totals.pendingFees, 0);
  assert.equal(goiania.totals.feesCents, 1700);
  assert.equal(goiania.days[0].feesCents, 1700);
  assert.equal(goiania.totals.grossCents, 1700 + 3000 + 3000);
  const hidro = week([one({ city: 'Hidrolândia', distanceMeters: null, manualFeeCents: 2500 })]);
  assert.equal(hidro.days[0].stops[0].classification, 'delivered');
  assert.equal(hidro.days[0].stops[0].feeCents, 2500);
  assert.equal(hidro.days[0].stops[0].feeReason, 'manual');
  assert.equal(hidro.provisional, false);
  assert.equal(hidro.totals.feesCents, 2500);
  assert.equal(hidro.totals.realized, 1);
});

test('taxa manual vence a faixa de distância e a cidade de taxa fixa', () => {
  const banded = week([one({ distanceMeters: 3000, manualFeeCents: 900 })]);
  assert.equal(banded.days[0].stops[0].feeCents, 900);
  assert.equal(banded.days[0].stops[0].feeReason, 'manual');
  const fixed = week([one({ city: 'Trindade', distanceMeters: null, manualFeeCents: 1000 })]);
  assert.equal(fixed.days[0].stops[0].feeCents, 1000);
  assert.equal(fixed.days[0].stops[0].feeReason, 'manual');
  assert.equal(fixed.totals.feesCents, 1000);
});

test('taxa manual zero vale: a parada continua paga, com taxa 0, e o dia conta para ajuda e bônus', () => {
  const statement = week([one({ distanceMeters: null, manualFeeCents: 0 })]);
  const stop = statement.days[0].stops[0];
  assert.equal(stop.payable, true);
  assert.equal(stop.feeCents, 0);
  assert.equal(stop.feeReason, 'manual');
  assert.equal(statement.provisional, false);
  assert.equal(statement.totals.pendingFees, 0);
  assert.equal(statement.totals.feesCents, 0);
  assert.equal(statement.totals.realized, 1);
  assert.equal(statement.totals.daysWorked, 1);
  assert.equal(statement.totals.allowanceCents, 3000);
  assert.equal(statement.days[0].allowanceCents, 3000);
  assert.equal(statement.totals.bonusDays, 1);
  assert.equal(statement.totals.bonusCents, 3000);
});

test('taxa manual em parada que não é paga não tem efeito algum', () => {
  const stopsWith = (manualFeeCents: number | undefined) => [
    one({}),
    one({ stopKey: 'r1|1', sequence: 1, orderNumber: 'P2', status: 'failed', wentToLocation: false, manualFeeCents }),
    one({ stopKey: 'r1|2', sequence: 2, orderNumber: 'P3', status: 'failed', wentToLocation: false, cancelled: true, manualFeeCents }),
    one({ stopKey: 'r1|3', sequence: 3, orderNumber: 'P4', notOrder: true, manualFeeCents }),
    one({ stopKey: 'r1|4', sequence: 4, orderNumber: 'P5', status: 'open', manualFeeCents }),
    one({ stopKey: 'r1|5', sequence: 5, orderNumber: 'P6', cancelled: true, manualFeeCents }),
  ];
  const statement = week(stopsWith(5000));
  const without = week(stopsWith(undefined));
  assert.deepEqual(statement.days[0].stops.map(stop => stop.classification),
    ['delivered', 'failure', 'cancelled', 'not_order', 'open', 'cancelled']);
  for (const stop of statement.days[0].stops.filter(item => item.stopKey !== 'r1|0')) {
    assert.equal(stop.payable, false, stop.stopKey);
    assert.equal(stop.feeCents, 0, stop.stopKey);
    assert.equal(stop.feeReason, null, stop.stopKey);
  }
  assert.deepEqual(statement.totals, without.totals);
  assert.equal(statement.provisional, without.provisional);
  assert.equal(statement.totals.feesCents, 700);
  assert.equal(statement.totals.realized, 1);
  assert.equal(statement.totals.failures, 1);
  assert.equal(statement.totals.pendingFees, 0);
  // pedido pago em outra parada também ignora a taxa manual
  const twice = week([one({}), one({ stopKey: 'r2|0', routeId: 'r2', routeDate: '2026-11-24', manualFeeCents: 4000 })]);
  assert.equal(twice.days[1].stops[0].classification, 'paid_elsewhere');
  assert.equal(twice.days[1].stops[0].feeCents, 0);
  assert.equal(twice.totals.feesCents, 700);
});

// P5271: o cliente recusou e o entregador respondeu no app que não foi até o local.
const missedStop = (extra: Partial<WeeklyStopInput> = {}) => one({
  stopKey: 'r1|1', sequence: 1, orderNumber: 'P5271', status: 'failed', failureReason: 'recusou', wentToLocation: false, ...extra,
});

test('falha sem ida ao local aceita frete avulso sem mudar a visita, a diária nem a meta', () => {
  const before = week([one({}), missedStop()]);
  assert.equal(before.days[0].stops[1].feeCents, 0);
  assert.equal(weeklyFeeMode(before.days[0].stops[1]), 'no_visit');
  const after = week([one({}), missedStop({ manualCreditCents: 1200 })]);
  const stop = after.days[0].stops[1];
  assert.equal(stop.classification, 'manual_failure');
  assert.equal(stop.feeCents, 1200);
  assert.equal(stop.feeReason, 'manual');
  assert.equal(stop.wentToLocation, false);
  assert.equal(weeklyFeeMode(stop), 'no_visit');
  assert.deepEqual(after.totals, {
    ...before.totals, paid: 2, feesCents: before.totals.feesCents + 1200,
    grossCents: before.totals.grossCents + 1200, balanceCents: before.totals.balanceCents + 1200,
  });
  // Sozinho no dia, o frete avulso não cria diária nem toma o pedido de uma entrega futura.
  const alone = week([missedStop({ manualCreditCents: 1200 })]);
  assert.equal(alone.totals.allowanceCents, 0);
  assert.equal(alone.totals.balanceCents, 1200);
  assert.deepEqual(alone.paidOrders, []);
});

test('frete avulso da falha soma com o frete da entrega feita depois', () => {
  const statement = week([
    missedStop({ manualCreditCents: 500 }),
    one({ stopKey: 'r2|0', routeId: 'r2', routeDate: '2026-11-24', orderNumber: 'P5271' }),
  ]);
  assert.equal(statement.days[0].stops[0].feeCents, 500);
  assert.equal(statement.days[1].stops[0].classification, 'delivered');
  assert.equal(statement.days[1].stops[0].feeCents, 700);
  assert.deepEqual(statement.paidOrders, ['P5271']);
});

test('falha sem resposta sobre a ida ao local: o frete definido pelo financeiro resolve a pendência', () => {
  const unknown = week([one({}), missedStop({ wentToLocation: null })]);
  assert.equal(unknown.provisional, true);
  assert.equal(weeklyFeeMode(unknown.days[0].stops[1]), 'no_visit');
  const paid = week([one({}), missedStop({ wentToLocation: null, manualCreditCents: 900 })]);
  assert.equal(paid.totals.unknownVisits, 0);
  assert.equal(paid.provisional, false);
  assert.equal(paid.totals.failures, 1);
});

test('parada sem número de pedido aceita frete avulso e continua fora da meta e da diária', () => {
  for (const extra of [{}, { status: 'failed' as const, wentToLocation: false }, { notOrder: true }]) {
    const loose = (manualCreditCents?: number) => one({ stopKey: 'r1|1', sequence: 1, orderNumber: null, city: null, ...extra, manualCreditCents });
    const before = week([one({}), loose()]);
    assert.equal(before.days[0].stops[1].feeCents, 0);
    assert.equal(weeklyFeeMode(before.days[0].stops[1]), 'no_order');
    const after = week([one({}), loose(1500)]);
    const stop = after.days[0].stops[1];
    assert.equal(stop.classification, 'manual_service');
    assert.equal(stop.feeCents, 1500);
    assert.equal(weeklyFeeMode(stop), 'no_order');
    assert.equal(after.totals.feesCents, before.totals.feesCents + 1500);
    for (const key of ['realized', 'failures', 'open', 'cancelled', 'allowanceCents', 'bonusCents', 'realizedBasisPoints'] as const) {
      assert.equal(after.totals[key], before.totals[key], key);
    }
    assert.deepEqual(after.paidOrders, before.paidOrders);
    assert.deepEqual(weeklyOutcomeCounts(after.days[0].stops), weeklyOutcomeCounts(before.days[0].stops));
    assert.equal(week([loose(1500)]).totals.allowanceCents, 0);
  }
});

test('parada cancelada, e pedido com número marcado como não é pedido, seguem sem frete avulso', () => {
  for (const stop of [
    missedStop({ cancelled: true, manualCreditCents: 1200 }),
    one({ orderNumber: null, cancelled: true, manualCreditCents: 1200 }),
    one({ notOrder: true, manualCreditCents: 1200 }),
  ]) {
    const [result] = week([stop]).days[0].stops;
    assert.equal(result.payable, false);
    assert.equal(result.feeCents, 0);
    assert.equal(weeklyFeeMode(result), null);
  }
});

test('a linha sem frete diz o motivo do zero; os textos do frete avulso não falam em ida ao local', () => {
  const [missed, unknown, loose, marked, cancelled, delivered, paidMiss, paidLoose] = week([
    missedStop({ stopKey: 'a', sequence: 0 }),
    missedStop({ stopKey: 'b', sequence: 1, orderNumber: 'P2', wentToLocation: null }),
    one({ stopKey: 'c', sequence: 2, orderNumber: null }),
    one({ stopKey: 'd', sequence: 3, orderNumber: 'P3', notOrder: true }),
    missedStop({ stopKey: 'e', sequence: 4, orderNumber: 'P4', cancelled: true }),
    one({ stopKey: 'f', sequence: 5, orderNumber: 'P5' }),
    missedStop({ stopKey: 'g', sequence: 6, orderNumber: 'P6', manualCreditCents: 800 }),
    one({ stopKey: 'h', sequence: 7, orderNumber: null, manualCreditCents: 800 }),
  ]).days[0].stops;
  assert.equal(unpaidReason(missed), 'Não foi ao local');
  assert.equal(unpaidReason(loose), 'Sem número de pedido');
  assert.equal(unpaidReason(marked), 'Não é pedido');
  // Estes já têm aviso próprio na coluna Situação, ou têm frete.
  for (const stop of [unknown, cancelled, delivered, paidMiss, paidLoose]) assert.equal(unpaidReason(stop), null);
  assert.equal(weeklyStopSituation(paidMiss).detail, 'Frete avulso, sem ida ao local');
  assert.equal(weeklyStopSituation(paidLoose).detail, 'Frete avulso, parada sem pedido');
  assert.deepEqual(weeklyStopFacts(paidMiss, null), {
    visit: { answer: 'Não', source: 'Informado pelo entregador no app' }, fee: { cents: 800, note: 'taxa manual' }, goal: 'Conta como falha',
  });
  assert.equal(weeklyStopFacts(paidLoose, null).goal, 'Não conta');
});

test('taxa manual inválida (negativa, quebrada, acima de R$ 1.000,00 ou NaN) é recusada; limites 0 e 100000 valem', () => {
  for (const manualFeeCents of [-1, 1.5, 100001, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => week([one({ manualFeeCents })]), /weekly_invalid_manual_fee/, String(manualFeeCents));
  }
  // vale também em parada que não seria paga e em parada repetida: a entrada inteira é validada de antemão
  assert.throws(() => week([one({}), one({ stopKey: 'r1|1', status: 'open', manualFeeCents: -1 })]), /weekly_invalid_manual_fee/);
  assert.throws(() => week([one({ stopKey: 'x|0', routeDate: '2026-11-30', manualFeeCents: 1.5 })]), /weekly_invalid_manual_fee/);
  assert.equal(week([one({ manualFeeCents: 100000 })]).totals.feesCents, 100000);
  assert.equal(week([one({ manualFeeCents: null })]).totals.feesCents, 700);
  assert.equal(week([one({ manualFeeCents: undefined })]).totals.feesCents, 700);
});

test('situação mostra que a entrega falhou mesmo quando a taxa é paga por ida ao local', () => {
  const statement = week([
    one({}),
    one({ stopKey: 'r1|1', sequence: 1, orderNumber: 'P5025', status: 'failed', failureReason: 'ausente', wentToLocation: true }),
    one({ stopKey: 'r1|2', sequence: 2, orderNumber: 'P3', status: 'failed', failureReason: 'endereco_incorreto', wentToLocation: false }),
    one({ stopKey: 'r1|3', sequence: 3, orderNumber: 'P4', status: 'failed', failureReason: 'Portão fechado', wentToLocation: null }),
    one({ stopKey: 'r1|4', sequence: 4, orderNumber: 'P5', status: 'failed', failureReason: 'recusou', wentToLocation: false, cancelled: true }),
  ]);
  const [delivered, visited, missed, unknown, cancelled] = statement.days[0].stops;
  assert.deepEqual(weeklyStopSituation(delivered), { outcome: 'delivered', label: 'Entregue', reason: null, detail: null, warn: false });
  assert.equal(visited.payable, true);
  assert.deepEqual(weeklyStopSituation(visited), { outcome: 'failed', label: 'Falhou', reason: 'Cliente ausente', detail: 'Foi ao local, taxa paga', warn: false });
  assert.deepEqual(weeklyStopSituation(missed), { outcome: 'failed', label: 'Falhou', reason: 'Endereço incorreto', detail: 'Não foi ao local, sem taxa', warn: false });
  assert.deepEqual(weeklyStopSituation(unknown), { outcome: 'failed', label: 'Falhou', reason: 'Portão fechado', detail: 'Ida ao local a confirmar', warn: true });
  assert.deepEqual(weeklyStopSituation(cancelled), { outcome: 'failed', label: 'Falhou', reason: 'Cliente recusou', detail: 'Cancelada, fora da conta', warn: false });
  // A meta conta toda falha como falha, inclusive a com ida ao local; a cancelada fica fora. A taxa é paga por 2 paradas.
  assert.equal(statement.days[0].paid, 2);
  assert.equal(statement.days[0].realized, 1);
  assert.equal(statement.days[0].failures, 3);
  assert.deepEqual(weeklyOutcomeCounts(statement.days[0].stops), { delivered: 1, failed: 3, visited: 1, open: 0, cancelled: 1 });
});

test('situação do pedido indica em que dia o frete entrou', () => {
  const statement = week([
    one({}),
    one({ stopKey: 'r2|0', routeId: 'r2', routeDate: '2026-11-24', status: 'failed', failureReason: 'ausente', wentToLocation: true }),
  ]);
  const later = statement.days[1].stops[0];
  assert.equal(later.classification, 'paid_elsewhere');
  assert.deepEqual(weeklyStopSituation(later), { outcome: 'failed', label: 'Falhou', reason: 'Cliente ausente', detail: 'Frete em 23/11', warn: false });
});

test('caixa de detalhes: ida ao local com a origem, taxa e meta do bônus de cada caso', () => {
  const statement = week([
    one({}),
    one({ stopKey: 'r1|1', sequence: 1, orderNumber: 'P5025', status: 'failed', failureReason: 'ausente', wentToLocation: true }),
    one({ stopKey: 'r1|2', sequence: 2, orderNumber: 'P3', status: 'failed', failureReason: 'recusou', wentToLocation: false }),
    one({ stopKey: 'r1|3', sequence: 3, orderNumber: 'P4', status: 'failed', failureReason: 'ausente', wentToLocation: null }),
    one({ stopKey: 'r1|4', sequence: 4, orderNumber: 'P5', city: 'Hidrolândia' }),
    one({ stopKey: 'r1|5', sequence: 5, orderNumber: 'P6', manualFeeCents: 1500 }),
  ]);
  const [delivered, visited, missed, unknown, pending, manual] = statement.days[0].stops;
  assert.deepEqual(weeklyStopFacts(delivered, null), { visit: null, fee: { cents: 700, note: 'pela distância' }, goal: 'Conta como realizada' });
  assert.deepEqual(weeklyStopFacts(visited, null), {
    visit: { answer: 'Sim', source: 'Informado pelo entregador no app' }, fee: { cents: 700, note: 'pela distância' }, goal: 'Conta como falha (a taxa é paga pela ida ao local)',
  });
  // Ajuste do financeiro: a resposta vem da marca, e a origem diz isso.
  assert.deepEqual(weeklyStopFacts(missed, { wentToLocation: false }), {
    visit: { answer: 'Não', source: 'Ajustado pelo financeiro' }, fee: { cents: null, note: 'Sem taxa: o entregador não foi até o local' }, goal: 'Conta como falha',
  });
  assert.deepEqual(weeklyStopFacts(unknown, null), {
    visit: { answer: 'Não informado', source: 'O entregador não informou no app' },
    fee: { cents: null, note: 'Sem taxa até confirmar a ida ao local' }, goal: 'Conta como falha',
  });
  assert.deepEqual(weeklyStopFacts(pending, null).fee, { cents: null, note: 'A confirmar: cidade fora da tabela' });
  assert.deepEqual(weeklyStopFacts(manual, null).fee, { cents: 1500, note: 'taxa manual' });
});

test('caixa de detalhes: pedido pago em outra parada: a falha conta, a entrega repetida não', () => {
  const statement = week([
    one({}),
    one({ stopKey: 'r2|0', routeId: 'r2', routeDate: '2026-11-24', status: 'failed', failureReason: 'ausente', wentToLocation: true }),
  ]);
  assert.deepEqual(weeklyStopFacts(statement.days[1].stops[0], null), {
    visit: { answer: 'Sim', source: 'Informado pelo entregador no app' },
    fee: { cents: null, note: 'Frete na outra parada do mesmo pedido em 23/11' }, goal: 'Conta como falha',
  });
  const twice = week([one({}), one({ stopKey: 'r2|0', routeId: 'r2', routeDate: '2026-11-24' })]);
  assert.equal(weeklyStopFacts(twice.days[1].stops[0], null).goal, 'Não conta: o pedido já conta na outra parada');
  assert.equal(weeklyStopFacts(twice.days[1].stops[0], null).visit, null);
});

const visitedFail = (index: number, overrides: Partial<WeeklyStopInput> = {}) => one({
  stopKey: 'r1|' + index, sequence: index, orderNumber: 'P' + index, status: 'failed', failureReason: 'ausente', wentToLocation: true, ...overrides,
});
const delivered = (index: number) => one({ stopKey: 'r1|' + index, sequence: index, orderNumber: 'P' + index });

test('meta: falha com ida ao local paga a taxa, mas conta como falha', () => {
  const stops = [...Array.from({ length: 19 }, (_, index) => delivered(index)), visitedFail(19)];
  const statement = week(stops);
  assert.equal(statement.totals.realized, 19);
  assert.equal(statement.totals.failures, 1);
  assert.equal(statement.totals.paid, 20);
  assert.equal(statement.totals.feesCents, 20 * 700);
  assert.equal(statement.totals.realizedBasisPoints, 9500);
  assert.equal(statement.totals.targetMet, true);
  const two = week([...Array.from({ length: 18 }, (_, index) => delivered(index)), visitedFail(18), visitedFail(19, { failureReason: 'recusou' })]);
  assert.equal(two.totals.realized, 18);
  assert.equal(two.totals.failures, 2);
  assert.equal(two.totals.paid, 20);
  assert.equal(two.totals.realizedBasisPoints, 9000);
  assert.equal(two.totals.targetMet, false);
  assert.equal(two.totals.bonusCents, 0);
});

test('meta: cancelada pelo financeiro fica fora da conta', () => {
  const statement = week([delivered(0), visitedFail(1, { cancelled: true }), one({ stopKey: 'r1|2', sequence: 2, orderNumber: 'P2', status: 'failed', wentToLocation: false, cancelled: true })]);
  assert.equal(statement.totals.cancelled, 2);
  assert.equal(statement.totals.realized, 1);
  assert.equal(statement.totals.failures, 0);
  assert.equal(statement.days[0].failures, 0);
  assert.equal(statement.totals.realizedBasisPoints, 10000);
});

test('meta: tentativa que falhou e depois foi entregue conta a falha e a entrega', () => {
  const statement = week([
    visitedFail(0, { orderNumber: 'P7' }),
    one({ stopKey: 'r2|0', routeId: 'r2', routeDate: '2026-11-24', orderNumber: 'P7' }),
  ]);
  assert.equal(statement.days[0].stops[0].classification, 'paid_elsewhere');
  assert.equal(statement.totals.failures, 1);
  assert.equal(statement.totals.realized, 1);
  assert.equal(statement.totals.paid, 1);
  assert.equal(statement.totals.realizedBasisPoints, 5000);
  // A entrega repetida do mesmo pedido continua fora da conta.
  const twice = week([delivered(0), one({ stopKey: 'r2|0', routeId: 'r2', routeDate: '2026-11-24', orderNumber: 'P0' })]);
  assert.equal(twice.totals.realized, 1);
  assert.equal(twice.totals.failures, 0);
});

test('meta: falha com ida a confirmar conta como falha', () => {
  const statement = week([delivered(0), one({ stopKey: 'r1|1', sequence: 1, orderNumber: 'P1', status: 'failed', wentToLocation: null })]);
  assert.equal(statement.totals.unknownVisits, 1);
  assert.equal(statement.totals.failures, 1);
  assert.equal(statement.totals.realized, 1);
  assert.equal(statement.totals.paid, 1);
});

test('dia: paid conta as paradas com taxa; realized e failures seguem a meta', () => {
  const statement = week([
    delivered(0), delivered(1), visitedFail(2),
    one({ stopKey: 'r1|3', sequence: 3, orderNumber: 'P3', status: 'failed', wentToLocation: false }),
    one({ stopKey: 'r1|4', sequence: 4, orderNumber: 'P4', status: 'open' }),
  ]);
  const day = statement.days[0];
  assert.equal(day.paid, 3);
  assert.equal(day.realized, 2);
  assert.equal(day.failures, 2);
  assert.equal(day.open, 1);
  assert.equal(statement.totals.paid, 3);
});
