"""
Login do advogado no PJe/SSO do CNJ e acesso ao PDPJ — espelho de src/cliente.mjs (o fluxo, os porquês e as lições
do Égide estão documentados lá). Mesmos códigos de erro, mesmo formato de sessão exportada (expiraEm em ms), e os
testes rodam contra o MESMO simulador dos testes JS.

    from pdpj_login import ClientePdpj
    c = ClientePdpj()
    c.entrar(cpf="...", senha="...", otp="123456")         # tribunal="trf5-1g" (padrão), "trf5-2g", "trf5-tt"
    r = c.consultar_processo("0016631-16.2025.4.05.8100")  # {"numero", "query", "path"}, já sem CPF/OAB/login

Uma operação de cada vez (trava): o Keycloak recusa rajadas paralelas com os mesmos cookies (#1958 no Égide).
"""

from __future__ import annotations

import re
import threading
import time
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Optional, Sequence
from urllib.parse import quote, urlencode, urljoin, urlsplit

from ._http import Resposta, Transporte, transporte_padrao
from .corpo_suspeito import resposta_mascarada
from .documentos import digitos, mascara_cnj
from .html_texto import parece_html, preparar_texto

PDPJ_PADRAO = {
    "sso": "https://sso.cloud.pje.jus.br/auth/realms/pje",
    "api": "https://portaldeservicos.pdpj.jus.br/api/v2",
    "portal": "https://portaldeservicos.pdpj.jus.br",
    "client_id": "portalexterno-frontend",
}
PJE_TRIBUNAIS = [
    {"id": "trf5-1g", "nome": "TRF5 – 1º grau", "login": "https://pje1g.trf5.jus.br/pje/login.seam"},
    {"id": "trf5-2g", "nome": "TRF5 – 2º grau", "login": "https://pje2g.trf5.jus.br/pje/login.seam"},
    {"id": "trf5-tt", "nome": "TRF5 – Turma Recursal", "login": "https://pjett.trf5.jus.br/pje/login.seam"},
]
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36"
_ACEITA_HTML = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
_ACEITA_JSON = "application/json, text/plain, */*"
_ACEITA_BINARIO = "application/pdf,text/html,text/plain,*/*"
_ACEITA_TEXTO = "text/html,application/xhtml+xml,text/plain,application/json,*/*"
_IDIOMA = "pt-BR,pt;q=0.9,en;q=0.8"

MENSAGENS = {
    "cpf_invalido": "Informe o CPF com 11 dígitos.",
    "tribunal_invalido": "Escolha por qual PJe entrar.",
    "credenciais": "CPF ou senha não conferem no PJe.",
    "otp_necessario": "O PJe pediu o código de verificação. Informe o código de 6 dígitos do aplicativo autenticador.",
    "otp_invalido": "Código de verificação inválido ou vencido. Gere um novo no aplicativo e tente de novo.",
    "tela_inesperada": "A tela de login do CNJ pediu algo que este programa não reconhece (pode ter mudado, ou exigir certificado digital).",
    "pje_indisponivel": "O PJe ou o SSO do CNJ está fora do ar ou em manutenção. Tente de novo em alguns minutos.",
    "danca_recusada": "O login no PJe foi aceito, mas o SSO do CNJ não liberou o acesso ao PDPJ agora. Entre de novo com um código novo do autenticador; se repetir, tente em alguns minutos.",
    "token": "O login foi aceito, mas o SSO do CNJ falhou ao emitir o acesso ao PDPJ. É falha do portal: tente de novo em alguns minutos.",
    "rede": "Sem resposta do CNJ. Verifique a internet e tente de novo.",
    "sem_sessao": "Entre no PJe para consultar o PDPJ.",
    "numero_invalido": "O número do processo precisa ter 20 dígitos (formato CNJ).",
    "sem_acesso": "O PDPJ recusou o acesso a este processo. Pode ser segredo de justiça ou processo fora do seu acesso; se a sessão expirou, saia e entre de novo.",
    "nao_encontrado": "O PDPJ não encontrou este processo.",
    "indisponivel": "O PDPJ não respondeu direito depois de algumas tentativas. Tente de novo em alguns minutos.",
    "resposta_invalida": "O PDPJ respondeu de um jeito inesperado a este pedido.",
}


