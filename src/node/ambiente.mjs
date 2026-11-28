/**
 * src/node/ambiente.mjs — cria o cliente lendo as variáveis PDPJ_* (usadas nos testes, para apontar para o
 * simulador; em produção nenhuma precisa existir).
 *   PDPJ_SSO, PDPJ_API, PDPJ_PORTAL   trocam os endereços do CNJ
 *   PDPJ_PJE_LOGIN                    troca o endereço de login de TODOS os tribunais da lista
 *   PDPJ_ESPERAS                      ex.: "0,0" (ms entre tentativas; vale também para o erro mascarado)
 */
import { criarClientePdpj, PJE_TRIBUNAIS } from '../cliente.mjs';

export function clienteDoAmbiente(opcoes = {}, env = process.env) {
  const esperas = env.PDPJ_ESPERAS ? env.PDPJ_ESPERAS.split(',').map(Number) : null;
  const tribunais = opcoes.tribunais || PJE_TRIBUNAIS;
  return criarClientePdpj({
    ...(env.PDPJ_SSO ? { sso: env.PDPJ_SSO } : {}),
    ...(env.PDPJ_API ? { api: env.PDPJ_API } : {}),
    ...(env.PDPJ_PORTAL ? { portal: env.PDPJ_PORTAL } : {}),
    ...(esperas ? { esperas, esperasMascarado: esperas } : {}),
    ...opcoes,
    tribunais: env.PDPJ_PJE_LOGIN ? tribunais.map(t => ({ ...t, login: env.PDPJ_PJE_LOGIN })) : tribunais,
  });
}
