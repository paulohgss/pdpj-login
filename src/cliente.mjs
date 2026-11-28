/**
 * src/cliente.mjs — login do advogado no PJe/SSO do CNJ e acesso ao PDPJ (consulta, binário e texto das peças).
 *
 * Fonte única do que antes estava copiado em três lugares:
 *   - relatorio-juridico/gerador/ferramentas/pdpj-local.mjs (login validado no PJe real do TRF5 em 11/11/2026);
 *   - tipagem-medica/ferramentas/pdpj/pdpj-local.mjs (cópia + baixarArquivo + exportar/restaurarSessao, validado
 *     baixando autos reais em 28/11/2026);
 *   - Égide: pje-auth, _shared/pdpj-token.ts e _shared/pdpj-fetch.ts (Deno), de onde o fluxo foi portado.
 * Só usa APIs da plataforma web (fetch, URL, AbortSignal, Uint8Array, TextDecoder): roda em Node 20+, Deno e Bun.
 * Espelho em Python: python/pdpj_login/cliente.py (mesmo fluxo, mesmos códigos de erro, mesmo simulador nos testes).
 *
 * Login (formulários do Keycloak, como o pje-auth):
 *   GET  {pje}/pje/login.seam                    → 302 para o SSO do CNJ (client do PJe do tribunal)
 *   POST form kc-form-login  (campos hidden + username=CPF + password)
 *   POST form kc-form-totp   (campos hidden + otp/totp)            — se o SSO pedir
 *   302  de volta ao PJe                         → login concluído; o PJe em si não é usado
 * O login PRECISA começar pelo PJe: começando direto pelo Portal de Serviços, o SSO recusa as mesmas credenciais.
 *
 * Dança (como o getPdpjTokenResult com forceFresh, que o pje-auth roda logo após o login):
 *   GET  {sso}/protocol/openid-connect/auth?client_id=portalexterno-frontend… com os cookies do SSO
 *   302  {portal}?code=…  → POST {sso}/…/token → access_token (o KC informa ~8 h em expires_in)
 *   O SSO só honra a dança por ~1–3 s depois do login e ~uma vez por login (Égide #2313/#2189): por isso ela roda
 *   IMEDIATAMENTE, sem seguir os redirecionamentos de volta ao PJe. Não há refresh_token: token vencido = novo login.
 *
 * Consultas (como o pdpj-sync-andamentos e o pdpj-sync-detail):
 *   ② GET {api}/processos?numeroProcesso={20 dígitos}   Referer /home + skiperrorinterceptor: true
 *   ③ GET {api}/processos/{CNJ com máscara}             Referer /consulta/autosdigitais?processo=…
 *   Peças: GET {api}{hrefBinario|hrefTexto}             Referer /consulta/autosdigitais?processo=…&dataDistribuicao=…
 *   Sem Origin/Referer/User-Agent de navegador o portal responde 403 mesmo com token válido.
 *
 * Segurança: a senha só existe durante entrar() — não é guardada; a sessão (cookies + Bearer) fica na memória;
 * exportarSessao() entrega só Bearer, validade e tribunal (quem chama guarda protegido). CPF/CNPJ, OAB e logins são
 * removidos das respostas antes de devolver (LGPD).
 * Lição do Égide (#2189): 401/403 numa consulta de processo NÃO derruba a sessão — pode ser só segredo de justiça.
 */
import { respostaMascarada } from './corpo-suspeito.mjs';
import { prepararTexto, pareceHtml } from './html-texto.mjs';
import { digitos, mascaraCnj } from './documentos.mjs';

export const PDPJ_PADRAO = {
  sso: 'https://sso.cloud.pje.jus.br/auth/realms/pje',
  api: 'https://portaldeservicos.pdpj.jus.br/api/v2',
  portal: 'https://portaldeservicos.pdpj.jus.br',
  clientId: 'portalexterno-frontend',
};
/**
 * Por onde o login começa — tribunals.pje_config do Égide (base_url + login_path). O primeiro é o padrão.
 * Hoje só o TRF5 está configurado no Égide. Para outro tribunal com PJe no SSO do CNJ, passe `tribunais` na criação.
 */
