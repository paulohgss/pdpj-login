/**
 * src/documentos.mjs — leitura dos payloads do PDPJ: números CNJ, documentos de todas as instâncias, quem juntou
 * cada peça, documentos da perícia judicial e extensão do arquivo pelo conteúdo. Funções puras, sem rede nem disco
 * (rodam em Node, Deno e navegador).
 *
 * Origem: ferramentas/pdpj/autos.mjs do tipagem-medica (regras validadas no PDPJ real em 28/11/2026) e
 * _shared/pdpj-doc-id.ts / pdpj-fetch.ts (extractDataDistribuicao) do Égide.
 * Espelho em Python: python/pdpj_login/documentos.py.
 */
import { pareceHtml } from './html-texto.mjs';

export const digitos = s => String(s ?? '').replace(/\D/g, '');
export const mascaraCnj = n => {
  const d = digitos(n);
  return `${d.slice(0, 7)}-${d.slice(7, 9)}.${d.slice(9, 13)}.${d.slice(13, 14)}.${d.slice(14, 16)}.${d.slice(16, 20)}`;
};

/** Números CNJ (com ou sem máscara) de um texto qualquer — CSV, lista colada, e-mail. Sem repetir, com máscara. */
export function extrairNumeros(texto) {
  const achados = String(texto ?? '').match(/\d{7}-?\d{2}\.?\d{4}\.?\d\.?\d{2}\.?\d{4}/g) || [];
  return [...new Set(achados.map(digitos).filter(d => d.length === 20))].map(mascaraCnj);
}

/** Primeiro processo de um payload (② vem como {content:[…]}, ③ como […] ou objeto). */
export function raizProcesso(payload) {
  if (!payload) return null;
  if (Array.isArray(payload.content)) return payload.content[0] || null;
  if (Array.isArray(payload)) return payload[0] || null;
  return payload;
}
const tramitacoesDe = raiz => (raiz ? [raiz.tramitacaoAtual, ...(raiz.tramitacoes || [])].filter(Boolean) : []);

/**
 * UUID do documento, embutido no href ("/processos/{n}/documentos/{UUID}/binario"). É o mesmo `idDocumento` dos
 * movimentos do endpoint ② — o `idOrigem` numérico nunca é UUID. '' se não houver.
 */
export function uuidDe(href) {
  const s = String(href || '');
  const m = s.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  if (m) return m[0].toLowerCase();
  return (s.match(/\/documentos\/([^/]+)\/(?:binario|texto)/) || [])[1] || '';
}

/**
 * Data de distribuição compactada (yyyymmddhhmmss) da tramitação atual. O backend Codex que serve o /binario
 * valida o Referer `…/consulta/autosdigitais?processo={cnj}&dataDistribuicao={ts}`; sem a data ele pode devolver
 * o 401 mascarado em HTTP 200 (Égide, pdpj-fetch.ts). '' se o payload não trouxer.
 */
export function dataDistribuicao(payload) {
  const raiz = raizProcesso(payload);
  for (const t of tramitacoesDe(raiz)) {
    const compacta = v => { const d = digitos(v); return d.length >= 14 ? d.slice(0, 14) : ''; };
    const direta = compacta(t.dataHoraUltimaDistribuicao) || compacta(t.dataDistribuicao);
    if (direta) return direta;
    for (const k of ['distribuicao', 'distribuicoes']) {
      const v = Array.isArray(t[k]) && t[k][0] && compacta(t[k][0].dataHora);
      if (v) return v;
    }
  }
  return '';
}

/**
 * Documentos de todas as tramitações do payload ③, sem repetir, em ordem de juntada. Cada um ganha `grau` e
 * `id_pje_outras`.
 *
 * Duplicatas ENTRE INSTÂNCIAS: quando o processo sobe à Turma Recursal (e volta), cada instância lista as mesmas
 * peças com idOrigem e UUID DIFERENTES (o mesmo arquivo, com outro número no PJe da Turma). Visto no real
 * (0009559-51.2025.4.05.8108): 49 de 49 documentos do 2º grau repetiam o 1º grau, inclusive acórdão e voto.
 * Regra: mantém a versão da instância mais baixa (1º grau, cujo id é o do rodapé "Num." dos autos originários) e
 * descarta, em outra instância, o documento com o MESMO nome e a MESMA juntada (até o minuto) — casando um a um,
 * porque há várias "Intimação.html" no mesmo minuto. O id descartado fica em `id_pje_outras`.
 * Dentro da mesma instância, nada é descartado além do mesmo idOrigem repetido.
 */
