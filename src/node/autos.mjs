/**
 * src/node/autos.mjs — baixa os autos de um processo para o disco (um arquivo por peça + o texto extraído pelo PDPJ).
 *
 * Fluxo para cada processo (o cliente vem de criarClientePdpj, já logado):
 *   1. consultarProcesso(numero)  -> endpoints ② (movimentos) e ③ (documentos), já sem CPF/OAB/login
 *   2. listarDocumentos(path)     -> documentos de TODAS as tramitações (1º grau, turma recursal...), sem repetir
 *   3. montarIndice               -> quem juntou cada peça (com herança nos anexos) e marcação pericial
 *   4. baixarArquivo(hrefBinario) -> a peça;  baixarTexto(hrefTexto) -> .pdpj.txt (texto limpo, opcional)
 *      Se o binário não existir no PDPJ (envelope "não encontrado"), a peça é salva a partir do texto (status
 *      `baixado_texto`) — o mesmo fallback do pdpj-sync-detail do Égide.
 *   5. grava processo.json, indice.json, indice.csv e pericia.json
 *
 * Retomável: o que já foi baixado (arquivo com o mesmo "data_id") é pulado ao rodar de novo; gravação atômica
 * (.part + rename), para que um download interrompido não pareça completo na próxima rodada.
 * Arquivos que deixam de estar no índice vão para autos/_fora_do_indice/ — nada é apagado.
 *
 * Origem: ferramentas/pdpj/autos.mjs do tipagem-medica (validado no PDPJ real em 28/11/2026).
 */
