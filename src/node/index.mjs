/**
 * pdpj-login/node — o que só roda no Node: autos em disco, sessão salva com DPAPI e rotas HTTP locais.
 * Reexporta também o núcleo, para quem quer um import só.
 */
export * from '../index.mjs';
export { baixarAutos, clienteOffline, reindexar, gravarIndice, paraCsv } from './autos.mjs';
export { criarArmazemSessao, PASTA_PADRAO } from './sessao-salva.mjs';
export { criarRotasPdpj, injetarToken } from './rotas-http.mjs';
export { clienteDoAmbiente } from './ambiente.mjs';