export const PJE_TRIBUNAIS = [
  { id: 'trf5-1g', nome: 'TRF5 – 1º grau', login: 'https://pje1g.trf5.jus.br/pje/login.seam' },
  { id: 'trf5-2g', nome: 'TRF5 – 2º grau', login: 'https://pje2g.trf5.jus.br/pje/login.seam' },
  { id: 'trf5-tt', nome: 'TRF5 – Turma Recursal', login: 'https://pjett.trf5.jus.br/pje/login.seam' },
];
export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';
const ACEITA_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const ACEITA_JSON = 'application/json, text/plain, */*';
const ACEITA_BINARIO = 'application/pdf,text/html,text/plain,*/*';                         // o Codex negocia o tipo
const ACEITA_TEXTO = 'text/html,application/xhtml+xml,text/plain,application/json,*/*';
const IDIOMA = 'pt-BR,pt;q=0.9,en;q=0.8';

/* ---------------- erros com mensagem honesta por causa ---------------- */
export const MENSAGENS = {
  cpf_invalido: 'Informe o CPF com 11 dígitos.',
  tribunal_invalido: 'Escolha por qual PJe entrar.',
  credenciais: 'CPF ou senha não conferem no PJe.',
  otp_necessario: 'O PJe pediu o código de verificação. Informe o código de 6 dígitos do aplicativo autenticador.',
  otp_invalido: 'Código de verificação inválido ou vencido. Gere um novo no aplicativo e tente de novo.',
  tela_inesperada: 'A tela de login do CNJ pediu algo que este programa não reconhece (pode ter mudado, ou exigir certificado digital).',
  pje_indisponivel: 'O PJe ou o SSO do CNJ está fora do ar ou em manutenção. Tente de novo em alguns minutos.',
  danca_recusada: 'O login no PJe foi aceito, mas o SSO do CNJ não liberou o acesso ao PDPJ agora. Entre de novo com um código novo do autenticador; se repetir, tente em alguns minutos.',
  token: 'O login foi aceito, mas o SSO do CNJ falhou ao emitir o acesso ao PDPJ. É falha do portal: tente de novo em alguns minutos.',
  rede: 'Sem resposta do CNJ. Verifique a internet e tente de novo.',
  sem_sessao: 'Entre no PJe para consultar o PDPJ.',
  numero_invalido: 'O número do processo precisa ter 20 dígitos (formato CNJ).',
  sem_acesso: 'O PDPJ recusou o acesso a este processo. Pode ser segredo de justiça ou processo fora do seu acesso; se a sessão expirou, saia e entre de novo.',
  nao_encontrado: 'O PDPJ não encontrou este processo.',
  indisponivel: 'O PDPJ não respondeu direito depois de algumas tentativas. Tente de novo em alguns minutos.',
  resposta_invalida: 'O PDPJ respondeu de um jeito inesperado a este pedido.',
};
export class ErroPdpj extends Error {
  constructor(codigo, detalhe) { super(MENSAGENS[codigo] || codigo); this.name = 'ErroPdpj'; this.codigo = codigo; this.detalhe = detalhe || ''; }
}

/* ---------------- utilidades ---------------- */
const espera = ms => new Promise(r => setTimeout(r, ms));
const semQuery = u => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return String(u).split('?')[0]; } };
const decodificar = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const decodificador = new TextDecoder('utf-8', { fatal: false });

/** Cookies por domínio (o fluxo cruza o PJe, o SSO e o portal; cookie de um não vai para o outro). */
class Potes {
  constructor() { this.porHost = new Map(); }
  atualizar(url, headers) {
    const host = new URL(url).hostname;
    if (!this.porHost.has(host)) this.porHost.set(host, {});
    const pote = this.porHost.get(host);
    const lista = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : (headers.get('set-cookie') || '').split(/,\s*(?=[A-Za-z][A-Za-z0-9_-]*=)/).filter(Boolean);
    for (const sc of lista) { const nv = sc.split(';')[0].trim(), i = nv.indexOf('='); if (i > 0) pote[nv.slice(0, i).trim()] = nv.slice(i + 1).trim(); }
  }
  cabecalho(url) { return Object.entries(this.porHost.get(new URL(url).hostname) || {}).map(([k, v]) => `${k}=${v}`).join('; '); }
}