import { mkdirSync, writeFileSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { listarDocumentos, montarIndice, resumirPericia, dataDistribuicao, nomeBase, extensaoDe, COLUNAS_INDICE } from '../documentos.mjs';

/** Grava sem deixar arquivo pela metade: escreve em .part e renomeia. */
function gravar(pasta, nome, dados) {
  const final = path.join(pasta, nome), temp = `${final}.part`;
  writeFileSync(temp, dados);
  renameSync(temp, final);
}

/** Arquivo antigo salvo como .txt/.bin que na verdade é HTML/PDF/imagem: corrige a extensão. */
function corrigirExtensao(pasta, arquivo) {
  if (!/\.(txt|bin)$/i.test(arquivo) || arquivo.endsWith('.pdpj.txt')) return arquivo;
  let cabeca;
  try { cabeca = readFileSync(path.join(pasta, arquivo)).subarray(0, 600); } catch { return arquivo; }
  const certa = extensaoDe('', cabeca);
  if (certa === '.bin' || certa === path.extname(arquivo)) return arquivo;
  const novo = arquivo.replace(/\.(txt|bin)$/i, certa);
  try { renameSync(path.join(pasta, arquivo), path.join(pasta, novo)); return novo; } catch { return arquivo; }
}

/** Arquivo já baixado com o mesmo trecho "data_id" (ignora a ordem "NNN_", que muda quando duplicatas saem do índice). */
function jaBaixado(pasta, base, ehTexto = false) {
  const dataId = base.replace(/^\d{3}_/, '') + '_';
  try {
    return readdirSync(pasta).find(f => /^\d{3}_/.test(f) && !f.endsWith('.part') && f.slice(4).startsWith(dataId)
      && f.endsWith('.pdpj.txt') === ehTexto && statSync(path.join(pasta, f)).size > 0) || '';
  } catch { return ''; }
}

/** Arquivos "NNN_..." da pasta que não estão no índice (ex.: cópias de outra instância) vão para _fora_do_indice/. */
function separarForaDoIndice(pasta, indice) {
  const usados = new Set(indice.flatMap(x => [x.arquivo, x.texto]).filter(Boolean));
  const sobras = readdirSync(pasta).filter(f => /^\d{3}_/.test(f) && !usados.has(f));
  if (!sobras.length) return 0;
  const destino = path.join(pasta, '_fora_do_indice');
  mkdirSync(destino, { recursive: true });
  for (const f of sobras) renameSync(path.join(pasta, f), path.join(destino, f));
  return sobras.length;
}

/** Renomeia o arquivo antigo para o nome novo (mesma extensão), se for diferente. */
function ajustarNome(pasta, antigo, prefixo, sufixo = '') {
  const novo = prefixo + (sufixo || path.extname(antigo));
  if (antigo === novo) return antigo;
  try { renameSync(path.join(pasta, antigo), path.join(pasta, novo)); return novo; } catch { return antigo; }
}

const celula = v => { const s = String(v ?? ''); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** CSV com ";" e BOM (abre direto no Excel em português). */
export const paraCsv = (linhas, colunas) => '﻿' + [colunas.join(';'), ...linhas.map(x => colunas.map(c => celula(x[c])).join(';'))].join('\n') + '\n';

export function gravarIndice(pastaProc, indice) {
  writeFileSync(path.join(pastaProc, 'indice.json'), JSON.stringify(indice, null, 1));
  writeFileSync(path.join(pastaProc, 'indice.csv'), paraCsv(indice, COLUNAS_INDICE));
}

/**
 * Baixa os autos de `numero` em `<destino>/<número>/autos/`.
 * Opções:
 *   destino            pasta base (obrigatória)
 *   comTexto           também salva o texto extraído pelo PDPJ (<prefixo>.pdpj.txt, já sem HTML)   — padrão false
 *   filtro             RegExp sobre "tipo nome": só baixa o que casar
 *   textoSeSemBinario  sem binário no PDPJ, salva a peça a partir do texto (status baixado_texto)  — padrão true
 *   pericia            grava pericia.json (documentos da perícia judicial e perito provável)       — padrão true
 *   log                função de log (padrão console.log)
 * Devolve { numero, pasta, total, resumo: {status: quantidade}, perito, indice }.
 * Lança ErroPdpj da consulta (sem_acesso, nao_encontrado, sem_sessao...); sem_sessao no meio grava o índice parcial.
 */
export async function baixarAutos(cliente, numero, { destino, comTexto = false, filtro = null, textoSeSemBinario = true, pericia = true, log = console.log } = {}) {
  if (!destino) throw new Error('baixarAutos: informe { destino }');
  const r = await cliente.consultarProcesso(numero);
  const pastaProc = path.join(destino, r.numero);
  const pasta = path.join(pastaProc, 'autos');
  mkdirSync(pasta, { recursive: true });
  writeFileSync(path.join(pastaProc, 'processo.json'), JSON.stringify(r, null, 1));

  const docs = listarDocumentos(r.path);
  const opcoesDoc = { dataDistribuicao: dataDistribuicao(r.path) || dataDistribuicao(r.query) };
  const itens = montarIndice(docs, r.query);
  log(`${r.numero}: ${docs.length} documentos${r.query ? '' : ' (sem o endpoint ②: "juntado por" ficará vazio)'}`);

  const indice = [];
  const interromper = e => { if (e.codigo === 'sem_sessao') { indice.push(...itens.slice(indice.length)); gravarIndice(pastaProc, indice); throw e; } };
  for (const [i, d] of docs.entries()) {
    const item = itens[i];
    const { base, prefixo } = nomeBase(d, i + 1);
    if (filtro && !filtro.test(`${item.tipo} ${d.nome || ''}`)) { item.status = 'filtrado'; indice.push(item); continue; }
    let texto;   // o /texto, baixado no máximo uma vez por peça
    const obterTexto = async () => (texto === undefined ? (texto = await cliente.baixarTexto(d.hrefTexto, r.numero, opcoesDoc)) : texto);

    const existente = jaBaixado(pasta, base);
    if (existente) { item.arquivo = corrigirExtensao(pasta, ajustarNome(pasta, existente, prefixo)); item.status = 'ja_baixado'; }
    else if (!d.hrefBinario && !(textoSeSemBinario && d.hrefTexto)) item.status = 'sem_href';
    else {
      try {
        const arq = d.hrefBinario ? await cliente.baixarArquivo(d.hrefBinario, r.numero, opcoesDoc) : null;
        if (arq) {
          item.arquivo = prefixo + extensaoDe(arq.tipo || item.mime, arq.bytes);
          gravar(pasta, item.arquivo, arq.bytes);
          item.mime = item.mime || arq.tipo; item.status = 'baixado';
        } else if (textoSeSemBinario && d.hrefTexto && await obterTexto()) {
          item.arquivo = prefixo + (texto.html ? '.html' : '.txt');
          gravar(pasta, item.arquivo, texto.bruto.replaceAll('\u0000', ''));
          item.status = 'baixado_texto';
        } else item.status = 'vazio';
      } catch (e) { item.status = e.codigo || 'erro'; interromper(e); }   // sem_acesso = peça sigilosa ou fora do acesso
    }
    if (comTexto && d.hrefTexto) {
      const txtExistente = jaBaixado(pasta, base, true);
      if (txtExistente) item.texto = ajustarNome(pasta, txtExistente, prefixo, '.pdpj.txt');
      else {
        try {
          if (await obterTexto()) { item.texto = `${prefixo}.pdpj.txt`; gravar(pasta, item.texto, texto.texto); }
        } catch (e) { interromper(e); /* o texto é opcional */ }
      }
    }
    log(`  [${item.status}] ${item.ordem}. ${String(item.data_juntada).slice(0, 10)} ${item.tipo || item.nome}`);
    indice.push(item);
  }
  gravarIndice(pastaProc, indice);
  if (!filtro) {
    const n = separarForaDoIndice(pasta, indice);
    if (n) log(`  ${n} arquivo(s) que não estão no índice (ex.: cópias de outra instância) foram para autos/_fora_do_indice/`);
  }

  const per = { numero: r.numero, ...resumirPericia(indice) };
  if (pericia) {
    writeFileSync(path.join(pastaProc, 'pericia.json'), JSON.stringify(per, null, 1));
    if (per.documentos.length) log(`  perícia: ${per.documentos.length} documento(s); juntado por: ${per.juntado_por_todos.join(', ') || '(não informado)'}`);
  }
  const resumo = indice.reduce((a, x) => ((a[x.status] = (a[x.status] || 0) + 1), a), {});
  return { numero: r.numero, pasta: pastaProc, total: docs.length, resumo, perito: per.perito_provavel, indice };
}

/**
 * Cliente "offline" para refazer o índice de um processo JÁ baixado, sem login: devolve o processo.json salvo e
 * recusa downloads (os arquivos existentes são reaproveitados e renomeados se o padrão de nome mudou).
 */
export function clienteOffline(pastaProc) {
  const salvo = JSON.parse(readFileSync(path.join(pastaProc, 'processo.json'), 'utf8'));
  const recusar = async () => { const e = new Error('offline: documento ainda não baixado'); e.codigo = 'nao_baixado_offline'; throw e; };
  return { consultarProcesso: async () => salvo, baixarArquivo: recusar, baixarTexto: recusar };
}

/** Refaz o índice de todos os processos já baixados em `destino` (sem rede). Devolve a lista de resultados. */
export async function reindexar(destino, opcoes = {}) {
  const pastas = readdirSync(destino, { withFileTypes: true })
    .filter(d => d.isDirectory() && (() => { try { return statSync(path.join(destino, d.name, 'processo.json')).isFile(); } catch { return false; } })())
    .map(d => d.name);
  const res = [];
  for (const p of pastas) res.push(await baixarAutos(clienteOffline(path.join(destino, p)), p, { comTexto: true, log: () => {}, ...opcoes, destino }));
  return res;
}
