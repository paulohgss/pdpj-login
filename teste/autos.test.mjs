/**
 * teste/autos.test.mjs — download dos autos para o disco (src/node/autos.mjs) contra o simulador.
 * Origem: teste/teste-download.mjs do tipagem-medica, com os casos novos (texto limpo, fallback do texto quando o
 * binário não existe, gravação atômica, Referer com dataDistribuicao).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { criarClientePdpj, listarDocumentos } from '../src/index.mjs';
import { baixarAutos, clienteOffline, reindexar } from '../src/node/index.mjs';
import { iniciarSimulador, CREDENCIAIS, PROCESSO, SIGILOSO, PROCESSO_JEF } from './simulador-pdpj.mjs';

const silencio = () => {};
const pastaTemp = () => mkdtempSync(path.join(tmpdir(), 'pdpj-autos-'));
async function preparar(opcoes = {}) {
  const sim = await iniciarSimulador(opcoes);
  const cliente = criarClientePdpj({ sso: sim.sso, api: sim.api, portal: sim.portal, esperas: [0, 0], esperasMascarado: [0, 0],
    tribunais: [{ id: 'trf5-1g', nome: 'TRF5 – 1º grau', login: sim.pjeLogin }] });
  await cliente.entrar(CREDENCIAIS);
  const destino = pastaTemp();
  return { sim, cliente, destino, fim: async () => { await sim.fechar(); rmSync(destino, { recursive: true, force: true }); } };
}

test('TJCE: baixa tudo (com o Codex exigindo dataDistribuicao), texto limpo, retomada, filtro, sigilo e LGPD', async () => {
  const { sim, cliente, destino, fim } = await preparar({ mascararBinario: true, exigirDataDistribuicao: true });
  try {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/tjce-path.json', import.meta.url)));
    const esperados = listarDocumentos(fixture).length;
    assert.ok(esperados > 0);

    const r1 = await baixarAutos(cliente, PROCESSO, { destino, comTexto: true, log: silencio });
    assert.equal(r1.total, esperados);
    assert.equal(r1.resumo.baixado, esperados, JSON.stringify(r1.resumo));
    const pasta = path.join(r1.pasta, 'autos');
    const arquivos = readdirSync(pasta);
    const pdfs = arquivos.filter(f => f.endsWith('.pdf'));
    assert.equal(pdfs.length, esperados);
    assert.ok(readFileSync(path.join(pasta, pdfs[0]), 'latin1').startsWith('%PDF'));
    assert.ok(!arquivos.some(f => f.endsWith('.part')), 'nenhum .part sobra');
    const txt = arquivos.find(f => f.endsWith('.pdpj.txt'));
    assert.match(readFileSync(path.join(pasta, txt), 'utf8'), /^Texto do documento .*: concessão do benefício\nSegunda linha$/, 'texto sem HTML e com acentos');
    assert.ok(sim.reg.cabecalhos.filter(h => /\/(binario|texto)$/.test(h.url)).every(h => /dataDistribuicao=20250210091244/.test(h.referer)));

    const indice = JSON.parse(readFileSync(path.join(r1.pasta, 'indice.json'), 'utf8'));
    assert.equal(indice.length, esperados);
    assert.ok(readFileSync(path.join(r1.pasta, 'indice.csv'), 'utf8').startsWith('﻿ordem;data_juntada;'));
    const proc = readFileSync(path.join(r1.pasta, 'processo.json'), 'utf8');
    for (const proibido of ['cadastroReceitaFederal', 'documentosPrincipais', '"oab"', '"login"']) assert.ok(!proc.includes(proibido), `dado pessoal no processo.json: ${proibido}`);

    const antes = sim.reg.downloads;
    const r2 = await baixarAutos(cliente, PROCESSO, { destino, comTexto: true, log: silencio });
    assert.equal(r2.resumo.ja_baixado, esperados, 'retomada deveria pular tudo');
    assert.equal(sim.reg.downloads, antes, 'nada baixado de novo');

    const r3 = await baixarAutos(cliente, PROCESSO, { destino: path.join(destino, 'filtro'), filtro: /^$/, log: silencio });
    assert.equal(r3.resumo.filtrado, esperados);

    await assert.rejects(baixarAutos(cliente, SIGILOSO, { destino, log: silencio }), e => e.codigo === 'sem_acesso');
  } finally { await fim(); }
});

test('binário ausente no PDPJ: a peça é salva a partir do texto (baixado_texto)', async () => {
  const ausente = 'b0000000-0000-4000-8000-000000000001';   // a petição inicial: a única peça da fixture com hrefTexto
  const { cliente, destino, fim } = await preparar({ binarioAusente: [ausente] });
  try {
    const r = await baixarAutos(cliente, PROCESSO, { destino, log: silencio });
    assert.equal(r.resumo.baixado_texto, 1, JSON.stringify(r.resumo));
    const item = r.indice.find(x => x.status === 'baixado_texto');
    assert.ok(item.arquivo.endsWith('.html'));
    assert.match(readFileSync(path.join(r.pasta, 'autos', item.arquivo), 'utf8'), /concess&atilde;o/);
    const sem = await baixarAutos(cliente, PROCESSO, { destino: path.join(destino, 'sem'), textoSeSemBinario: false, log: silencio });
    assert.equal(sem.resumo.vazio, 1);
  } finally { await fim(); }
});

test('download interrompido (.part) não conta como já baixado e é substituído pelo download novo', async () => {
  const { cliente, destino, fim } = await preparar();
  try {
    const r = await baixarAutos(cliente, PROCESSO, { destino, log: silencio });
    const pasta = path.join(r.pasta, 'autos');
    const primeiro = readdirSync(pasta).find(f => f.startsWith('001_'));
    renameSync(path.join(pasta, primeiro), path.join(pasta, `${primeiro}.part`));
    writeFileSync(path.join(pasta, `${primeiro}.part`), '%PDF-1.4 pela met');
    const r2 = await baixarAutos(cliente, PROCESSO, { destino, log: silencio });
    assert.equal(r2.resumo.baixado, 1);
    const agora = readdirSync(pasta);
    assert.ok(agora.includes(primeiro) && !agora.some(f => f.endsWith('.part')));
    assert.match(readFileSync(path.join(pasta, primeiro), 'latin1'), /%%EOF/, 'arquivo completo');
  } finally { await fim(); }
});

test('JEF: juntado por, perícia, duplicatas entre instâncias e reindexação sem rede', async () => {
  const { cliente, destino, fim } = await preparar({ processo: PROCESSO_JEF });
  try {
    const r = await baixarAutos(cliente, PROCESSO_JEF, { destino, log: silencio });
    assert.equal(r.perito, 'DR. PERITO FICTÍCIO');
    const indice = JSON.parse(readFileSync(path.join(r.pasta, 'indice.json'), 'utf8'));
    const porNome = Object.fromEntries(indice.map(x => [x.nome, x]));
    assert.equal(porNome['Atestado ortopedista'].juntado_por, 'ADVOGADA FICTÍCIA');
    assert.equal(porNome['Contestação'].juntado_por, 'PROCURADOR FEDERAL FICTÍCIO');
    assert.equal(porNome['Sentença'].juntado_por, 'JUIZ FEDERAL FICTÍCIO');          // magistrado tem precedência
    assert.equal(porNome['Laudo'].pericial, true);
    assert.equal(porNome['Esclarecimentos'].pericial, true);
    assert.equal(porNome['Atestado ortopedista'].pericial, false);
    assert.equal(porNome['Ressonância lombar'].origem_juntada, 'inicial');
    assert.equal(porNome['09. LAUDO PERICIAL ADM.pdf'].pericial, false);              // laudo do INSS juntado na inicial
    const anexo = porNome['SEGURADA FICTICIA PDF.pdf'];
    assert.equal(anexo.juntado_por, 'DR. PERITO FICTÍCIO');
    assert.equal(anexo.origem_juntada, 'anexo');
    assert.equal(anexo.pericial, true);
    assert.ok(anexo.arquivo.includes('segurada_ficticia_pdf'));
    const per = JSON.parse(readFileSync(path.join(r.pasta, 'pericia.json'), 'utf8'));
    assert.equal(per.documentos.length, 3);
    assert.equal(per.data_laudo.slice(0, 10), '2025-05-20');
    assert.equal(indice.filter(x => x.nome === 'Petição inicial').length, 1, 'petição inicial duplicada');
    assert.equal(porNome['Laudo'].grau, 'G1');
    assert.equal(porNome['Laudo'].id_pje_outras, 'G2:2300005');
    assert.equal(porNome['Acórdão.html'].grau, 'G2');
    assert.equal(porNome['Manifestação ao laudo pericial.pdf'].pericial, false);

    // reindexar sem rede: arquivo com o nome antigo é reaproveitado e renomeado
    const pastaAutos = path.join(r.pasta, 'autos');
    const antigo = readdirSync(pastaAutos).find(f => f.startsWith('001_'));
    renameSync(path.join(pastaAutos, antigo), path.join(pastaAutos, '001_2025-03-10_90000001_peticao_inicial_ANTIGO.pdf'));
    const ri = await baixarAutos(clienteOffline(r.pasta), PROCESSO_JEF, { destino, log: silencio });
    assert.equal(ri.resumo.ja_baixado, indice.length, JSON.stringify(ri.resumo));
    assert.ok(readdirSync(pastaAutos).includes(antigo));
    assert.ok(!readFileSync(path.join(r.pasta, 'processo.json'), 'utf8').includes('55555555555'), 'login (CPF) do perito vazou');
    writeFileSync(path.join(destino, 'nao-e-processo.txt'), 'x');
    const todos = await reindexar(destino);
    assert.equal(todos.length, 1);
  } finally { await fim(); }
});
