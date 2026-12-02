import assert from 'node:assert/strict';
import test from 'node:test';
import { staffBoardQuery } from '../src/lib/staff/route-contract.ts';

test('aceita atualização conjunta da primeira página padrão de Rotas',()=>{
  assert.deepEqual(staffBoardQuery.parse({view:'board',part:'refresh'}),{
    view:'board',part:'refresh',page:1,pageSize:10,q:'',
  });
});

test('busca, paginação e outros tamanhos preservam as consultas separadas',()=>{
  for (const selection of [{q:'cliente'},{page:2},{pageSize:20}]) {
    assert.equal(staffBoardQuery.safeParse({view:'board',part:'refresh',...selection}).success,false);
    assert.equal(staffBoardQuery.safeParse({view:'board',part:'services',...selection}).success,true);
  }
});
