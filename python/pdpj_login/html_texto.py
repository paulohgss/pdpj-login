"""
HTML → texto para o texto que o PDPJ extrai das peças (hrefTexto). Espelho de src/html-texto.mjs (ver as decisões lá).
"""

from __future__ import annotations

import re
from typing import Optional

ENTIDADES = {
    "amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'", "nbsp": " ",
    "aacute": "á", "eacute": "é", "iacute": "í", "oacute": "ó", "uacute": "ú",
    "Aacute": "Á", "Eacute": "É", "Iacute": "Í", "Oacute": "Ó", "Uacute": "Ú",
    "agrave": "à", "egrave": "è", "igrave": "ì", "ograve": "ò", "ugrave": "ù",
    "Agrave": "À", "Egrave": "È", "Igrave": "Ì", "Ograve": "Ò", "Ugrave": "Ù",
    "acirc": "â", "ecirc": "ê", "icirc": "î", "ocirc": "ô", "ucirc": "û",
    "Acirc": "Â", "Ecirc": "Ê", "Icirc": "Î", "Ocirc": "Ô", "Ucirc": "Û",
    "atilde": "ã", "otilde": "õ", "Atilde": "Ã", "Otilde": "Õ",
    "auml": "ä", "euml": "ë", "iuml": "ï", "ouml": "ö", "uuml": "ü",
    "Auml": "Ä", "Euml": "Ë", "Iuml": "Ï", "Ouml": "Ö", "Uuml": "Ü",
    "ccedil": "ç", "Ccedil": "Ç",
    "ordf": "ª", "ordm": "º", "deg": "°", "micro": "µ", "sect": "§",
    "mdash": "—", "ndash": "–", "hellip": "…",
    "laquo": "«", "raquo": "»", "lsquo": "‘", "rsquo": "’", "ldquo": "“", "rdquo": "”",
    "copy": "©", "reg": "®", "trade": "™", "euro": "€", "pound": "£", "yen": "¥",
}


def _do_codigo(cp: int) -> str:
    try:
        return chr(cp) if 0 < cp <= 0x10FFFF else ""
    except (ValueError, OverflowError):
        return ""


def decodificar_entidades(s: str) -> str:
    s = re.sub(r"&#x([0-9a-fA-F]+);", lambda m: _do_codigo(int(m.group(1), 16)), str(s or ""))
    s = re.sub(r"&#(\d+);", lambda m: _do_codigo(int(m.group(1))), s)
    return re.sub(r"&([a-zA-Z]+);", lambda m: ENTIDADES.get(m.group(1), m.group(0)), s)


def html_para_texto(html: str) -> str:
    t = str(html or "")
    t = re.sub(r"<!--.*?-->", " ", t, flags=re.S)
    t = re.sub(r"<(script|style)\b.*?</\1>", " ", t, flags=re.S | re.I | re.A)
    t = re.sub(r"</(p|div|tr|li|h[1-6])\s*>", "\n", t, flags=re.I)
    t = re.sub(r"<br\s*/?>", "\n", t, flags=re.I)
    t = re.sub(r"</(td|th)\s*>", " ", t, flags=re.I)
    t = re.sub(r"<[^>]+>", "", t)
    t = decodificar_entidades(t)
    t = re.sub(r"[ \t\f\v]+", " ", t)
    t = re.sub(r" *\n *", "\n", t)
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip()


_TAG_HTML = re.compile(
    r"</?(html|head|body|div|p|span|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|dl|dt|dd|a|b|i|u|em|strong|font|br|hr|img|"
    r"h[1-6]|pre|blockquote|section|article|header|footer|nav|figure|figcaption|caption|sup|sub|center|style|meta|link)\b[^<>]*>",
    re.I | re.A,
)
_ENTIDADE_HTML = re.compile(r"&(#\d+|#x[0-9a-f]+|[a-z]{2,8});", re.I | re.A)


def parece_html(texto: str) -> bool:
    amostra = str(texto or "")[:512].lstrip()
    if not amostra:
        return False
    minusc = amostra.lower()
    if minusc.startswith("<!doctype html") or minusc.startswith("<html"):
        return True
    return bool(_TAG_HTML.search(amostra) or _ENTIDADE_HTML.search(amostra))


def preparar_texto(bruto) -> Optional[str]:
    """Texto pronto para gravar/indexar: sem byte nulo e, se for HTML, convertido. None se não sobrar nada."""
    if bruto is None:
        return None
    sem_nulos = str(bruto).replace("\x00", "")
    texto = html_para_texto(sem_nulos) if parece_html(sem_nulos) else sem_nulos.strip()
    return texto or None
