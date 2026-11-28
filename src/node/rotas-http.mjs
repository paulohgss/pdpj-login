/**
 * src/node/rotas-http.mjs — rotas POST /api/pdpj/* para um servidor local que dá a uma PÁGINA (que não pode falar
 * com o SSO do CNJ) acesso ao PDPJ pela máquina do advogado. É o que o gerador do relatorio-juridico usa.
 *
 *   POST /api/pdpj/estado                         -> { ok, conectado, tribunais, padrao, tribunal?, expiraEm? }
 *   POST /api/pdpj/entrar     { cpf, senha, otp, tribunal }
 *   POST /api/pdpj/consultar  { numero }          -> { ok, numero, query, path }
 *   POST /api/pdpj/texto      { href, numero, dataDistribuicao? } -> { ok, texto, html }
 *   POST /api/pdpj/sair
 * Erros: HTTP 200 com { ok: false, erro: { codigo, mensagem, detalhe } } (403 se o código secreto faltar).
 *
 * Proteções (do servidor.mjs do relatorio-juridico):
 *  - o servidor sorteia um código secreto e o injeta nas páginas que serve; as rotas exigem esse código no
 *    cabeçalho X-Pdpj-Token (ou X-Gerador-Token, nome antigo) — outro site aberto no navegador não o conhece
 *    (e, sem CORS, nem consegue ler as respostas);
 *  - o cabeçalho Host precisa ser localhost/127.0.0.1 na porta certa (proteção contra DNS rebinding);
 *  - o corpo das requisições nunca é registrado em log (tem CPF e senha); a senha não é guardada.
 */
import { ErroPdpj } from '../cliente.mjs';

const json = (res, status, corpo) => res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(corpo));
async function lerCorpo(req) {
  let t = '';
  for await (const parte of req) { t += parte; if (t.length > 10000) throw new Error('corpo grande demais'); }
  return t ? JSON.parse(t) : {};
}

/**
 * @param {object} o
 * @param {ReturnType<import('../cliente.mjs').criarClientePdpj>} o.cliente
 * @param {string} o.token   código secreto (ex.: randomBytes(24).toString('hex'))
 * @param {number} o.porta   porta em que o servidor escuta (para conferir o Host)
 * @param {(linha: string) => void} [o.log]
 * @returns {(req, res) => Promise<boolean>} trata a requisição se for /api/pdpj/* (true) ou devolve false
 */
export function criarRotasPdpj({ cliente, token, porta, log = console.log }) {
  if (!token || token.length < 16) throw new Error('criarRotasPdpj: token secreto muito curto');
  const hosts = new Set([`127.0.0.1:${porta}`, `localhost:${porta}`]);
  return async function tratar(req, res) {
    const caminho = new URL(req.url, 'http://x').pathname;
    if (!caminho.startsWith('/api/pdpj/')) return false;
    const rota = caminho.slice('/api/pdpj/'.length);
    if (req.method !== 'POST') { json(res, 405, { ok: false, erro: { codigo: 'metodo', mensagem: 'Use POST.' } }); return true; }
    const segredo = req.headers['x-pdpj-token'] || req.headers['x-gerador-token'];
    if (!hosts.has(req.headers.host || '') || segredo !== token) { json(res, 403, { ok: false, erro: { codigo: 'proibido', mensagem: 'Acesso negado.' } }); return true; }
    try {
      const corpo = await lerCorpo(req);
      let r;
      if (rota === 'estado') r = cliente.estado();
      else if (rota === 'entrar') r = await cliente.entrar({ cpf: corpo.cpf, senha: corpo.senha, otp: corpo.otp, tribunal: corpo.tribunal });
      else if (rota === 'consultar') r = await cliente.consultarProcesso(corpo.numero);
      else if (rota === 'texto') {
        const t = await cliente.baixarTexto(String(corpo.href || ''), corpo.numero, { dataDistribuicao: corpo.dataDistribuicao });
        r = t ? { texto: t.texto, html: t.html } : { texto: null };
      } else if (rota === 'sair') r = cliente.sair();
      else { json(res, 404, { ok: false, erro: { codigo: 'rota', mensagem: 'Rota desconhecida.' } }); return true; }
      log(`[pdpj] ${rota}: ok`);
      json(res, 200, { ok: true, ...r });
    } catch (e) {
      const erro = e instanceof ErroPdpj ? { codigo: e.codigo, mensagem: e.message, detalhe: e.detalhe } : { codigo: 'interno', mensagem: 'Erro inesperado no servidor local.' };
      log(`[pdpj] ${rota}: ${erro.codigo}${erro.detalhe ? ` (${erro.detalhe})` : ''}`);
      json(res, 200, { ok: false, erro });
    }
    return true;
  };
}

/** Injeta o código secreto numa página HTML servida (<meta name="pdpj-local" content="…">, e o nome antigo). */
export function injetarToken(html, token) {
  return String(html).replace('</head>', `<meta name="pdpj-local" content="${token}">\n<meta name="gerador-local" content="${token}">\n</head>`);
}
