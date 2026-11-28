/**
 * src/html-texto.mjs — HTML → texto, para o texto que o PDPJ extrai das peças (hrefTexto).
 *
 * O `/texto` do PDPJ entrega, na maioria das vezes, HTML anunciado como text/plain (peças do editor do PJe), com
 * entidades acentuadas (&atilde; &ccedil;…) e às vezes o byte nulo. Gravar isso cru corrompe a busca em silêncio:
 * no Égide, 407 de 1.075 documentos text/html tinham entidade literal no texto (medido em 19/08/2026).
 *
 * Porte de _shared/html-text.ts e de looksLikeHtml (_shared/storage/file-name.ts) do Égide, com as mesmas decisões:
 *  1. tag inline sai SEM espaço (PENS<B>Ã</B>O não pode virar "PENS Ã O");
 *  2. fechamento de bloco vira quebra de linha; célula de tabela vira espaço;
 *  3. as entidades são decodificadas DEPOIS de remover as tags (&lt;script&gt; é texto, não marcação).
 * Espelho em Python: python/pdpj_login/html_texto.py.
 */

const ENTIDADES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú',
  agrave: 'à', egrave: 'è', igrave: 'ì', ograve: 'ò', ugrave: 'ù',
  Agrave: 'À', Egrave: 'È', Igrave: 'Ì', Ograve: 'Ò', Ugrave: 'Ù',
  acirc: 'â', ecirc: 'ê', icirc: 'î', ocirc: 'ô', ucirc: 'û',
  Acirc: 'Â', Ecirc: 'Ê', Icirc: 'Î', Ocirc: 'Ô', Ucirc: 'Û',
  atilde: 'ã', otilde: 'õ', Atilde: 'Ã', Otilde: 'Õ',
  auml: 'ä', euml: 'ë', iuml: 'ï', ouml: 'ö', uuml: 'ü',
  Auml: 'Ä', Euml: 'Ë', Iuml: 'Ï', Ouml: 'Ö', Uuml: 'Ü',
  ccedil: 'ç', Ccedil: 'Ç',
  ordf: 'ª', ordm: 'º', deg: '°', micro: 'µ', sect: '§',
  mdash: '—', ndash: '–', hellip: '…',
  laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', yen: '¥',
};

const doCodigo = cp => { try { return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''; } catch { return ''; } };

/** Entidades numéricas (&#123; &#xAB;) e nomeadas. Nomeada desconhecida fica como está ("João & Maria" não some). */
export function decodificarEntidades(s) {
  return String(s || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => doCodigo(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => doCodigo(parseInt(d, 10)))
    .replace(/&([a-zA-Z]+);/g, (m, nome) => ENTIDADES[nome] ?? m);
}

/** HTML → texto plano (ver as três decisões no topo do arquivo). */
export function htmlParaTexto(html) {
  let t = String(html || '');
  t = t.replace(/<!--[\s\S]*?-->/g, ' ');
  t = t.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ');
  t = t.replace(/<\/(p|div|tr|li|h[1-6])\s*>/gi, '\n');
  t = t.replace(/<br\s*\/?>/gi, '\n');
  t = t.replace(/<\/(td|th)\s*>/gi, ' ');
  t = t.replace(/<[^>]+>/g, '');
  return decodificarEntidades(t)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Tag HTML conhecida que FECHA com ">" (prosa como "a<b e x<y" não casa) e sem espaço depois de "<".
const TAG_HTML = /<\/?(html|head|body|div|p|span|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|dl|dt|dd|a|b|i|u|em|strong|font|br|hr|img|h[1-6]|pre|blockquote|section|article|header|footer|nav|figure|figcaption|caption|sup|sub|center|style|meta|link)\b[^<>]*>/i;
const ENTIDADE_HTML = /&(#\d+|#x[0-9a-f]+|[a-z]{2,8});/i;

/** O texto parece HTML? (o /texto do PDPJ é quase sempre HTML anunciado como text/plain). Olha os 512 primeiros. */
export function pareceHtml(texto) {
  const amostra = String(texto || '').slice(0, 512).trimStart();
  if (!amostra) return false;
  const min = amostra.toLowerCase();
  if (min.startsWith('<!doctype html') || min.startsWith('<html')) return true;
  return TAG_HTML.test(amostra) || ENTIDADE_HTML.test(amostra);
}

/** Texto do PDPJ pronto para gravar/indexar: sem byte nulo e, se for HTML, convertido. null se não sobrar nada. */
export function prepararTexto(bruto) {
  if (bruto == null) return null;
  const semNulos = String(bruto).replaceAll('\u0000', '');
  const texto = pareceHtml(semNulos) ? htmlParaTexto(semNulos) : semNulos.trim();
  return texto.length ? texto : null;
}