export function listarDocumentos(pathPayload) {
  const raiz = raizProcesso(pathPayload);
  if (!raiz) return [];
  const numGrau = t => (t.grau && Number(t.grau.numero)) || (/2|G2/.test((t.grau && (t.grau.sigla || t.grau.nome)) || '') ? 2 : 1);
  const trams = tramitacoesDe(raiz).map((t, i) => [t, i]).sort((a, b) => numGrau(a[0]) - numGrau(b[0]) || a[1] - b[1]).map(([t]) => t);
  const mantidos = [], porId = new Set();
  const chaveInst = d => `${String(d.nome || '').trim().toLowerCase()}|${String(d.dataHoraJuntada || '').slice(0, 16)}`;
  const livres = new Map();   // chaveInst -> documentos de instâncias anteriores ainda não "casados"
  trams.forEach((t, iTram) => {
    const grau = (t.grau && (t.grau.sigla || t.grau.nome)) || '';
    const casadosAqui = [];
    for (const d of t.documentos || []) {
      const id = String(d.idOrigem || d.hrefBinario || d.nome);
      if (porId.has(id)) continue;
      const k = chaveInst(d), fila = livres.get(k);
      if (iTram > 0 && fila && fila.length) {           // cópia de outra instância: anota o id e não repete
        const orig = fila.shift();
        orig.id_pje_outras = [orig.id_pje_outras, `${grau}:${d.idOrigem}`].filter(Boolean).join(' ');
        continue;
      }
      porId.add(id);
      const doc = { ...d, grau, id_pje_outras: '' };
      mantidos.push(doc); casadosAqui.push([k, doc]);
    }
    for (const [k, doc] of casadosAqui) { if (!livres.has(k)) livres.set(k, []); livres.get(k).push(doc); }
  });
  return mantidos
    .map((d, i) => [d, i])
    .sort(([a, ia], [b, ib]) => String(a.dataHoraJuntada ?? '').localeCompare(String(b.dataHoraJuntada ?? ''))
      || (a.sequencia || 0) - (b.sequencia || 0) || ia - ib)
    .map(([d]) => d);
}

/**
 * Quem juntou cada documento: os movimentos do endpoint ② trazem idDocumento (o mesmo UUID do hrefBinario),
 * usuario.nome (quem praticou o ato no PJe) e magistrado.nome. Como no Égide: juntado_por = magistrado ?? usuario.
 * Devolve Map(UUID -> { juntado_por, movimento, data_movimento, hierarquia }).
 */
export function juntadasPorUuid(queryPayload) {
  const mapa = new Map();
  for (const t of tramitacoesDe(raizProcesso(queryPayload))) {
    for (const m of t.movimentos || []) {
      const id = String(m.idDocumento || '').toLowerCase();
      if (!id || mapa.has(id)) continue;
      mapa.set(id, {
        juntado_por: (m.magistrado && m.magistrado.nome) || (m.usuario && m.usuario.nome) || '',
        movimento: m.descricao || '', data_movimento: m.dataHora || '', hierarquia: (m.tipo && m.tipo.hierarquia) || '',
      });
    }
  }
  return mapa;
}

const instante = s => { const t = Date.parse(s); return Number.isNaN(t) ? null : t; };
export const JANELA_ANEXO_MS = 15000;   // anexos são juntados com a peça principal, em poucos segundos

/**
 * Quem juntou o documento, quando ele não tem movimento próprio. No PJe só a peça principal gera o movimento
 * "Juntada de ..."; os anexos não. Regra (itens em ordem de juntada, com data_juntada/juntado_por/ordem/nome/tipo):
 *   - origem "movimento": o documento tem movimento próprio (endpoint ②);
 *   - origem "anexo": herda o nome da peça principal imediatamente anterior, juntada até 15 s antes, desde que
 *     entre elas só haja anexos (ex.: o PDF do laudo, que vem junto com o "Laudo Pericial.html" do perito);
 *   - origem "inicial": juntado com a petição inicial (distribuição), que também não tem movimento de juntada;
 *   - origem "": não foi possível saber.
 */
