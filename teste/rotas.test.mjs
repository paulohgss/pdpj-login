/**
 * teste/rotas.test.mjs — rotas HTTP locais (src/node/rotas-http.mjs): código secreto, Host, login e consulta.
 * Origem: o teste do servidor local em teste/pdpj-local.test.mjs do relatorio-juridico.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { criarClientePdpj } from '../src/index.mjs';
import { criarRotasPdpj, injetarToken } from '../src/node/index.mjs';
import { iniciarSimulador, CREDENCIAIS, PROCESSO, SIGILOSO } from './simulador-pdpj.mjs';

test('rotas locais: exigem o código secreto e o Host local; atendem login, consulta e texto; nunca logam CPF/senha', async () => {
  const sim = await iniciarSimulador();
  const cliente = criarClientePdpj({ sso: sim.sso, api: sim.api, portal: sim.portal, esperas: [0, 0], esperasMascarado: [0, 0],
    tribunais: [{ id: 'trf5-1g', nome: 'TRF5 – 1º grau', login: sim.pjeLogin }] });
  const token = randomBytes(24).toString('hex');
  let log = '';
  const srv = createServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const porta = srv.address().port;
  const rotas = criarRotasPdpj({ cliente, token, porta, log: l => { log += l + '\n'; } });
  srv.on('request', async (req, res) => { if (!(await rotas(req, res))) res.writeHead(200).end(injetarToken('<html><head></head></html>', token)); });
  try {
    const base = `http://127.0.0.1:${porta}`;
    const pagina = await (await fetch(`${base}/`)).text();
    assert.equal((pagina.match(/<meta name="pdpj-local" content="([0-9a-f]+)">/) || [])[1], token);
    const api = (rota, corpo, cab = { 'X-Pdpj-Token': token }) => fetch(`${base}/api/pdpj/${rota}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...cab }, body: JSON.stringify(corpo || {}) });
    assert.equal((await api('estado', {}, {})).status, 403, 'sem o código: recusado');
    assert.equal((await api('estado', {}, { 'X-Pdpj-Token': 'outro' })).status, 403);
    assert.equal((await fetch(`${base}/api/pdpj/estado`, { method: 'GET' })).status, 405);
    assert.equal((await (await api('estado', {}, { 'X-Gerador-Token': token })).json()).conectado, false, 'nome antigo do cabeçalho ainda vale');
    assert.equal((await (await api('entrar', CREDENCIAIS)).json()).ok, true);
    const r = await (await api('consultar', { numero: PROCESSO })).json();
    assert.equal(r.ok, true); assert.ok(r.query && r.path);
    const t = await (await api('texto', { numero: PROCESSO, href: '/processos/02012345620258060154/documentos/b0000000-0000-4000-8000-000000000001/texto' })).json();
    assert.match(t.texto, /concessão do benefício/);
    const errado = await (await api('consultar', { numero: SIGILOSO })).json();
    assert.equal(errado.ok, false); assert.equal(errado.erro.codigo, 'sem_acesso'); assert.match(errado.erro.mensagem, /segredo de justiça/);
    assert.ok(!log.includes(CREDENCIAIS.senha) && !log.includes(CREDENCIAIS.cpf), 'senha e CPF nunca vão para o log');
  } finally { srv.closeAllConnections(); await new Promise(r => srv.close(r)); await sim.fechar(); }
});
