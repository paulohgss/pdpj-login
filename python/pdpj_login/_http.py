"""
Transporte HTTP mínimo, só com a biblioteca padrão (http.client), SEM seguir redirecionamentos — o login precisa ver
cada 302 para decidir a hora da dança.

Quem usa a biblioteca pode trocar o transporte (ex.: o IusPrev, que chama o curl.exe do Windows por causa do TLS do
INSS): basta uma função com a mesma assinatura de `transporte_padrao` que devolva uma `Resposta`.
"""

from __future__ import annotations

import http.client
import json
import ssl
from typing import Callable, Dict, List, Optional, Tuple
from urllib.parse import urlsplit


class Resposta:
    """Resposta HTTP: status, cabeçalhos (lista, para preservar vários Set-Cookie) e corpo em bytes."""

    def __init__(self, status: int, cabecalhos: List[Tuple[str, str]], corpo: bytes):
        self.status = status
        self.cabecalhos = cabecalhos
        self.corpo = corpo

    @property
    def ok(self) -> bool:
        return 200 <= self.status < 300

    def cabecalho(self, nome: str) -> Optional[str]:
        nome = nome.lower()
        for k, v in self.cabecalhos:
            if k.lower() == nome:
                return v
        return None

    def todos(self, nome: str) -> List[str]:
        nome = nome.lower()
        return [v for k, v in self.cabecalhos if k.lower() == nome]

    def texto(self) -> str:
        return self.corpo.decode("utf-8", errors="replace")

    def json(self):
        return json.loads(self.texto())


Transporte = Callable[[str, str, Dict[str, str], Optional[bytes], float], Resposta]

_CONTEXTO_TLS = None


def _contexto() -> ssl.SSLContext:
    global _CONTEXTO_TLS
    if _CONTEXTO_TLS is None:
        _CONTEXTO_TLS = ssl.create_default_context()
    return _CONTEXTO_TLS


def transporte_padrao(metodo: str, url: str, cabecalhos: Dict[str, str], corpo: Optional[bytes], timeout: float) -> Resposta:
    """Uma requisição, sem seguir redirecionamento. Erro de rede/timeout: lança OSError (o cliente traduz em 'rede')."""
    p = urlsplit(url)
    caminho = (p.path or "/") + (f"?{p.query}" if p.query else "")
    if p.scheme == "https":
        conexao = http.client.HTTPSConnection(p.hostname, p.port or 443, timeout=timeout, context=_contexto())
    elif p.scheme == "http":
        conexao = http.client.HTTPConnection(p.hostname, p.port or 80, timeout=timeout)
    else:
        raise OSError(f"esquema não suportado: {p.scheme}")
    try:
        cab = {k: v for k, v in cabecalhos.items() if v is not None and v != ""}
        conexao.request(metodo, caminho, body=corpo, headers=cab)
        r = conexao.getresponse()
        dados = r.read()
        return Resposta(r.status, list(r.getheaders()), dados)
    except (http.client.HTTPException, ssl.SSLError) as e:
        raise OSError(str(e)) from e
    finally:
        conexao.close()
