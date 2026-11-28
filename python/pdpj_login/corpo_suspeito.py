"""
Erros do PDPJ que chegam MASCARADOS em HTTP 200 (Codex indisponível, envelope 404, página de gateway).
Espelho de src/corpo-suspeito.mjs — os dois passam pelos mesmos vetores (teste/vetores.json).
"""

from __future__ import annotations

import re

_NAO_ENCONTRADOS = re.compile(r"não foram encontrados registros", re.I)
_CODE_404 = re.compile(r'"code"\s*:\s*404\b', re.A)
_CODE_4XX = re.compile(r'"code"\s*:\s*4\d\d\b', re.A)
_MESSAGE = re.compile(r'"message"\s*:', re.A)
_GATEWAY = re.compile(r"\b(502 bad gateway|503 service (temporarily )?unavailable|504 gateway time-?out|500 internal server error)\b", re.A)
_TITULO_5XX = re.compile(r"<(title|h1)>\s*5\d\d\b", re.A)


def eh_erro_codex(texto: str) -> bool:
    t = str(texto or "")
    if not t:
        return False
    cab = t[:200].lower()
    if "codex indispon" in cab:
        return True
    return len(t) < 400 and "401 unauthorized" in cab


def eh_envelope_vazio(texto: str) -> bool:
    t = str(texto or "")
    if not t:
        return False
    cab = t[:300]
    if _NAO_ENCONTRADOS.search(cab):
        return True
    if len(t) >= 600:
        return False
    return bool(_CODE_404.search(cab) or (_CODE_4XX.search(cab) and _MESSAGE.search(cab)))


def eh_pagina_de_gateway(texto: str) -> bool:
    t = str(texto or "")
    if not t or len(t) > 1500:
        return False
    cab = t[:600].lower()
    return bool(_GATEWAY.search(cab) or _TITULO_5XX.search(cab))


def resposta_mascarada(texto) -> str:
    """'transitorio' | 'vazio' | '' ('' = conteúdo real)."""
    t = str(texto or "").strip()
    if not t:
        return ""
    if eh_erro_codex(t):
        return "transitorio"
    if eh_envelope_vazio(t):
        return "vazio"
    if eh_pagina_de_gateway(t):
        return "transitorio"
    return ""
