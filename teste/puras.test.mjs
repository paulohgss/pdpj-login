/**
 * teste/puras.test.mjs — funções puras contra teste/vetores.json (os mesmos casos do lado Python) e o índice de
 * referência de cada fixture (teste/referencia/*.json, também conferido pelo Python).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  respostaMascarada, htmlParaTexto, pareceHtml, prepararTexto, extrairNumeros, uuidDe, dataDistribuicao, extensaoDe,
  lerFormularioKc, limparDadosPessoais, marcarPericiais,
} from '../src/index.mjs';
import { indiceDeReferencia, FIXTURES } from './referencia.mjs';

const V = JSON.parse(readFileSync(new URL('./vetores.json', import.meta.url), 'utf8'));
const deB64 = s => new Uint8Array(Buffer.from(s, 'base64'));

for (const [nome, fn] of Object.entries({
  respostaMascarada, htmlParaTexto, pareceHtml, prepararTexto, extrairNumeros, uuidDe, dataDistribuicao, lerFormularioKc, limparDadosPessoais,
})) {
  test(`vetores: ${nome}`, () => {
    for (const [entrada, esperado] of V[nome]) assert.deepEqual(fn(entrada), esperado, `${nome}(${JSON.stringify(entrada).slice(0, 80)})`);
  });
}

test('vetores: extensaoDe', () => {
  for (const [tipo, b64, esperado] of V.extensaoDe) assert.equal(extensaoDe(tipo, deB64(b64)), esperado, `${tipo} ${b64}`);
});

test('índice de referência de cada fixture (o Python confere o mesmo arquivo)', () => {
  for (const nome of FIXTURES) {
    const esperado = JSON.parse(readFileSync(new URL(`./referencia/${nome}-indice.json`, import.meta.url), 'utf8'));
    assert.deepEqual(indiceDeReferencia(nome), esperado, `${nome}: rode "npm run referencia" se a mudança for intencional`);
  }
});

test('regra do perito: só conta como perícia o que o perito juntou', () => {
  const casos = marcarPericiais([
    { tipo: 'Laudo Pericial', nome: 'Laudo Pericial.html', juntado_por: 'PERITO X', origem_juntada: 'movimento', movimento: 'Juntada de Petição de laudo pericial' },
    { tipo: 'Memoriais', nome: 'PEDE ESCLARECIMENTOS AO PERITO.html', juntado_por: 'ADVOGADO Y', origem_juntada: 'movimento', movimento: 'Juntada de Petição de memoriais' },
    { tipo: 'Certidão', nome: 'Certidão - Intimação do perito.html', juntado_por: 'SERVIDOR Z', origem_juntada: 'movimento', movimento: 'Juntada de Certidão' },
    { tipo: 'Documento de Comprovação', nome: 'Esclarecimentos', juntado_por: 'PERITO X', origem_juntada: 'movimento', movimento: 'Juntada de esclarecimentos do perito' },
  ]);
  assert.deepEqual(casos.map(x => x.pericial), [true, false, false, true]);
});