class ErroPdpj(Exception):
    """Erro com código estável (ver MENSAGENS) e mensagem honesta por causa. `detalhe` é técnico (sem dados pessoais)."""

    def __init__(self, codigo: str, detalhe: str = ""):
        super().__init__(MENSAGENS.get(codigo, codigo))
        self.codigo = codigo
        self.detalhe = detalhe or ""

    @property
    def mensagem(self) -> str:
        return str(self)


def _agora_ms() -> int:
    return int(time.time() * 1000)


def _iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _origem(url: str) -> str:
    p = urlsplit(url)
    porta = p.port
    padrao = {"http": 80, "https": 443}.get(p.scheme)
    host = (p.hostname or "").lower()
    return f"{p.scheme}://{host}" + (f":{porta}" if porta and porta != padrao else "")


def _sem_query(u: str) -> str:
    try:
        p = urlsplit(u)
        return f"{_origem(u)}{p.path}"
    except ValueError:
        return str(u).split("?")[0]


def _decodificar(s: str) -> str:
    return s.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"').replace("&#39;", "'")


class _Potes:
    """Cookies por domínio (o fluxo cruza o PJe, o SSO e o portal; cookie de um não vai para o outro)."""

    def __init__(self):
        self.por_host: Dict[str, Dict[str, str]] = {}

    def atualizar(self, url: str, resp: Resposta):
        pote = self.por_host.setdefault(urlsplit(url).hostname or "", {})
        for sc in resp.todos("set-cookie"):
            nv = sc.split(";")[0].strip()
            i = nv.find("=")
            if i > 0:
                pote[nv[:i].strip()] = nv[i + 1:].strip()

    def cabecalho(self, url: str) -> str:
        return "; ".join(f"{k}={v}" for k, v in self.por_host.get(urlsplit(url).hostname or "", {}).items())


def ler_formulario_kc(html: str) -> Dict[str, Any]:
    """Action e campos hidden do formulário do Keycloak (entidades decodificadas)."""
    action = ""
    for ident in ("kc-form-login", "kc-form-totp", "kc-otp-login-form", "authenticateForm"):
        m = re.search(rf"<form[^>]+id=[\"'][^\"']*{ident}[^\"']*[\"'][^>]*>", html, re.I)
        a = m and re.search(r"action=[\"']([^\"']+)[\"']", m.group(0), re.I)
        if a:
            action = _decodificar(a.group(1))
            break
    if not action:
        m = re.search(r"<form[^>]+action=[\"']([^\"']+)[\"']", html, re.I)
        if m:
            action = _decodificar(m.group(1))
    campos: Dict[str, str] = {}
    for m in re.finditer(r"<input[^>]+type=[\"']hidden[\"'][^>]+name=[\"']([^\"']+)[\"'][^>]+value=[\"']([^\"']*)[\"']", html, re.I):
        campos[m.group(1)] = _decodificar(m.group(2))
    for m in re.finditer(r"<input[^>]+type=[\"']hidden[\"'][^>]+value=[\"']([^\"']*)[\"'][^>]+name=[\"']([^\"']+)[\"']", html, re.I):
        campos[m.group(2)] = _decodificar(m.group(1))
    return {"action": action, "campos": campos}


_CHAVES_PESSOAIS = {"documentosPrincipais", "cadastroReceitaFederal", "oab", "outrosNomes", "login"}


def limpar_dados_pessoais(v):
    """Remove CPF/CNPJ, OAB, logins e apelidos administrativos (LGPD)."""
    if isinstance(v, list):
        return [limpar_dados_pessoais(x) for x in v]
    if not isinstance(v, dict):
        return v
    o = {}
    for k, x in v.items():
        if k in _CHAVES_PESSOAIS:
            continue
        if k == "usuario" and isinstance(x, dict):
            o[k] = {"nome": x["nome"]} if "nome" in x else {}
        else:
            o[k] = limpar_dados_pessoais(x)
    return o


