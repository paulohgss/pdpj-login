"""
Leitura dos payloads do PDPJ: números CNJ, documentos de todas as instâncias, quem juntou cada peça, perícia e
extensão pelo conteúdo. Espelho de src/documentos.mjs (as regras e os porquês estão documentados lá); o teste
python/tests/test_puras.py compara o índice daqui com teste/referencia/*.json, gerado pelo JS.
"""

from __future__ import annotations

import re
import unicodedata
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from .html_texto import parece_html


def digitos(s) -> str:
    return re.sub(r"\D", "", "" if s is None else str(s))


def mascara_cnj(n) -> str:
    d = digitos(n)
    return f"{d[0:7]}-{d[7:9]}.{d[9:13]}.{d[13:14]}.{d[14:16]}.{d[16:20]}"


def extrair_numeros(texto) -> List[str]:
    achados = re.findall(r"\d{7}-?\d{2}\.?\d{4}\.?\d\.?\d{2}\.?\d{4}", "" if texto is None else str(texto))
    vistos: List[str] = []
    for d in (digitos(a) for a in achados):
        if len(d) == 20 and d not in vistos:
            vistos.append(d)
    return [mascara_cnj(d) for d in vistos]


def raiz_processo(payload) -> Optional[dict]:
    if not payload:
        return None
    if isinstance(payload, dict) and isinstance(payload.get("content"), list):
        return payload["content"][0] if payload["content"] else None
    if isinstance(payload, list):
        return payload[0] if payload else None
    return payload


def _tramitacoes(raiz) -> List[dict]:
    if not raiz:
        return []
    return [t for t in [raiz.get("tramitacaoAtual"), *(raiz.get("tramitacoes") or [])] if t]


_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)


def uuid_de(href) -> str:
    s = str(href or "")
    m = _UUID.search(s)
    if m:
        return m.group(0).lower()
    m = re.search(r"/documentos/([^/]+)/(?:binario|texto)", s)
    return m.group(1) if m else ""


def data_distribuicao(payload) -> str:
    """Data de distribuição compactada (yyyymmddhhmmss) para o Referer dos downloads; '' se não houver."""

    def compacta(v):
        d = digitos(v) if v is not None else ""
        return d[:14] if len(d) >= 14 else ""

    for t in _tramitacoes(raiz_processo(payload)):
        direta = compacta(t.get("dataHoraUltimaDistribuicao")) or compacta(t.get("dataDistribuicao"))
        if direta:
            return direta
        for k in ("distribuicao", "distribuicoes"):
            v = t.get(k)
            if isinstance(v, list) and v and isinstance(v[0], dict):
                c = compacta(v[0].get("dataHora"))
                if c:
                    return c
    return ""


def _sigla_grau(t) -> str:
    g = t.get("grau") or {}
    return g.get("sigla") or g.get("nome") or ""


def _num_grau(t) -> int:
    g = t.get("grau") or {}
    try:
        n = int(float(g.get("numero"))) if g.get("numero") not in (None, "") else 0
    except (TypeError, ValueError):
        n = 0
    if n:
        return n
    return 2 if re.search(r"2|G2", _sigla_grau(t)) else 1


def listar_documentos(path_payload) -> List[dict]:
    """Documentos de todas as tramitações do payload ③, sem repetir (cópias entre instâncias), em ordem de juntada."""
    raiz = raiz_processo(path_payload)
    if not raiz:
        return []
    trams = sorted(_tramitacoes(raiz), key=_num_grau)  # sorted é estável, como o sort do JS
    mantidos: List[dict] = []
    por_id = set()
    livres: Dict[str, List[dict]] = {}

    def chave_inst(d):
        return f"{str(d.get('nome') or '').strip().lower()}|{str(d.get('dataHoraJuntada') or '')[:16]}"

    for i_tram, t in enumerate(trams):
        grau = _sigla_grau(t)
        casados_aqui = []
        for d in t.get("documentos") or []:
            ident = str(d.get("idOrigem") or d.get("hrefBinario") or d.get("nome"))
            if ident in por_id:
                continue
            k = chave_inst(d)
            fila = livres.get(k)
            if i_tram > 0 and fila:
                orig = fila.pop(0)
                orig["id_pje_outras"] = " ".join(x for x in [orig["id_pje_outras"], f"{grau}:{d.get('idOrigem')}"] if x)
                continue
            por_id.add(ident)
            doc = {**d, "grau": grau, "id_pje_outras": ""}
            mantidos.append(doc)
            casados_aqui.append((k, doc))
        for k, doc in casados_aqui:
            livres.setdefault(k, []).append(doc)

    def chave_ordem(d):
        j = d.get("dataHoraJuntada")
        return ("" if j is None else str(j), d.get("sequencia") or 0)

    return sorted(mantidos, key=chave_ordem)