/** Action e campos hidden do formulário do Keycloak (porte de parseKcForm do pje-auth, com entidades decodificadas). */
export function lerFormularioKc(html) {
  let action = '';
  for (const id of ['kc-form-login', 'kc-form-totp', 'kc-otp-login-form', 'authenticateForm']) {
    const m = html.match(new RegExp(`<form[^>]+id=["'][^"']*${id}[^"']*["'][^>]*>`, 'i'));
    const a = m && m[0].match(/action=["']([^"']+)["']/i);
    if (a) { action = decodificar(a[1]); break; }
  }
  if (!action) { const m = html.match(/<form[^>]+action=["']([^"']+)["']/i); if (m) action = decodificar(m[1]); }
  const campos = {};
  for (const m of html.matchAll(/<input[^>]+type=["']hidden["'][^>]+name=["']([^"']+)["'][^>]+value=["']([^"']*)["']/gi)) campos[m[1]] = decodificar(m[2]);
  for (const m of html.matchAll(/<input[^>]+type=["']hidden["'][^>]+value=["']([^"']*)["'][^>]+name=["']([^"']+)["']/gi)) campos[m[2]] = decodificar(m[1]);
  return { action, campos };
}

/** Remove dados pessoais que os consumidores não usam (CPF/CNPJ, OAB, logins, apelidos administrativos). */
export function limparDadosPessoais(v) {
  if (Array.isArray(v)) return v.map(limparDadosPessoais);
  if (!v || typeof v !== 'object') return v;
  const o = {};
  for (const [k, x] of Object.entries(v)) {
    if (['documentosPrincipais', 'cadastroReceitaFederal', 'oab', 'outrosNomes', 'login'].includes(k)) continue;
    o[k] = k === 'usuario' && x && typeof x === 'object' ? { nome: x.nome } : limparDadosPessoais(x);
  }
  return o;
}

/* ---------------- cliente ---------------- */
/**
 * Cria um cliente com sessão em memória.
 * Opções: sso, api, portal, clientId, tribunais, fetch, timeout (ms, padrão 30 s), timeoutDownload (padrão 120 s),
 *   esperas (ms entre tentativas em erro de rede/429/5xx; padrão [3000, 7000, 15000], como o Égide),
 *   esperasMascarado (ms entre tentativas quando o binário volta com erro mascarado; padrão [3000, 7000, 15000, 30000]).
 * Uma operação de cada vez (fila): o Keycloak recusa rajadas paralelas com os mesmos cookies (#1958 no Égide).
 */
export function criarClientePdpj(opcoes = {}) {
  const C = { ...PDPJ_PADRAO, tribunais: PJE_TRIBUNAIS, ...opcoes };
  const f = C.fetch || ((...a) => fetch(...a));
  const esperas = C.esperas || [3000, 7000, 15000];
  const esperasMascarado = C.esperasMascarado || [3000, 7000, 15000, 30000];
  const timeout = C.timeout || 30000, timeoutDownload = Math.max(timeout, C.timeoutDownload || 120000);
  const origemSso = new URL(C.sso).origin;
  /** É página do Keycloak? (o SSO do CNJ ou um realm próprio de tribunal, como sso.trf5.jus.br). */
  const ehSso = u => { const x = new URL(u); return x.origin === origemSso || /\/realms\/[^/]+\//.test(x.pathname); };
  let sessao = null, fila = Promise.resolve();
  const emFila = fn => { const p = fila.then(fn, fn); fila = p.catch(() => {}); return p; };
  const urlDanca = () => {
    const u = new URL(`${C.sso}/protocol/openid-connect/auth`);
    u.searchParams.set('client_id', C.clientId); u.searchParams.set('response_type', 'code');
    u.searchParams.set('redirect_uri', C.portal); u.searchParams.set('scope', 'openid profile email');
    return u.toString();
  };
  const codigoDe = url => (url.startsWith(C.portal) && (url.match(/[?&#]code=([^&#]+)/) || [])[1]) || '';
  const valida = () => !!sessao && Date.now() < sessao.expiraEm;
  const tribunais = () => C.tribunais.map(({ id, nome }) => ({ id, nome }));
  const refererAutos = (numero, dataDist) => {
    const ts = digitos(dataDist).slice(0, 14);   // aceita a data ISO do payload ou já compactada (yyyymmddhhmmss)
    return `${C.portal}/consulta/autosdigitais?processo=${digitos(numero)}${ts.length === 14 ? `&dataDistribuicao=${ts}` : ''}`;
  };

  function estado() {
    const base = { tribunais: tribunais(), padrao: C.tribunais[0].id };
    return valida() ? { ...base, conectado: true, tribunal: sessao.tribunal, expiraEm: new Date(sessao.expiraEm).toISOString() } : { ...base, conectado: false };
  }
  function sair() { sessao = null; return estado(); }

  async function trocarCodigo(code, potes, tribunal) {
    let r;
    try {
      r = await f(`${C.sso}/protocol/openid-connect/token`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeout),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA, Cookie: potes.cabecalho(C.sso) },
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: C.clientId, code, redirect_uri: C.portal }).toString() });
    } catch (e) { throw new ErroPdpj('rede', e.message); }
    const dados = await r.json().catch(() => ({}));
    if (!r.ok || !dados.access_token) throw new ErroPdpj('token', `HTTP ${r.status}`);
    const vida = typeof dados.expires_in === 'number' && dados.expires_in > 0 ? dados.expires_in : 240;
    sessao = { token: dados.access_token, expiraEm: Date.now() + vida * 1000 - 30000, potes, tribunal: { id: tribunal.id, nome: tribunal.nome } };
    return estado();
  }

  /**
   * Entra pelo PJe do tribunal escolhido (SSO do CNJ) com CPF, senha e, se pedido, o código OTP, e logo em seguida
   * pede o acesso ao PDPJ com a sessão recém-criada. A senha não é guardada. Devolve estado().
   */
  function entrar({ cpf, senha, otp, tribunal } = {}) {
    return emFila(async () => {
      cpf = digitos(cpf); otp = digitos(otp);
      const pje = C.tribunais.find(t => t.id === (tribunal || C.tribunais[0].id));
      if (!pje) throw new ErroPdpj('tribunal_invalido', String(tribunal));
      if (cpf.length !== 11) throw new ErroPdpj('cpf_invalido');
      if (!senha) throw new ErroPdpj('credenciais');
      const origemPje = new URL(pje.login).origin;
      const potes = new Potes();
      const pedir = async (url, { corpo, referer } = {}) => {
        let r;
        try {
          r = await f(url, { method: corpo ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(timeout), body: corpo,
            headers: { 'User-Agent': UA, Accept: ACEITA_HTML, 'Accept-Language': IDIOMA, Cookie: potes.cabecalho(url),
              ...(corpo ? { 'Content-Type': 'application/x-www-form-urlencoded', Origin: new URL(url).origin } : {}),
              ...(referer ? { Referer: referer } : {}) } });
        } catch (e) { throw new ErroPdpj('rede', e.message); }
        potes.atualizar(url, r.headers);
        if (r.status >= 500) throw new ErroPdpj('pje_indisponivel', `HTTP ${r.status} em ${semQuery(url)}`);
        return r;
      };

      /** A dança: com os cookies do SSO, pede ao Keycloak um código para o Portal de Serviços e troca pelo Bearer. */
      const dancar = async () => {
        let url = urlDanca(), resp;
        for (let passo = 0; passo < 4; passo++) {
          resp = await pedir(url);
          const loc = resp.status >= 300 && resp.status < 400 ? resp.headers.get('location') : '';
          if (!loc) break;
          const proxima = new URL(loc, url).toString(), code = codigoDe(proxima);
          if (code) return trocarCodigo(code, potes, pje);
          if (new URL(proxima).origin !== origemSso) break;
          url = proxima;
        }
        throw new ErroPdpj('danca_recusada', `SSO respondeu HTTP ${resp.status} sem código para o PDPJ`);
      };

      let url = pje.login, resp = await pedir(url), enviouCredenciais = false, enviouOtp = false, autoEnvios = 0;
      for (let passo = 0; passo < 14; passo++) {
        if (resp.status >= 300 && resp.status < 400) {
          const loc = resp.headers.get('location');
          if (!loc) throw new ErroPdpj('tela_inesperada', `HTTP ${resp.status} sem Location em ${semQuery(url)}`);
          const proxima = new URL(loc, url).toString(), origem = new URL(proxima).origin;
          // O SSO devolveu o navegador ao PJe depois das credenciais: login concluído. Dança AGORA (janela de ~1–3 s).
          if (enviouCredenciais && !ehSso(proxima)) return dancar();
          if (!ehSso(proxima) && origem !== origemPje) throw new ErroPdpj('tela_inesperada', `o PJe mandou para fora do SSO do CNJ: ${semQuery(proxima)}`);
          resp = await pedir(proxima, { referer: url }); url = proxima; continue;
        }
        const html = await resp.text();
        const form = lerFormularioKc(html);
        const pedeOtp = /kc-form-totp|kc-otp-login-form|name=["'](otp|totp)["']/i.test(html);
        const pedeLogin = /name=["']username["']/i.test(html) && /name=["']password["']/i.test(html);
        const acao = () => new URL(form.action || url, url).toString();
        if (pedeOtp) {
          if (enviouOtp) throw new ErroPdpj('otp_invalido');
          if (!otp) throw new ErroPdpj('otp_necessario');
          enviouOtp = true;
          const destino = acao();
          resp = await pedir(destino, { corpo: new URLSearchParams({ ...form.campos, otp, totp: otp }).toString(), referer: url });
          url = destino; continue;
        }
        if (pedeLogin) {
          if (enviouCredenciais) throw new ErroPdpj('credenciais');
          enviouCredenciais = true;
          const destino = acao();
          resp = await pedir(destino, { corpo: new URLSearchParams({ ...form.campos, username: cpf, password: senha }).toString(), referer: url });
          url = destino; continue;
        }
        // Página do Keycloak que só reenvia campos hidden (auto-submit por JavaScript): reenvia como o navegador faria.
        if (form.action && Object.keys(form.campos).length && /\.submit\(\)|onload=/i.test(html) && autoEnvios < 2) {
          autoEnvios++;
          const destino = acao();
          resp = await pedir(destino, { corpo: new URLSearchParams(form.campos).toString(), referer: url });
          url = destino; continue;
        }
        const titulo = ((html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '').trim();
        throw new ErroPdpj('tela_inesperada', `HTTP ${resp.status} em ${semQuery(url)}${titulo ? ` — "${titulo}"` : ''}`);
      }
      throw new ErroPdpj('tela_inesperada', 'redirecionamentos demais');
    });
  }

  /** GET com cabeçalhos de navegador; repete em erro de rede, 429 e 5xx. Lança sem_acesso em 401/403; null em 404. */
  async function pedirApi(url, { referer, accept, extras = {}, limite = timeout } = {}) {
    for (let tentativa = 0; ; tentativa++) {
      if (tentativa) await espera(esperas[tentativa - 1]);
      const ultima = tentativa >= esperas.length;
      let r;
      try {
        r = await f(url, { method: 'GET', signal: AbortSignal.timeout(limite), headers: { Accept: accept, 'Accept-Language': IDIOMA,
          'User-Agent': UA, Origin: C.portal, Referer: referer, Authorization: `Bearer ${sessao.token}`, ...extras } });
      } catch (e) { if (ultima) throw new ErroPdpj('rede', e.message); continue; }
      if (r.status === 401 || r.status === 403) throw new ErroPdpj('sem_acesso', `HTTP ${r.status}`);
      if (r.status === 404) return null;
      if (r.status === 429 || r.status >= 500) { if (ultima) throw new ErroPdpj('indisponivel', `HTTP ${r.status}`); continue; }
      if (r.status >= 400) throw new ErroPdpj('resposta_invalida', `HTTP ${r.status}`);
      return r;
    }
  }

  /** GET JSON na API com novas tentativas em erro transitório ou mascarado. null = vazio/não encontrado. */
  async function obterJson(url, referer, extras = {}) {
    for (let tentativa = 0; tentativa <= esperas.length; tentativa++) {
      if (tentativa) await espera(esperas[tentativa - 1]);
      const r = await pedirApi(url, { referer, accept: ACEITA_JSON, extras });
      if (!r) return null;
      const texto = await r.text();
      const mascarada = respostaMascarada(texto);
      if (mascarada === 'vazio') return null;
      if (mascarada === 'transitorio') continue;
      try {
        const j = JSON.parse(texto);
        if (j && Array.isArray(j.content) && !j.content.length) return null;
        if (Array.isArray(j) && !j.length) return null;
        return j;
      } catch { continue; }
    }
    throw new ErroPdpj('indisponivel');
  }

  /** Consulta os endpoints ② (movimentos) e ③ (documentos) de um processo e devolve { numero, query, path } já sem dados pessoais. */
  function consultarProcesso(numero) {
    return emFila(async () => {
      if (!valida()) throw new ErroPdpj('sem_sessao');
      const d = digitos(numero);
      if (d.length !== 20) throw new ErroPdpj('numero_invalido');
      const res = {}, recusas = [];
      for (const [chave, url, referer, extras] of [
        ['query', `${C.api}/processos?numeroProcesso=${d}`, `${C.portal}/home`, { skiperrorinterceptor: 'true' }],
        ['path', `${C.api}/processos/${encodeURIComponent(mascaraCnj(d))}`, refererAutos(d), {}],
      ]) {
        try { res[chave] = await obterJson(url, referer, extras); }
        catch (e) { if (e.codigo === 'sem_acesso') { recusas.push(e); res[chave] = null; } else throw e; }
      }
      if (!res.query && !res.path) throw recusas[0] || new ErroPdpj('nao_encontrado');
      return { numero: mascaraCnj(d), query: limparDadosPessoais(res.query), path: limparDadosPessoais(res.path) };
    });
  }

  /**
   * Baixa o conteúdo de um href do PDPJ. Erro mascarado transitório (Codex/gateway em HTTP 200) é repetido com as
   * `esperasMascarado`; o envelope "não encontrado" devolve null na hora.
   */
  async function baixar(href, numero, { dataDistribuicao: dataDist, accept, esperasMasc }) {
    if (!valida()) throw new ErroPdpj('sem_sessao');
    const h = String(href || '');
    const url = /^https?:/i.test(h) ? h : `${C.api}${h.startsWith('/') ? '' : '/'}${h}`;
    // O Bearer só vai para a própria API do PDPJ: um href de outro endereço nunca é seguido.
    if (!h || new URL(url).origin !== new URL(C.api).origin) throw new ErroPdpj('resposta_invalida', 'href fora da API do PDPJ');
    const referer = refererAutos(numero, dataDist);
    for (let tentativa = 0; ; tentativa++) {
      const r = await pedirApi(url, { referer, accept, limite: timeoutDownload });
      if (!r) return null;
      const tipo = (r.headers.get('content-type') || '').toLowerCase();
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (!tipo || /text\/|json|html/.test(tipo) || bytes.length < 256) {
        const mascarada = respostaMascarada(decodificador.decode(bytes.subarray(0, 2000)));
        if (mascarada === 'vazio') return null;
        if (mascarada === 'transitorio') {
          if (tentativa >= esperasMasc.length) throw new ErroPdpj('indisponivel', 'erro mascarado do PDPJ (Codex/gateway) persistiu');
          await espera(esperasMasc[tentativa]);
          continue;
        }
      }
      return { bytes, tipo };
    }
  }

  /**
   * Baixa a peça (`hrefBinario`, em geral PDF; documentos do editor do PJe vêm como HTML). Devolve
   * { bytes: Uint8Array, tipo } ou null (não existe / vazio). Opções: { dataDistribuicao } (ver documentos.mjs).
   */
  function baixarArquivo(href, numero, opcoesDoc = {}) {
    return emFila(() => baixar(href, numero, { ...opcoesDoc, accept: ACEITA_BINARIO, esperasMasc: esperasMascarado }));
  }

  /**
   * Baixa o texto que o PDPJ extraiu da peça (`hrefTexto`). Devolve { texto, bruto, html } ou null:
   *   texto = pronto para busca (sem marcação HTML, entidades decodificadas, sem byte nulo);
   *   bruto = como veio (muitas vezes HTML anunciado como text/plain); html = se o bruto é HTML.
   * O texto é auxiliar: o erro mascarado é repetido só com as `esperas` curtas.
   */
  function baixarTexto(href, numero, opcoesDoc = {}) {
    return emFila(async () => {
      const r = await baixar(href, numero, { ...opcoesDoc, accept: ACEITA_TEXTO, esperasMasc: esperas });
      if (!r) return null;
      const bruto = decodificador.decode(r.bytes);
      const texto = prepararTexto(bruto);
      if (!texto) return null;
      return { texto, bruto, html: pareceHtml(bruto) };
    });
  }

  /**
   * Sessão reaproveitável entre execuções: exporta só o Bearer, a validade e o tribunal (nada de senha nem cookies
   * do SSO). Quem chama é responsável por guardar isso protegido (ver node/sessao-salva.mjs, DPAPI).
   */
  function exportarSessao() {
    return valida() ? { token: sessao.token, expiraEm: sessao.expiraEm, tribunal: sessao.tribunal, api: C.api } : null;
  }
  /** Restaura uma sessão exportada. false se vencida (ou vence em menos de 1 min) ou de outra API. */
  function restaurarSessao(s) {
    if (!s || !s.token || !(s.expiraEm > Date.now() + 60000) || (s.api && s.api !== C.api)) return false;
    sessao = { token: s.token, expiraEm: s.expiraEm, potes: null, tribunal: s.tribunal };
    return true;
  }

  return { entrar, consultarProcesso, baixarArquivo, baixarTexto, estado, sair, exportarSessao, restaurarSessao };
}