class ClientePdpj:
    """
    Cliente com sessão em memória. Parâmetros (todos opcionais): sso, api, portal, client_id, tribunais,
    transporte (ver _http.py), timeout (s, padrão 30), timeout_download (s, padrão 120),
    esperas (s entre tentativas em erro de rede/429/5xx; padrão (3, 7, 15)),
    esperas_mascarado (s entre tentativas quando o binário volta com erro mascarado; padrão (3, 7, 15, 30)).
    """

    def __init__(self, sso: str = None, api: str = None, portal: str = None, client_id: str = None,
                 tribunais: Optional[List[dict]] = None, transporte: Optional[Transporte] = None,
                 timeout: float = 30, timeout_download: float = 120,
                 esperas: Sequence[float] = (3, 7, 15), esperas_mascarado: Sequence[float] = (3, 7, 15, 30)):
        self.sso = sso or PDPJ_PADRAO["sso"]
        self.api = api or PDPJ_PADRAO["api"]
        self.portal = portal or PDPJ_PADRAO["portal"]
        self.client_id = client_id or PDPJ_PADRAO["client_id"]
        self.tribunais = tribunais or PJE_TRIBUNAIS
        self._t = transporte or transporte_padrao
        self.timeout = timeout
        self.timeout_download = max(timeout, timeout_download)
        self.esperas = list(esperas)
        self.esperas_mascarado = list(esperas_mascarado)
        self._origem_sso = _origem(self.sso)
        self._sessao: Optional[dict] = None
        self._trava = threading.Lock()

    # ---------------- utilidades ----------------
    def _eh_sso(self, u: str) -> bool:
        return _origem(u) == self._origem_sso or bool(re.search(r"/realms/[^/]+/", urlsplit(u).path))

    def _url_danca(self) -> str:
        return f"{self.sso}/protocol/openid-connect/auth?" + urlencode(
            {"client_id": self.client_id, "response_type": "code", "redirect_uri": self.portal, "scope": "openid profile email"})

    def _codigo_de(self, url: str) -> str:
        if not url.startswith(self.portal):
            return ""
        m = re.search(r"[?&#]code=([^&#]+)", url)
        return m.group(1) if m else ""

    def _valida(self) -> bool:
        return bool(self._sessao) and _agora_ms() < self._sessao["expiraEm"]

    def _referer_autos(self, numero, data_dist=None) -> str:
        ts = digitos(data_dist)[:14] if data_dist else ""
        return f"{self.portal}/consulta/autosdigitais?processo={digitos(numero)}" + (f"&dataDistribuicao={ts}" if len(ts) == 14 else "")

    def _pedir(self, metodo, url, cabecalhos, corpo=None, timeout=None) -> Resposta:
        try:
            return self._t(metodo, url, cabecalhos, corpo, timeout or self.timeout)
        except OSError as e:
            raise ErroPdpj("rede", str(e)) from None

    # ---------------- estado ----------------
    def estado(self) -> dict:
        base = {"tribunais": [{"id": t["id"], "nome": t["nome"]} for t in self.tribunais], "padrao": self.tribunais[0]["id"]}
        if self._valida():
            return {**base, "conectado": True, "tribunal": self._sessao["tribunal"], "expiraEm": _iso(self._sessao["expiraEm"])}
        return {**base, "conectado": False}

    def sair(self) -> dict:
        self._sessao = None
        return self.estado()

    # ---------------- login ----------------
    def _trocar_codigo(self, code, potes: _Potes, tribunal) -> dict:
        corpo = urlencode({"grant_type": "authorization_code", "client_id": self.client_id, "code": code, "redirect_uri": self.portal}).encode()
        r = self._pedir("POST", f"{self.sso}/protocol/openid-connect/token",
                        {"Content-Type": "application/x-www-form-urlencoded", "User-Agent": UA, "Cookie": potes.cabecalho(self.sso)}, corpo)
        try:
            dados = r.json()
        except ValueError:
            dados = {}
        if not r.ok or not isinstance(dados, dict) or not dados.get("access_token"):
            raise ErroPdpj("token", f"HTTP {r.status}")
        vida = dados.get("expires_in")
        vida = vida if isinstance(vida, (int, float)) and not isinstance(vida, bool) and vida > 0 else 240
        self._sessao = {"token": dados["access_token"], "expiraEm": _agora_ms() + int(vida * 1000) - 30000, "potes": potes,
                        "tribunal": {"id": tribunal["id"], "nome": tribunal["nome"]}}
        return self.estado()

    def entrar(self, cpf: str = None, senha: str = None, otp: str = None, tribunal: str = None) -> dict:
        """Entra pelo PJe do tribunal (SSO do CNJ) e logo em seguida pede o acesso ao PDPJ. A senha não é guardada."""
        with self._trava:
            return self._entrar(cpf, senha, otp, tribunal)

    def _entrar(self, cpf, senha, otp, tribunal):
        cpf, otp = digitos(cpf), digitos(otp)
        pje = next((t for t in self.tribunais if t["id"] == (tribunal or self.tribunais[0]["id"])), None)
        if not pje:
            raise ErroPdpj("tribunal_invalido", str(tribunal))
        if len(cpf) != 11:
            raise ErroPdpj("cpf_invalido")
        if not senha:
            raise ErroPdpj("credenciais")
        origem_pje = _origem(pje["login"])
        potes = _Potes()

        def pedir(url, corpo: Optional[dict] = None, referer: Optional[str] = None) -> Resposta:
            cab = {"User-Agent": UA, "Accept": _ACEITA_HTML, "Accept-Language": _IDIOMA, "Cookie": potes.cabecalho(url)}
            if corpo is not None:
                cab["Content-Type"] = "application/x-www-form-urlencoded"
                cab["Origin"] = _origem(url)
            if referer:
                cab["Referer"] = referer
            r = self._pedir("POST" if corpo is not None else "GET", url, cab, urlencode(corpo).encode() if corpo is not None else None)
            potes.atualizar(url, r)
            if r.status >= 500:
                raise ErroPdpj("pje_indisponivel", f"HTTP {r.status} em {_sem_query(url)}")
            return r

        def dancar():
            url, resp = self._url_danca(), None
            for _ in range(4):
                resp = pedir(url)
                loc = resp.cabecalho("location") if 300 <= resp.status < 400 else None
                if not loc:
                    break
                proxima = urljoin(url, loc)
                code = self._codigo_de(proxima)
                if code:
                    return self._trocar_codigo(code, potes, pje)
                if _origem(proxima) != self._origem_sso:
                    break
                url = proxima
            raise ErroPdpj("danca_recusada", f"SSO respondeu HTTP {resp.status if resp else '?'} sem código para o PDPJ")

        url = pje["login"]
        resp = pedir(url)
        enviou_credenciais = enviou_otp = False
        auto_envios = 0
        for _ in range(14):
            if 300 <= resp.status < 400:
                loc = resp.cabecalho("location")
                if not loc:
                    raise ErroPdpj("tela_inesperada", f"HTTP {resp.status} sem Location em {_sem_query(url)}")
                proxima = urljoin(url, loc)
                # O SSO devolveu ao PJe depois das credenciais: login concluído. Dança AGORA (janela de ~1–3 s).
                if enviou_credenciais and not self._eh_sso(proxima):
                    return dancar()
                if not self._eh_sso(proxima) and _origem(proxima) != origem_pje:
                    raise ErroPdpj("tela_inesperada", f"o PJe mandou para fora do SSO do CNJ: {_sem_query(proxima)}")
                resp = pedir(proxima, referer=url)
                url = proxima
                continue
            html = resp.texto()
            form = ler_formulario_kc(html)
            pede_otp = bool(re.search(r"kc-form-totp|kc-otp-login-form|name=[\"'](otp|totp)[\"']", html, re.I))
            pede_login = bool(re.search(r"name=[\"']username[\"']", html, re.I) and re.search(r"name=[\"']password[\"']", html, re.I))
            destino = urljoin(url, form["action"] or url)
            if pede_otp:
                if enviou_otp:
                    raise ErroPdpj("otp_invalido")
                if not otp:
                    raise ErroPdpj("otp_necessario")
                enviou_otp = True
                resp = pedir(destino, {**form["campos"], "otp": otp, "totp": otp}, url)
                url = destino
                continue
            if pede_login:
                if enviou_credenciais:
                    raise ErroPdpj("credenciais")
                enviou_credenciais = True
                resp = pedir(destino, {**form["campos"], "username": cpf, "password": senha}, url)
                url = destino
                continue
            # Página do Keycloak que só reenvia campos hidden (auto-submit por JavaScript).
            if form["action"] and form["campos"] and re.search(r"\.submit\(\)|onload=", html, re.I) and auto_envios < 2:
                auto_envios += 1
                resp = pedir(destino, dict(form["campos"]), url)
                url = destino
                continue
            m = re.search(r"<title[^>]*>([^<]*)</title>", html, re.I)
            titulo = m.group(1).strip() if m else ""
            raise ErroPdpj("tela_inesperada", f"HTTP {resp.status} em {_sem_query(url)}" + (f' — "{titulo}"' if titulo else ""))
        raise ErroPdpj("tela_inesperada", "redirecionamentos demais")

    # ---------------- API ----------------
    def _pedir_api(self, url, referer, accept, extras=None, limite=None) -> Optional[Resposta]:
        tentativa = 0
        while True:
            if tentativa:
                time.sleep(self.esperas[tentativa - 1])
            ultima = tentativa >= len(self.esperas)
            tentativa += 1
            cab = {"Accept": accept, "Accept-Language": _IDIOMA, "User-Agent": UA, "Origin": self.portal, "Referer": referer,
                   "Authorization": f"Bearer {self._sessao['token']}", **(extras or {})}
            try:
                r = self._t("GET", url, cab, None, limite or self.timeout)
            except OSError as e:
                if ultima:
                    raise ErroPdpj("rede", str(e)) from None
                continue
            if r.status in (401, 403):
                raise ErroPdpj("sem_acesso", f"HTTP {r.status}")
            if r.status == 404:
                return None
            if r.status == 429 or r.status >= 500:
                if ultima:
                    raise ErroPdpj("indisponivel", f"HTTP {r.status}")
                continue
            if r.status >= 400:
                raise ErroPdpj("resposta_invalida", f"HTTP {r.status}")
            return r

    def _obter_json(self, url, referer, extras=None):
        import json
        for tentativa in range(len(self.esperas) + 1):
            if tentativa:
                time.sleep(self.esperas[tentativa - 1])
            r = self._pedir_api(url, referer, _ACEITA_JSON, extras)
            if r is None:
                return None
            texto = r.texto()
            mascarada = resposta_mascarada(texto)
            if mascarada == "vazio":
                return None
            if mascarada == "transitorio":
                continue
            try:
                j = json.loads(texto)
            except ValueError:
                continue
            if isinstance(j, dict) and isinstance(j.get("content"), list) and not j["content"]:
                return None
            if isinstance(j, list) and not j:
                return None
            return j
        raise ErroPdpj("indisponivel")

    def consultar_processo(self, numero: str) -> dict:
        """Endpoints ② (movimentos) e ③ (documentos): {numero, query, path}, já sem dados pessoais."""
        with self._trava:
            if not self._valida():
                raise ErroPdpj("sem_sessao")
            d = digitos(numero)
            if len(d) != 20:
                raise ErroPdpj("numero_invalido")
            res, recusas = {}, []
            for chave, url, referer, extras in (
                ("query", f"{self.api}/processos?numeroProcesso={d}", f"{self.portal}/home", {"skiperrorinterceptor": "true"}),
                ("path", f"{self.api}/processos/{quote(mascara_cnj(d), safe='')}", self._referer_autos(d), {}),
            ):
                try:
                    res[chave] = self._obter_json(url, referer, extras)
                except ErroPdpj as e:
                    if e.codigo != "sem_acesso":
                        raise
                    recusas.append(e)
                    res[chave] = None
            if not res["query"] and not res["path"]:
                raise recusas[0] if recusas else ErroPdpj("nao_encontrado")
            return {"numero": mascara_cnj(d), "query": limpar_dados_pessoais(res["query"]), "path": limpar_dados_pessoais(res["path"])}

    def _baixar(self, href, numero, data_distribuicao, accept, esperas_masc) -> Optional[dict]:
        if not self._valida():
            raise ErroPdpj("sem_sessao")
        h = str(href or "")
        url = h if re.match(r"^https?:", h, re.I) else f"{self.api}{'' if h.startswith('/') else '/'}{h}"
        # O Bearer só vai para a própria API do PDPJ: um href de outro endereço nunca é seguido.
        if not h or _origem(url) != _origem(self.api):
            raise ErroPdpj("resposta_invalida", "href fora da API do PDPJ")
        referer = self._referer_autos(numero, data_distribuicao)
        tentativa = 0
        while True:
            r = self._pedir_api(url, referer, accept, limite=self.timeout_download)
            if r is None:
                return None
            tipo = (r.cabecalho("content-type") or "").lower()
            dados = r.corpo
            if not tipo or re.search(r"text/|json|html", tipo) or len(dados) < 256:
                mascarada = resposta_mascarada(dados[:2000].decode("utf-8", errors="replace"))
                if mascarada == "vazio":
                    return None
                if mascarada == "transitorio":
                    if tentativa >= len(esperas_masc):
                        raise ErroPdpj("indisponivel", "erro mascarado do PDPJ (Codex/gateway) persistiu")
                    time.sleep(esperas_masc[tentativa])
                    tentativa += 1
                    continue
            return {"bytes": dados, "tipo": tipo}

    def baixar_arquivo(self, href: str, numero: str, data_distribuicao: str = None) -> Optional[dict]:
        """A peça (hrefBinario): {"bytes", "tipo"} ou None (não existe / vazio)."""
        with self._trava:
            return self._baixar(href, numero, data_distribuicao, _ACEITA_BINARIO, self.esperas_mascarado)

    def baixar_texto(self, href: str, numero: str, data_distribuicao: str = None) -> Optional[dict]:
        """O texto extraído pelo PDPJ (hrefTexto): {"texto" (limpo), "bruto", "html"} ou None."""
        with self._trava:
            r = self._baixar(href, numero, data_distribuicao, _ACEITA_TEXTO, self.esperas)
        if not r:
            return None
        bruto = r["bytes"].decode("utf-8", errors="replace")
        texto = preparar_texto(bruto)
        if not texto:
            return None
        return {"texto": texto, "bruto": bruto, "html": parece_html(bruto)}

    # ---------------- sessão reaproveitável ----------------
    def exportar_sessao(self) -> Optional[dict]:
        """Só Bearer, validade (ms), tribunal e API — o mesmo formato do JS (sessao_salva grava protegido)."""
        if not self._valida():
            return None
        return {"token": self._sessao["token"], "expiraEm": self._sessao["expiraEm"], "tribunal": self._sessao["tribunal"], "api": self.api}

    def restaurar_sessao(self, s: Optional[dict]) -> bool:
        if not s or not s.get("token") or not (s.get("expiraEm", 0) > _agora_ms() + 60000) or (s.get("api") and s["api"] != self.api):
            return False
        self._sessao = {"token": s["token"], "expiraEm": s["expiraEm"], "potes": None, "tribunal": s.get("tribunal")}
        return True
