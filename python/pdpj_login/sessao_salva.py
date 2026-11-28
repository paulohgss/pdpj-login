"""
Sessão do PDPJ salva entre execuções — espelho de src/node/sessao-salva.mjs, no MESMO arquivo e formato:
%LOCALAPPDATA%\\pdpj-login\\pdpj-sessao.dat = base64 do blob da DPAPI (escopo do usuário atual) com o JSON
{token, expiraEm (ms), tribunal, api}. Um login feito pelo Python vale para as ferramentas JS e vice-versa.

A DPAPI é chamada direto (ctypes → crypt32), sem PowerShell. A senha NUNCA é gravada. Fora do Windows, nada é
gravado (a sessão vale só enquanto o processo estiver vivo).
"""

from __future__ import annotations

import base64
import json
import os
import sys
import time
from typing import Optional

WINDOWS = sys.platform == "win32"


def pasta_padrao() -> str:
    return os.environ.get("PDPJ_SESSAO_DIR") or os.path.join(
        os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Local"), "pdpj-login")


if WINDOWS:
    import ctypes
    from ctypes import wintypes

    class _Blob(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    _crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    _kernel32.LocalFree.restype = ctypes.c_void_p
    _CRYPTPROTECT_UI_FORBIDDEN = 0x1

    def _dpapi(dados: bytes, proteger: bool) -> bytes:
        buf = ctypes.create_string_buffer(dados, len(dados))
        entrada = _Blob(len(dados), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
        saida = _Blob()
        fn = _crypt32.CryptProtectData if proteger else _crypt32.CryptUnprotectData
        # CryptProtectData e CryptUnprotectData têm a mesma assinatura (descrição/entropia/reservado/prompt = NULL)
        if not fn(ctypes.byref(entrada), None, None, None, None, _CRYPTPROTECT_UI_FORBIDDEN, ctypes.byref(saida)):
            raise OSError(ctypes.get_last_error(), "falha na DPAPI")
        try:
            return ctypes.string_at(saida.pbData, saida.cbData)
        finally:
            _kernel32.LocalFree(saida.pbData)

    def proteger(texto: str) -> str:
        return base64.b64encode(_dpapi(texto.encode("utf-8"), True)).decode("ascii")

    def abrir(conteudo: str) -> str:
        return _dpapi(base64.b64decode(conteudo.strip()), False).decode("utf-8")


class ArmazemSessao:
    """salvar / carregar / apagar a sessão exportada; ultimo_processo / marcar_processo para o intervalo entre processos."""

    def __init__(self, pasta: Optional[str] = None, arquivo: str = "pdpj-sessao.dat", margem_ms: int = 5 * 60000, windows: bool = WINDOWS):
        self.pasta = pasta or pasta_padrao()
        self.arquivo = os.path.join(self.pasta, arquivo)
        self._ultimo = os.path.join(self.pasta, "ultimo-processo.txt")
        self.margem_ms = margem_ms
        self.windows = windows and WINDOWS

    def salvar(self, sessao: Optional[dict]) -> bool:
        if not self.windows or not sessao:
            return False
        try:
            os.makedirs(self.pasta, exist_ok=True)
            with open(self.arquivo, "w", encoding="ascii") as f:
                f.write(proteger(json.dumps(sessao, ensure_ascii=False)))
            return True
        except OSError:
            return False

    def carregar(self) -> Optional[dict]:
        if not self.windows or not os.path.exists(self.arquivo):
            return None
        try:
            with open(self.arquivo, encoding="utf-8") as f:
                s = json.loads(abrir(f.read()))
            if not (s.get("expiraEm", 0) > time.time() * 1000 + self.margem_ms):
                self.apagar()
                return None
            return s
        except (OSError, ValueError):
            self.apagar()
            return None

    def apagar(self) -> None:
        try:
            os.remove(self.arquivo)
        except OSError:
            pass

    def ultimo_processo(self) -> int:
        try:
            with open(self._ultimo, encoding="utf-8") as f:
                return int(float(f.read().strip() or 0))
        except (OSError, ValueError):
            return 0

    def marcar_processo(self, quando: Optional[int] = None) -> None:
        try:
            os.makedirs(self.pasta, exist_ok=True)
            with open(self._ultimo, "w", encoding="utf-8") as f:
                f.write(str(int(quando if quando is not None else time.time() * 1000)))
        except OSError:
            pass