def juntadas_por_uuid(query_payload) -> Dict[str, dict]:
    """UUID -> {juntado_por, movimento, data_movimento, hierarquia}, dos movimentos do endpoint ②."""
    mapa: Dict[str, dict] = {}
    for t in _tramitacoes(raiz_processo(query_payload)):
        for m in t.get("movimentos") or []:
            ident = str(m.get("idDocumento") or "").lower()
            if not ident or ident in mapa:
                continue
            mapa[ident] = {
                "juntado_por": ((m.get("magistrado") or {}).get("nome")) or ((m.get("usuario") or {}).get("nome")) or "",
                "movimento": m.get("descricao") or "",
                "data_movimento": m.get("dataHora") or "",
                "hierarquia": ((m.get("tipo") or {}).get("hierarquia")) or "",
            }
    return mapa


JANELA_ANEXO_MS = 15000
_EPOCA = datetime(1970, 1, 1)


def _instante(s) -> Optional[float]:
    """ms desde a época, como o Date.parse do JS para as datas ISO do PDPJ (sem fuso = hora local; só diferenças importam)."""
    if not s:
        return None
    txt = str(s).strip().replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(txt)
    except ValueError:
        m = re.match(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(.*)$", txt)
        if not m:
            return None
        frac = (m.group(2) or ".0")[1:7].ljust(6, "0")
        try:
            dt = datetime.fromisoformat(f"{m.group(1)}.{frac}{m.group(3)}")
        except ValueError:
            return None
    if dt.tzinfo is not None:
        return dt.timestamp() * 1000
    return (dt - _EPOCA).total_seconds() * 1000


def atribuir_juntadas(itens: List[dict]) -> List[dict]:
    t0 = _instante(itens[0].get("data_juntada")) if itens else None
    principal = None
    for x in itens:
        t = _instante(x.get("data_juntada"))
        if x.get("juntado_por"):
            x["origem_juntada"] = "movimento"
            principal = x
            continue
        if t0 is not None and t is not None and abs(t - t0) < 1000:
            x["origem_juntada"] = "inicial"
            continue
        tp = _instante(principal.get("data_juntada")) if principal else None
        if principal and t is not None and tp is not None and 0 <= t - tp <= JANELA_ANEXO_MS:
            x["juntado_por"] = principal["juntado_por"]
            x["origem_juntada"] = "anexo"
            x["movimento"] = x.get("movimento") or f"(anexo de: {principal['ordem']}. {principal.get('nome') or principal.get('tipo')})"
        else:
            x["origem_juntada"] = ""
            principal = None
    return itens


PERICIAL = re.compile(r"laudo pericial|per[ií]cia|perito|esclarecimento|complementa[çc][ãa]o de laudo|quesitos? (respondidos|complementares)", re.I)
NAO_PERICIAL = re.compile(r"administrativ|\badm\b|inss|sabi|particular|assistente t[ée]cnico|manifesta|impugna|peti[çc][ãa]o|contesta|recurso|r[ée]plica", re.I)
_LAUDO = re.compile(r"laudo pericial", re.I)


def _s(v) -> str:
    """String(v) do JS para os campos de texto (None vira 'undefined' lá; aqui, vazio — não muda as regras)."""
    return "" if v is None else str(v)


def eh_pericial(x) -> bool:
    return (x.get("origem_juntada") != "inicial"
            and bool(PERICIAL.search(f"{_s(x.get('tipo'))} {_s(x.get('nome'))} {_s(x.get('movimento'))}"))
            and not NAO_PERICIAL.search(f"{_s(x.get('tipo'))} {_s(x.get('nome'))}"))


def marcar_periciais(itens: List[dict]) -> List[dict]:
    laudos = [x for x in itens if x.get("origem_juntada") != "inicial" and _LAUDO.search(_s(x.get("tipo")))
              and not NAO_PERICIAL.search(f"{_s(x.get('tipo'))} {_s(x.get('nome'))}")]
    ids_laudos = {id(x) for x in laudos}
    peritos = {x.get("juntado_por") for x in laudos if x.get("juntado_por")}
    for x in itens:
        if id(x) in ids_laudos:
            x["pericial"] = True
        elif peritos:
            x["pericial"] = x.get("juntado_por") in peritos and eh_pericial(x)
        else:
            x["pericial"] = eh_pericial(x)
    return itens


def resumir_pericia(itens: List[dict]) -> dict:
    periciais = [x for x in itens if x.get("pericial")]
    conta: Dict[str, int] = {}
    for x in periciais:
        if x.get("juntado_por"):
            conta[x["juntado_por"]] = conta.get(x["juntado_por"], 0) + (2 if _LAUDO.search(_s(x.get("tipo"))) else 1)
    nomes = [n for n, _ in sorted(conta.items(), key=lambda kv: -kv[1])]
    laudo = next((x for x in periciais if _LAUDO.search(_s(x.get("tipo")))), periciais[0] if periciais else None)
    campos = ["ordem", "data_juntada", "id_pje", "tipo", "nome", "juntado_por", "origem_juntada", "movimento", "arquivo"]
    return {
        "perito_provavel": nomes[0] if nomes else "",
        "juntado_por_todos": nomes,
        "data_laudo": laudo["data_juntada"] if laudo else "",
        "documentos": [{c: x.get(c) for c in campos} for x in periciais],
        "confirmar": "Conferir na assinatura do laudo: nome, CRM e especialidade do perito (quem juntou pode ser servidor da vara).",
    }


COLUNAS_INDICE = ["ordem", "data_juntada", "id_pje", "id_pje_outras", "tipo", "nome", "juntado_por", "origem_juntada", "movimento",
                  "pericial", "grau", "sigilo", "paginas", "mime", "arquivo", "texto", "status"]


def montar_indice(docs: List[dict], query_payload) -> List[dict]:
    juntadas = juntadas_por_uuid(query_payload)
    itens = []
    for i, d in enumerate(docs):
        j = juntadas.get(uuid_de(d.get("hrefBinario")) or uuid_de(d.get("hrefTexto"))) or {}
        arquivo = d.get("arquivo") or {}
        itens.append({
            "ordem": i + 1, "data_juntada": d.get("dataHoraJuntada") or "", "id_pje": d.get("idOrigem") or "",
            "id_pje_outras": d.get("id_pje_outras") or "",
            "tipo": ((d.get("tipo") or {}).get("nome")) or "", "nome": d.get("nome") or "",
            "juntado_por": j.get("juntado_por") or "", "origem_juntada": "", "movimento": j.get("movimento") or "", "pericial": False,
            "grau": d.get("grau") or "", "sigilo": d.get("nivelSigilo") or "",
            "paginas": arquivo.get("quantidadePaginas"), "mime": arquivo.get("tipo"),
            "arquivo": "", "texto": "", "status": "",
        })
    atribuir_juntadas(itens)
    marcar_periciais(itens)
    return itens


def slug(s) -> str:
    t = unicodedata.normalize("NFKD", str(s or "documento"))
    t = re.sub(r"[̀-ͯ]", "", t)
    t = re.sub(r"[^\w]+", "_", t, flags=re.A)
    t = re.sub(r"^_+|_+$", "", t)[:60].lower()
    return t or "documento"


def nome_base(d: dict, ordem: int) -> Dict[str, str]:
    base = f"{str(ordem).zfill(3)}_{str(d.get('dataHoraJuntada') or '')[:10]}_{d.get('idOrigem') or 'sem-id'}"
    tipo_nome = (d.get("tipo") or {}).get("nome") or ""
    rotulo = slug(re.sub(r"\.(pdf|html?|jpe?g|png|txt|mp[34])$", "", str(d.get("nome") or ""), flags=re.I) or tipo_nome)
    return {"base": base, "prefixo": f"{base}_{rotulo}"}


_EXT_MIME = [(r"pdf", ".pdf"), (r"jpe?g", ".jpg"), (r"png", ".png"), (r"gif", ".gif"), (r"html", ".html"),
             (r"text/plain", ".txt"), (r"mp4|video", ".mp4"), (r"audio|mpeg", ".mp3")]


def extensao_de(tipo: str, dados: bytes) -> str:
    b = bytes(dados or b"")
    if b.startswith(b"%PDF-"):
        return ".pdf"
    if b[:2] == b"\xff\xd8":
        return ".jpg"
    if b[1:4] == b"PNG":
        return ".png"
    if b.startswith(b"GIF8"):
        return ".gif"
    ini = b[:600].decode("utf-8", errors="replace")
    if re.match(r"^\s*<", ini) or parece_html(ini):
        return ".html"
    for padrao, ext in _EXT_MIME:
        if re.search(padrao, tipo or "", re.I):
            return ext
    return ".bin"
