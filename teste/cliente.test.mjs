/**
 * teste/cliente.test.mjs — login, dança, consultas e downloads (src/cliente.mjs) contra o simulador de PJe + SSO +
 * API em teste/simulador-pdpj.mjs. Nenhuma credencial real.
 * Origem: teste/pdpj-local.test.mjs do relatorio-juridico, com os casos novos (auto-submit, PJe fora do ar,
 * Referer com dataDistribuicao, texto em HTML, href fora da API).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarClientePdpj } from '../src/index.mjs';
import { iniciarSimulador, CREDENCIAIS, PROCESSO, SIGILOSO } from './simulador-pdpj.mjs';

const TRIBUNAIS = sim => [{ id: 'trf5-1g', nome: 'TRF5 – 1º grau', login: sim.pjeLogin }, { id: 'trf5-2g', nome: 'TRF5 – 2º grau', login: sim.pjeLogin }];
const cliente = (sim, extra = {}) => criarClientePdpj({ sso: sim.sso, api: sim.api, portal: sim.portal, tribunais: TRIBUNAIS(sim), esperas: [0, 0], esperasMascarado: [0, 0], ...extra });
const falhaCom = async (p, codigo) => { await assert.rejects(p, e => { assert.equal(e.codigo, codigo); return true; }); };
const comSimulador = (opcoes, fn) => async () => { const sim = await iniciarSimulador(opcoes); try { await fn(sim); } finally { await sim.fechar(); } };
const HREF = '/processos/02012345620258060154/documentos/b0000000-0000-4000-8000-000000000001';

test('login pelo PJe com CPF, senha e OTP, dança para o PDPJ; a consulta traz os dois endpoints sem dados pessoais', comSimulador({}, async sim => {
  const c = cliente(sim);
  assert.equal(c.estado().conectado, false);
  assert.deepEqual(c.estado().tribunais.map(t => t.id), ['trf5-1g', 'trf5-2g']);
  assert.equal(c.estado().padrao, 'trf5-1g');
  const e = await c.entrar({ cpf: '000.111.222-33', senha: CREDENCIAIS.senha, otp: '123 456' });
  assert.equal(e.conectado, true);
  assert.deepEqual(e.tribunal, { id: 'trf5-1g', nome: 'TRF5 – 1º grau' }, 'sem escolha, entra pelo padrão');
  assert.deepEqual(sim.reg.inicios, ['pje-trf5-1g'], 'o login começa pelo PJe, não pelo portal');
  assert.equal(sim.reg.dancas, 1, 'uma dança, logo após o login');
  assert.equal(sim.reg.retornosAoPje, 0, 'não perde a janela da dança seguindo o PJe');
  assert.ok(new Date(e.expiraEm) - Date.now() > 7 * 3600e3, 'token de ~8 h');
  const r = await c.consultarProcesso(PROCESSO);
  assert.ok(r.query && r.path);
  const txt = JSON.stringify(r);
  for (const pii of ['12345678909', '9876543210', '11111111111', '29979036000140', '"login"', '"oab"', 'documentosPrincipais']) assert.ok(!txt.includes(pii), `não pode conter ${pii}`);
  const q = sim.reg.cabecalhos.find(h => h.url.includes('numeroProcesso')), p = sim.reg.cabecalhos.find(h => h.url.includes('/processos/'));
  assert.equal(q.skip, 'true'); assert.equal(q.referer, `${sim.portal}/home`);
  assert.equal(p.referer, `${sim.portal}/consulta/autosdigitais?processo=02012345620258060154`);
}));

test('mensagens certas para senha errada, OTP errado, OTP ausente e CPF inválido', comSimulador({}, async sim => {
  const c = cliente(sim);
  await falhaCom(c.entrar({ cpf: CREDENCIAIS.cpf, senha: 'errada', otp: CREDENCIAIS.otp }), 'credenciais');
  await falhaCom(c.entrar({ cpf: CREDENCIAIS.cpf, senha: CREDENCIAIS.senha, otp: '000000' }), 'otp_invalido');
  await falhaCom(c.entrar({ cpf: CREDENCIAIS.cpf, senha: CREDENCIAIS.senha }), 'otp_necessario');
  await falhaCom(c.entrar({ cpf: '123', senha: 'x' }), 'cpf_invalido');
  assert.equal(c.estado().conectado, false);
}));

test('login sem OTP também funciona (quando o SSO não pede)', comSimulador({ comOtp: false }, async sim => {
  assert.equal((await cliente(sim).entrar({ cpf: CREDENCIAIS.cpf, senha: CREDENCIAIS.senha })).conectado, true);
}));

test('página do Keycloak que só reenvia campos hidden (auto-submit) é seguida', comSimulador({ autoSubmit: true }, async sim => {
  assert.equal((await cliente(sim).entrar(CREDENCIAIS)).conectado, true);
  assert.equal(sim.reg.autoEnvios, 1);
  assert.equal(sim.reg.dancas, 1);
}));

test('PJe fora do ar: erro próprio, não "tela inesperada"', comSimulador({ pjeForaDoAr: true }, async sim => {
  await falhaCom(cliente(sim).entrar(CREDENCIAIS), 'pje_indisponivel');
}));

test('consulta: sem sessão, número inválido, segredo de justiça (sem derrubar a sessão), não encontrado, erro mascarado', comSimulador({ mascararPrimeira: true }, async sim => {
  const c = cliente(sim);
  await falhaCom(c.consultarProcesso(PROCESSO), 'sem_sessao');
  await c.entrar(CREDENCIAIS);
  await falhaCom(c.consultarProcesso('123'), 'numero_invalido');
  await falhaCom(c.consultarProcesso(SIGILOSO), 'sem_acesso');
  assert.equal(c.estado().conectado, true, '403 de processo não derruba a sessão (lição #2189 do Égide)');
  await falhaCom(c.consultarProcesso('0000001-00.2020.8.06.0001'), 'nao_encontrado');
  const r = await c.consultarProcesso(PROCESSO);
  assert.ok(r.path, 'refaz a chamada depois do "Codex indisponível" em HTTP 200');
  assert.equal(sim.reg.chamadasPath, 2);
  c.sair(); assert.equal(c.estado().conectado, false);
}));

test('entra pelo PJe escolhido; tribunal desconhecido é recusado antes de qualquer rede', comSimulador({}, async sim => {
  const c = cliente(sim);
  assert.equal((await c.entrar({ ...CREDENCIAIS, tribunal: 'trf5-2g' })).tribunal.nome, 'TRF5 – 2º grau');
  await falhaCom(c.entrar({ ...CREDENCIAIS, tribunal: 'tjxx' }), 'tribunal_invalido');
}));

test('regressão: começar direto pelo Portal de Serviços é recusado pelo SSO; pelo PJe funciona', comSimulador({}, async sim => {
  const portal = new URL(`${sim.sso}/protocol/openid-connect/auth`);
  for (const [k, v] of Object.entries({ client_id: 'portalexterno-frontend', redirect_uri: sim.portal, response_type: 'code', scope: 'openid profile email' })) portal.searchParams.set(k, v);
  const direto = criarClientePdpj({ sso: sim.sso, api: sim.api, portal: sim.portal, tribunais: [{ id: 'x', nome: 'portal', login: portal.toString() }], esperas: [0, 0] });
  await falhaCom(direto.entrar(CREDENCIAIS), 'credenciais');
  assert.equal((await cliente(sim).entrar(CREDENCIAIS)).conectado, true);
}));

test('dança recusada pelo SSO: mensagem própria, sem conectar (não é "senha errada")', comSimulador({ recusarDanca: true }, async sim => {
  const c = cliente(sim);
  await falhaCom(c.entrar(CREDENCIAIS), 'danca_recusada');
  assert.equal(c.estado().conectado, false);
  assert.equal(sim.reg.logins, 1, 'o login em si foi aceito');
}));

test('binário: Referer com dataDistribuicao (o Codex exige) e Accept de PDF', comSimulador({ exigirDataDistribuicao: true }, async sim => {
  const c = cliente(sim);
  await c.entrar(CREDENCIAIS);
  await falhaCom(c.baixarArquivo(`${HREF}/binario`, PROCESSO), 'indisponivel');   // sem a data: 401 mascarado até desistir
  const arq = await c.baixarArquivo(`${HREF}/binario`, PROCESSO, { dataDistribuicao: '2025-02-10T09:12:44.120' });
  assert.ok(arq && new TextDecoder().decode(arq.bytes).startsWith('%PDF'));
  const h = sim.reg.cabecalhos.at(-1);
  assert.equal(h.referer, `${sim.portal}/consulta/autosdigitais?processo=02012345620258060154&dataDistribuicao=20250210091244`);
  assert.match(h.accept, /^application\/pdf/);
}));

test('binário: erro mascarado do Codex é repetido; envelope 404 em HTTP 200 vira null', comSimulador({ mascararBinario: true, binarioAusente: ['b0000000-0000-4000-8000-000000000002'] }, async sim => {
  const c = cliente(sim);
  await c.entrar(CREDENCIAIS);
  assert.ok(await c.baixarArquivo(`${HREF}/binario`, PROCESSO));
  assert.equal(sim.reg.downloads, 2, 'repetiu depois do erro mascarado');
  assert.equal(await c.baixarArquivo('/processos/02012345620258060154/documentos/b0000000-0000-4000-8000-000000000002/binario', PROCESSO), null);
}));

test('texto: vem limpo (sem HTML, com acentos) e o bruto é preservado', comSimulador({}, async sim => {
  const c = cliente(sim);
  await c.entrar(CREDENCIAIS);
  const t = await c.baixarTexto(`${HREF}/texto`, PROCESSO);
  assert.equal(t.html, true);
  assert.equal(t.texto, 'Texto do documento b0000000-0000-4000-8000-000000000001: concessão do benefício\nSegunda linha');
  assert.match(t.bruto, /concess&atilde;o/);
}));

test('o Bearer nunca vai para fora da API do PDPJ', comSimulador({}, async sim => {
  const vistos = [];
  const c = cliente(sim, { fetch: (url, o) => { vistos.push(String(url)); return fetch(url, o); } });
  await c.entrar(CREDENCIAIS);
  await falhaCom(c.baixarArquivo('https://exemplo.invalid/documentos/x/binario', PROCESSO), 'resposta_invalida');
  await falhaCom(c.baixarTexto('', PROCESSO), 'resposta_invalida');
  assert.ok(!vistos.some(u => u.includes('exemplo.invalid')));
}));

test('exportar e restaurar a sessão (só Bearer, validade, tribunal e API)', comSimulador({}, async sim => {
  const a = cliente(sim);
  await a.entrar(CREDENCIAIS);
  const s = a.exportarSessao();
  assert.deepEqual(Object.keys(s).sort(), ['api', 'expiraEm', 'token', 'tribunal']);
  const b = cliente(sim);
  assert.equal(b.restaurarSessao(s), true);
  assert.ok((await b.consultarProcesso(PROCESSO)).path);
  assert.equal(b.restaurarSessao({ ...s, expiraEm: Date.now() + 1000 }), false, 'vencendo: recusa');
  assert.equal(b.restaurarSessao({ ...s, api: 'https://outra/api' }), false, 'de outra API: recusa');
}));
