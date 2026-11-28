/**
 * teste/referencia.mjs — índice de referência (sem rede) de cada fixture: listarDocumentos + montarIndice.
 * `node teste/referencia.mjs` regrava teste/referencia/*.json (faça isso só quando a mudança de regra for
 * intencional, e confira o diff). O teste Python compara a sua saída com estes mesmos arquivos.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { listarDocumentos, montarIndice, nomeBase, dataDistribuicao } from '../src/index.mjs';

export const FIXTURES = ['tjce', 'trf5', 'jef'];
const ler = f => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'));

export function indiceDeReferencia(nome) {
  const path = ler(`${nome}-path.json`), query = ler(`${nome}-query.json`);
  const docs = listarDocumentos(path);
  const itens = montarIndice(docs, query);
  return {
    dataDistribuicao: dataDistribuicao(path),
    itens: itens.map((x, i) => ({ ...x, prefixo: nomeBase(docs[i], i + 1).prefixo })),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  mkdirSync(new URL('./referencia/', import.meta.url), { recursive: true });
  for (const nome of FIXTURES) {
    writeFileSync(new URL(`./referencia/${nome}-indice.json`, import.meta.url), JSON.stringify(indiceDeReferencia(nome), null, 1) + '\n');
    console.log(`teste/referencia/${nome}-indice.json`);
  }
}
