/**
 * pdpj-login — núcleo portátil (Node 20+, Deno, Bun, navegador com proxy): login no PJe/SSO do CNJ, consulta ao
 * PDPJ, download das peças e do texto extraído, e leitura dos payloads. Sem dependências.
 *
 * Gravação em disco, sessão salva (DPAPI) e rotas HTTP locais ficam em 'pdpj-login/node' (só Node).
 */
export { criarClientePdpj, ErroPdpj, MENSAGENS, PDPJ_PADRAO, PJE_TRIBUNAIS, UA, lerFormularioKc, limparDadosPessoais } from './cliente.mjs';
export { respostaMascarada, ehErroCodex, ehEnvelopeVazio, ehPaginaDeGateway } from './corpo-suspeito.mjs';
export { htmlParaTexto, pareceHtml, prepararTexto, decodificarEntidades } from './html-texto.mjs';
export {
  digitos, mascaraCnj, extrairNumeros, raizProcesso, uuidDe, dataDistribuicao, listarDocumentos, juntadasPorUuid,
  atribuirJuntadas, JANELA_ANEXO_MS, PERICIAL, NAO_PERICIAL, ehPericial, marcarPericiais, resumirPericia,
  COLUNAS_INDICE, montarIndice, slug, nomeBase, extensaoDe,
} from './documentos.mjs';
