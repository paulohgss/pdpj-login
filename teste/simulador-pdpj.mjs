/**
 * teste/simulador-pdpj.mjs — imita o PJe de um tribunal, o SSO do CNJ (Keycloak) e a API do PDPJ para testar a
 * biblioteca sem credenciais reais. Usado pelos testes JS e, via teste/simulador-cli.mjs, pelos testes Python.
 * Reproduz o que o código do Égide documenta e o que se viu no real:
 *  - o PJe (servidor à parte, outra origem) manda o login.seam para o SSO com o client do tribunal;
 *  - o SSO só aceita CPF e senha quando o login vem do PJe; começando direto pelo Portal de Serviços
 *    (client portalexterno-frontend) ele recusa as mesmas credenciais;
 *  - tela de login (form kc-form-login com campos hidden obrigatórios) → tela do OTP (kc-form-totp) →
 *    302 de volta ao PJe com o code DO PJE (inútil para o PDPJ);
 *  - a "dança": com o cookie KEYCLOAK_IDENTITY, o SSO entrega um code do portal — uma vez por login e só
 *    até `janelaDanca` ms depois dele; fora disso, devolve a tela de login (sem code);
 *  - /token troca o code do portal (uso único) pelo Bearer;
 *  - API exige Bearer + Origin/Referer de navegador (sem eles: 403) e skiperrorinterceptor no endpoint ②;
 *  - um processo "em segredo de justiça" responde 403; a 1ª chamada ao endpoint ③ pode vir com o
 *    "erro mascarado" do Codex em HTTP 200 (opção mascararPrimeira);
 *  - peças: /documentos/{uuid}/binario (PDF) e /texto (HTML do editor, com entidades, anunciado como text/plain).
 * Opções a mais: mascararBinario (1º download volta mascarado), exigirDataDistribuicao (o Codex devolve o 401
 * mascarado se o Referer não tiver &dataDistribuicao=), binarioAusente (UUIDs cujo binário é o envelope 404 em 200),
 * autoSubmit (depois do login, uma página do Keycloak que só reenvia campos hidden), pjeForaDoAr (login.seam 503).
 * GET {base}/__reg devolve o registro de chamadas (para os testes Python).
 * Os payloads são os FICTÍCIOS de teste/fixtures/ (com CPF/OAB/login falsos, para provar que são removidos).
 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
export const CREDENCIAIS = { cpf: '00011122233', senha: 'senha-de-teste', otp: '123456' };
export const PROCESSO = '0201234-56.2025.8.06.0154';                 // fixtures tjce-*.json
export const SIGILOSO = '0000999-11.2025.8.06.0001';
export const PROCESSO_JEF = '0999999-11.2025.4.05.8100';             // fixtures jef-*.json (laudo juntado pelo perito)
export const PROCESSO_TRF5 = '0500123-45.2024.4.05.8102';            // fixtures trf5-*.json
export const ARQUIVOS = {
  [PROCESSO]: { query: 'tjce-query.json', path: 'tjce-path.json' },
  [PROCESSO_JEF]: { query: 'jef-query.json', path: 'jef-path.json' },
  [PROCESSO_TRF5]: { query: 'trf5-query.json', path: 'trf5-path.json' },
};
export const textoDoDocumento = uuid => `<p style="x">Texto do documento ${uuid}: concess&atilde;o do benef&iacute;cio</p><p>Segunda <b>li</b>nha</p>`;
const CLIENTE_PJE = 'pje-trf5-1g', CLIENTE_PORTAL = 'portalexterno-frontend';

const ouvir = srv => new Promise(r => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));
const fechar = srv => new Promise(r => { srv.closeAllConnections?.(); srv.close(r); });

export async function iniciarSimulador({ comOtp = true, mascararPrimeira = false, janelaDanca = 3000, recusarDanca = false, mascararBinario = false,
  exigirDataDistribuicao = false, binarioAusente = [], autoSubmit = false, pjeForaDoAr = false, processo = PROCESSO, arquivos = null } = {}) {
  const arqs = arquivos || ARQUIVOS[processo] || ARQUIVOS[PROCESSO];
  const fixtures = { query: readFileSync(path.join(DIR, arqs.query), 'utf8'), path: readFileSync(path.join(DIR, arqs.path), 'utf8') };
  const ausentes = new Set(binarioAusente);
  const sessoes = new Map(), identidades = new Map(), codigos = new Set(), tokens = new Set();
  const reg = { downloads: 0, textos: 0, logins: 0, chamadasPath: 0, cabecalhos: [], inicios: [], dancas: 0, retornosAoPje: 0, autoEnvios: 0 };
  let base = '', pje = '', n = 0;
  const cookies = req => Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map(c => c.split('=')));
  const html = (res, corpo, extra = {}) => res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...extra }).end(`<!doctype html><html><head><title>Entrar no PJe</title></head><body>${corpo}</body></html>`);
  const formLogin = (sid, erro = '') => `<form id="kc-form-login" action="/auth/realms/pje/login-actions/authenticate?session_code=${sid}&amp;execution=login&amp;tab_id=t1" method="post">
    <input type="hidden" name="pjeoffice-code" value="" /><input type="hidden" name="phrase" value="frase-${sid}" />
    <input id="username" name="username" type="text" /><input id="password" name="password" type="password" />${erro ? `<span id="input-error">${erro}</span>` : ''}</form>`;
  const formOtp = (sid, erro = '') => `<form id="kc-form-totp" action="/auth/realms/pje/login-actions/authenticate?session_code=${sid}&amp;execution=otp&amp;tab_id=t1" method="post">
    <input type="hidden" name="execution" value="otp-${sid}" /><input id="otp" name="otp" type="text" autocomplete="off" />${erro ? `<span id="input-error">${erro}</span>` : ''}</form>`;
  const corpo = req => new Promise(r => { let t = ''; req.on('data', d => t += d); req.on('end', () => r(new URLSearchParams(t))); });
  /** Login aceito: cria a identidade no SSO e devolve ao PJe com o code do PJe. */
  const concluir = (res, s) => {
    const id = `id${++n}`; identidades.set(id, { criada: Date.now(), dancou: false });
    return res.writeHead(302, { Location: `${s.redirect}?state=x&session_state=y&code=pje-${++n}`, 'Set-Cookie': `KEYCLOAK_IDENTITY=${id}; Path=/auth/realms/pje/` }).end();
  };
  /** Com autoSubmit, o Keycloak mostra antes uma página que só reenvia um campo hidden por JavaScript. */
  const concluirOuAutoEnviar = (res, sid, s) => (autoSubmit
    ? html(res, `<form id="kc-continuar" method="post" action="/auth/realms/pje/login-actions/continuar?session_code=${sid}"><input type="hidden" name="continuar" value="c-${sid}" /></form><script>document.forms[0].submit()</script>`)
    : concluir(res, s));

  // ---- PJe do tribunal (outra origem) ----
  const servidorPje = createServer((req, res) => {
    const u = new URL(req.url, pje);
    if (u.pathname !== '/pje/login.seam') return res.writeHead(404).end();
    if (pjeForaDoAr) return res.writeHead(503, { 'Content-Type': 'text/html' }).end('<title>503 Service Unavailable</title>');
    if (u.searchParams.get('code')) { reg.retornosAoPje++; return res.writeHead(302, { Location: '/pje/Painel/painel_usuario/advogado.seam', 'Set-Cookie': 'JSESSIONID=pje-logado; Path=/pje' }).end(); }
    const auth = new URL(`${base}/auth/realms/pje/protocol/openid-connect/auth`);
    auth.searchParams.set('client_id', CLIENTE_PJE); auth.searchParams.set('redirect_uri', `${pje}/pje/login.seam`);
    auth.searchParams.set('response_type', 'code'); auth.searchParams.set('scope', 'openid');
    return res.writeHead(302, { Location: auth.toString(), 'Set-Cookie': 'JSESSIONID=pje-anonimo; Path=/pje' }).end();
  });

  // ---- SSO + API ----
  const servidor = createServer(async (req, res) => {
    const u = new URL(req.url, base), portal = `${base}/portal`;
    if (u.pathname === '/__reg') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reg));
    if (u.pathname === '/auth/realms/pje/protocol/openid-connect/auth') {
      const cliente = u.searchParams.get('client_id'), redirect = u.searchParams.get('redirect_uri');
      if (!((cliente === CLIENTE_PORTAL && redirect === portal) || (cliente === CLIENTE_PJE && redirect === `${pje}/pje/login.seam`))) return res.writeHead(400).end('redirect_uri inválido');
      const ident = identidades.get(cookies(req).KEYCLOAK_IDENTITY);
      if (ident && cliente === CLIENTE_PORTAL) { // a dança
        if (!recusarDanca && !ident.dancou && Date.now() - ident.criada <= janelaDanca) {
          ident.dancou = true; reg.dancas++;
          const code = `code-${++n}`; codigos.add(code);
          return res.writeHead(302, { Location: `${portal}?state=x&session_state=y&code=${code}` }).end();
        }
      } else reg.inicios.push(cliente);
      const sid = `s${++n}`; sessoes.set(sid, { etapa: 'login', cliente, redirect });
      return html(res, formLogin(sid), { 'Set-Cookie': [`AUTH_SESSION_ID=${sid}; Path=/auth/realms/pje/; HttpOnly`, `KC_RESTART=x${n}; Path=/auth/realms/pje/`] });
    }
    if (u.pathname === '/auth/realms/pje/login-actions/authenticate' && req.method === 'POST') {
      const sid = u.searchParams.get('session_code'), s = sessoes.get(sid), b = await corpo(req);
      if (!s || cookies(req).AUTH_SESSION_ID !== sid) return html(res, '<p>Sessão expirada</p>');
      if (u.searchParams.get('execution') === 'login') {
        if (b.get('phrase') !== `frase-${sid}`) return html(res, formLogin(sid, 'Estado inválido'));
        // Começando pelo Portal de Serviços, o SSO não reconhece as credenciais do tribunal.
        if (s.cliente !== CLIENTE_PJE || b.get('username') !== CREDENCIAIS.cpf || b.get('password') !== CREDENCIAIS.senha) return html(res, formLogin(sid, 'Usuário ou senha inválidos.'));
        reg.logins++;
        if (!comOtp) return concluirOuAutoEnviar(res, sid, s);
        s.etapa = 'otp';
        return res.writeHead(302, { Location: `/auth/realms/pje/login-actions/required-action?session_code=${sid}&execution=otp` }).end();
      }
      if (u.searchParams.get('execution') === 'otp' && s.etapa === 'otp') {
        if (b.get('execution') !== `otp-${sid}` || b.get('otp') !== CREDENCIAIS.otp) return html(res, formOtp(sid, 'Código inválido.'));
        return concluirOuAutoEnviar(res, sid, s);
      }
      return html(res, '<p>Passo inesperado</p>');
    }
    if (u.pathname === '/auth/realms/pje/login-actions/continuar' && req.method === 'POST') {
      const sid = u.searchParams.get('session_code'), s = sessoes.get(sid), b = await corpo(req);
      if (!s || b.get('continuar') !== `c-${sid}`) return html(res, '<p>Passo inesperado</p>');
      reg.autoEnvios++;
      return concluir(res, s);
    }
    if (u.pathname === '/auth/realms/pje/login-actions/required-action') return html(res, formOtp(u.searchParams.get('session_code')));
    if (u.pathname === '/auth/realms/pje/protocol/openid-connect/token' && req.method === 'POST') {
      const b = await corpo(req), code = b.get('code');
      if (b.get('grant_type') !== 'authorization_code' || b.get('client_id') !== CLIENTE_PORTAL || b.get('redirect_uri') !== portal || !codigos.has(code)) {
        return res.writeHead(400, { 'Content-Type': 'application/json' }).end('{"error":"invalid_grant"}');
      }
      codigos.delete(code); const tok = `tok-${++n}`; tokens.add(tok);
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ access_token: tok, expires_in: 28800, token_type: 'Bearer' }));
    }
    // ---- API do PDPJ ----
    if (u.pathname.startsWith('/portal/api/v2/processos')) {
      const h = req.headers; reg.cabecalhos.push({ url: u.pathname + u.search, origin: h.origin, referer: h.referer, skip: h.skiperrorinterceptor, accept: h.accept });
      const tok = (h.authorization || '').replace(/^Bearer /, '');
      if (!tokens.has(tok) || h.origin !== portal || !String(h.referer || '').startsWith(portal) || !/Mozilla/.test(h['user-agent'] || '')) return res.writeHead(403).end('Forbidden');
      const digitos = s => String(s || '').replace(/\D/g, '');
      const doc = u.pathname.match(/\/documentos\/([^/]+)\/(binario|texto)$/);
      if (doc) {
        const mascarado = () => res.writeHead(200, { 'Content-Type': 'text/plain' }).end('Codex indisponivel ao buscar stream binario do documento: 401 Unauthorized: [no body]');
        if (exigirDataDistribuicao && !/[?&]dataDistribuicao=\d{14}/.test(h.referer || '')) return mascarado();
        if (doc[2] === 'texto') { reg.textos++; return res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(textoDoDocumento(doc[1])); }
        reg.downloads++;
        if (mascararBinario && reg.downloads === 1) return mascarado();
        if (ausentes.has(doc[1])) return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"code":404,"message":"Não foram encontrados registros"}');
        return res.writeHead(200, { 'Content-Type': 'application/pdf' }).end(Buffer.from(`%PDF-1.4\n% documento ficticio ${doc[1]}\n%%EOF\n`));
      }
      const pedido = u.pathname === '/portal/api/v2/processos' ? u.searchParams.get('numeroProcesso') : decodeURIComponent(u.pathname.split('/').pop());
      if (digitos(pedido) === digitos(SIGILOSO)) return res.writeHead(403).end('{"message":"Usuário sem permissão de acesso"}');
      if (digitos(pedido) !== digitos(processo)) return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"total":0,"content":[]}');
      if (u.pathname === '/portal/api/v2/processos') {
        if (h.skiperrorinterceptor !== 'true') return res.writeHead(403).end('Forbidden');
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end(fixtures.query);
      }
      reg.chamadasPath++;
      if (mascararPrimeira && reg.chamadasPath === 1) return res.writeHead(200, { 'Content-Type': 'text/plain' }).end('Codex indisponivel ao buscar stream binario do documento: 401 Unauthorized');
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(fixtures.path);
    }
    res.writeHead(404).end();
  });
  base = await ouvir(servidor); pje = await ouvir(servidorPje);
  return { base, sso: `${base}/auth/realms/pje`, api: `${base}/portal/api/v2`, portal: `${base}/portal`, pjeLogin: `${pje}/pje/login.seam`, reg,
    fechar: () => Promise.all([fechar(servidor), fechar(servidorPje)]) };
}