export function atribuirJuntadas(itens) {
  const t0 = itens.length ? instante(itens[0].data_juntada) : null;
  let principal = null;
  for (const x of itens) {
    const t = instante(x.data_juntada);
    if (x.juntado_por) { x.origem_juntada = 'movimento'; principal = x; continue; }
    if (t0 !== null && t !== null && Math.abs(t - t0) < 1000) { x.origem_juntada = 'inicial'; continue; }
    const tp = principal && instante(principal.data_juntada);
    if (principal && t !== null && tp !== null && t - tp >= 0 && t - tp <= JANELA_ANEXO_MS) {
      x.juntado_por = principal.juntado_por; x.origem_juntada = 'anexo';
      x.movimento = x.movimento || `(anexo de: ${principal.ordem}. ${principal.nome || principal.tipo})`;
    } else { x.origem_juntada = ''; principal = null; }
  }
  return itens;
}

/**
 * Documento produzido pela perícia judicial (laudo, complementação, esclarecimentos), pelo tipo, nome ou movimento.
 * Não marca o "laudo médico" particular juntado pela parte nem o laudo do INSS (SABI). Confirme sempre pela
 * assinatura do PDF: quem juntou pode ser um servidor da vara, e não o perito.
 */
export const PERICIAL = /laudo pericial|per[ií]cia|perito|esclarecimento|complementa[çc][ãa]o de laudo|quesitos? (respondidos|complementares)/i;
// Petições das partes SOBRE o laudo (manifestação, impugnação, quesitos da parte) não são documentos da perícia.
export const NAO_PERICIAL = /administrativ|\badm\b|inss|sabi|particular|assistente t[ée]cnico|manifesta|impugna|peti[çc][ãa]o|contesta|recurso|r[ée]plica/i;
// Documento da petição inicial nunca é a perícia judicial (ex.: "09. LAUDO PERICIAL ADM.pdf" juntado pela parte).
// A exclusão olha só tipo e nome: no TRF5 o movimento do laudo é "Juntada de Petição de laudo pericial".
export const ehPericial = x => x.origem_juntada !== 'inicial'
  && PERICIAL.test(`${x.tipo} ${x.nome} ${x.movimento}`) && !NAO_PERICIAL.test(`${x.tipo} ${x.nome}`);

/**
 * Marca `pericial` nos itens. Regra em duas etapas:
 *  1. laudos: documentos do TIPO "Laudo Pericial" (fora da inicial e que não sejam petição da parte); quem os juntou
 *     é o perito;
 *  2. demais documentos periciais (esclarecimentos, complementação): só os juntados pelo MESMO perito.
 * Assim não entram os pedidos de esclarecimento da parte nem a "Certidão - Intimação do perito" do servidor (visto
 * no real em 0016961-13.2025.4.05.8100). Sem nenhum documento do tipo "Laudo Pericial", vale só ehPericial.
 */
export function marcarPericiais(itens) {
  const laudos = itens.filter(x => x.origem_juntada !== 'inicial' && /laudo pericial/i.test(x.tipo) && !NAO_PERICIAL.test(`${x.tipo} ${x.nome}`));
  const peritos = new Set(laudos.map(x => x.juntado_por).filter(Boolean));
  for (const x of itens) {
    if (laudos.includes(x)) x.pericial = true;
    else if (peritos.size) x.pericial = peritos.has(x.juntado_por) && ehPericial(x);
    else x.pericial = ehPericial(x);
  }
  return itens;
}

