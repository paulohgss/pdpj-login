/**
 * src/corpo-suspeito.mjs — erros do PDPJ que chegam MASCARADOS em HTTP 200.
 *
 * O portal devolve, com status 200 e corpo aparentemente normal, três coisas que NÃO são documento nem dado:
 *   - o aviso do Codex ("Codex indisponivel ao buscar stream binario… 401 Unauthorized"), ~117 bytes: TRANSITÓRIO;
 *   - o envelope 4xx do próprio PDPJ ({"code":404,"message":"Não foram encontrados registros"}): aquela versão do
 *     documento não existe, repetir não adianta: VAZIO;
 *   - a página de erro de gateway (nginx 502/503/504), às vezes em HTTP 200: TRANSITÓRIO.
 * Como o status é 200, só dá para detectar pelo conteúdo. As guardas de tamanho existem para não classificar como
 * erro um documento real que apenas CITE "404" ou "502" em prosa.
 *
 * União de `respostaMascarada` (pdpj-local.mjs do relatorio-juridico/tipagem-medica) com `classificarCorpoSuspeito`
 * e `classifyMaskedError` do Égide (_shared/pdpj-fetch.ts, packages/alfred-tools/src/pdpj-corpo-suspeito.ts).
 * Espelho em Python: python/pdpj_login/corpo_suspeito.py (os dois passam pelos mesmos vetores de teste).
 */

/** Aviso do Codex/gateway quando o backend recusa o stream (HTTP 200). */
export function ehErroCodex(texto) {
  const t = String(texto || '');
  if (!t) return false;
  const cab = t.slice(0, 200).toLowerCase();
  if (cab.includes('codex indispon')) return true;
  return t.length < 400 && cab.includes('401 unauthorized');
}

/** Envelope de "não encontrado" (ou outro 4xx) do PDPJ devolvido como 200. */
export function ehEnvelopeVazio(texto) {
  const t = String(texto || '');
  if (!t) return false;
  const cab = t.slice(0, 300);
  if (/não foram encontrados registros/i.test(cab)) return true;
  if (t.length >= 600) return false;
  return /"code"\s*:\s*404\b/.test(cab) || (/"code"\s*:\s*4\d\d\b/.test(cab) && /"message"\s*:/.test(cab));
}

/** Página de erro de gateway/proxy (nginx, CDN) mascarada em 200. */
export function ehPaginaDeGateway(texto) {
  const t = String(texto || '');
  if (!t || t.length > 1500) return false;
  const cab = t.slice(0, 600).toLowerCase();
  return /\b(502 bad gateway|503 service (temporarily )?unavailable|504 gateway time-?out|500 internal server error)\b/.test(cab)
    || /<(title|h1)>\s*5\d\d\b/.test(cab);
}

/**
 * Classifica um corpo recebido com HTTP 200.
 * @returns {'transitorio'|'vazio'|''} '' = conteúdo real (nada que se reconheça como envelope de erro).
 */
export function respostaMascarada(texto) {
  const t = String(texto || '').trim();
  if (!t) return '';
  if (ehErroCodex(t)) return 'transitorio';
  if (ehEnvelopeVazio(t)) return 'vazio';
  if (ehPaginaDeGateway(t)) return 'transitorio';
  return '';
}
