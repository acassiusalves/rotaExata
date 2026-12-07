import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseReaisToCents } from '../src/lib/earnings/weekly-money.ts';

test('reais no formato brasileiro viram centavos inteiros', () => {
  const accepted: [string, number][] = [
    ['17', 1700], ['17,5', 1750], ['17,50', 1750], ['1.250,00', 125000], ['1.250,5', 125050], ['1000', 100000],
    ['0', 0], ['0,00', 0], ['0,5', 50], ['0,05', 5], ['10.000,99', 1000099],
    ['R$ 17,50', 1750], ['R$17,50', 1750], ['r$ 17', 1700], ['  R$  1.250,00  ', 125000], ['  17,50  ', 1750], ['007', 700],
  ];
  for (const [text, cents] of accepted) assert.equal(parseReaisToCents(text), cents, JSON.stringify(text));
});

test('vazio, negativo, mais de duas casas, não numérico e ponto ambíguo dão null', () => {
  const rejected = [
    '', '   ', 'R$', 'R$ ', '-17', '-0', '- 17', 'R$ -17', '17,555', '17,500', '0,001',
    'abc', '17abc', '1,2,3', '17,', ',50', 'R$ R$ 17', '17 R$', '1 250,00', '1e3', '0x10', '--', '+17', '17,5 reais',
    // ponto sozinho é ambíguo (milhar brasileiro ou decimal americano): só vale com a vírgula decimal
    '17.5', '17.50', '1.250', '1.000', '12.5,00', '1.25.0,00', '1.2500,00', '.250,00',
    // grande demais para ser inteiro seguro
    '1234567890123', '9'.repeat(30),
  ];
  for (const text of rejected) assert.equal(parseReaisToCents(text), null, JSON.stringify(text));
});