/** Perito provável: quem mais juntou documentos periciais, com peso 2 para os do tipo "Laudo Pericial". */
export function resumirPericia(itens) {
  const periciais = itens.filter(x => x.pericial);
  const conta = new Map();
  for (const x of periciais) if (x.juntado_por) conta.set(x.juntado_por, (conta.get(x.juntado_por) || 0) + (/laudo pericial/i.test(x.tipo) ? 2 : 1));
  const nomes = [...conta.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
  const laudo = periciais.find(x => /laudo pericial/i.test(x.tipo)) || periciais[0];
  return {
    perito_provavel: nomes[0] || '',
    juntado_por_todos: nomes,
    data_laudo: laudo ? laudo.data_juntada : '',
    documentos: periciais.map(({ ordem, data_juntada, id_pje, tipo, nome, juntado_por, origem_juntada, movimento, arquivo }) =>
      ({ ordem, data_juntada, id_pje, tipo, nome, juntado_por, origem_juntada, movimento, arquivo })),
    confirmar: 'Conferir na assinatura do laudo: nome, CRM e especialidade do perito (quem juntou pode ser servidor da vara).',
  };
}

/* ---------------- itens do índice ---------------- */

/** Colunas do indice.csv (a ordem é contrato: consumidores leem por nome, mas a planilha segue esta ordem). */
export const COLUNAS_INDICE = ['ordem', 'data_juntada', 'id_pje', 'id_pje_outras', 'tipo', 'nome', 'juntado_por', 'origem_juntada', 'movimento', 'pericial', 'grau', 'sigilo', 'paginas', 'mime', 'arquivo', 'texto', 'status'];

/**
 * Monta o índice dos autos (sem baixar nada): um item por documento, com quem juntou (herança nos anexos) e a
 * marcação pericial. `docs` = listarDocumentos(path); `queryPayload` = endpoint ② (pode ser null).
 */
export function montarIndice(docs, queryPayload) {
  const juntadas = juntadasPorUuid(queryPayload);
  const itens = docs.map((d, i) => {
    const j = juntadas.get(uuidDe(d.hrefBinario) || uuidDe(d.hrefTexto)) || {};
    return {
      ordem: i + 1, data_juntada: d.dataHoraJuntada || '', id_pje: d.idOrigem || '', id_pje_outras: d.id_pje_outras || '',
      tipo: (d.tipo && d.tipo.nome) || '', nome: d.nome || '',
      juntado_por: j.juntado_por || '', origem_juntada: '', movimento: j.movimento || '', pericial: false,
      grau: d.grau || '', sigilo: d.nivelSigilo || '', paginas: (d.arquivo && d.arquivo.quantidadePaginas) ?? null, mime: (d.arquivo && d.arquivo.tipo) ?? null,
      arquivo: '', texto: '', status: '',
    };
  });
  atribuirJuntadas(itens);
  marcarPericiais(itens);
  return itens;
}

/* ---------------- nomes e extensões ---------------- */

export const slug = s => String(s || 'documento').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\w]+/g, '_')
  .replace(/^_+|_+$/g, '').slice(0, 60).toLowerCase() || 'documento';

/** Prefixo do arquivo de um documento: "ordem_dataJuntada_idPJe_nome-da-peça" (sem extensão). */
export function nomeBase(d, ordem) {
  const base = `${String(ordem).padStart(3, '0')}_${String(d.dataHoraJuntada || '').slice(0, 10)}_${d.idOrigem || 'sem-id'}`;
  const tipoNome = (d.tipo && d.tipo.nome) || '';
  const rotulo = slug(String(d.nome || '').replace(/\.(pdf|html?|jpe?g|png|txt|mp[34])$/i, '') || tipoNome);
  return { base, prefixo: `${base}_${rotulo}` };
}

const EXT_MIME = [[/pdf/i, '.pdf'], [/jpe?g/i, '.jpg'], [/png/i, '.png'], [/gif/i, '.gif'], [/html/i, '.html'], [/text\/plain/i, '.txt'], [/mp4|video/i, '.mp4'], [/audio|mpeg/i, '.mp3']];
const decodificador = new TextDecoder('utf-8', { fatal: false });
const comeca = (b, s) => s.split('').every((c, i) => b[i] === c.charCodeAt(0));

/**
 * Extensão pelo CONTEÚDO, com o MIME como desempate. O PDPJ entrega os documentos do editor do PJe (citação,
 * intimação...) como text/plain, mas são HTML — visto no real em 0009559-51.2025.4.05.8108.
 * @param {string} tipo content-type
 * @param {Uint8Array} bytes
 */
export function extensaoDe(tipo, bytes) {
  const b = bytes || new Uint8Array(0);
  if (comeca(b, '%PDF-')) return '.pdf';
  if (b[0] === 0xff && b[1] === 0xd8) return '.jpg';
  if (b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return '.png';
  if (comeca(b, 'GIF8')) return '.gif';
  const ini = decodificador.decode(b.subarray(0, 600));
  if (/^\s*</.test(ini) || pareceHtml(ini)) return '.html';
  return (EXT_MIME.find(([re]) => re.test(tipo || '')) || [null, '.bin'])[1];
}
