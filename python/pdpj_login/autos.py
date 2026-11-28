"""
Baixa os autos de um processo para o disco — espelho de src/node/autos.mjs (mesma estrutura de pastas, mesmos nomes
de arquivo, mesmo indice.json/indice.csv/pericia.json, mesmos status). Ver o fluxo e as regras lá.

    from pdpj_login import ClientePdpj, baixar_autos
    r = baixar_autos(cliente, "0016631-16.2025.4.05.8100", destino=r"C:\\casos", com_texto=True)
"""

from __future__ import annotations

import json
import os
import re
from typing import Callable, List, Optional, Pattern

from .documentos import COLUNAS_INDICE, data_distribuicao, extensao_de, listar_documentos, montar_indice, nome_base, resumir_pericia


def _gravar(pasta: str, nome: str, dados) -> None:
    """Grava sem deixar arquivo pela metade: escreve em .part e renomeia."""
    final = os.path.join(pasta, nome)
    temp = final + ".part"
    with open(temp, "wb") as f:
        f.write(dados.encode("utf-8") if isinstance(dados, str) else dados)
    os.replace(temp, final)


def _corrigir_extensao(pasta: str, arquivo: str) -> str:
    if not re.search(r"\.(txt|bin)$", arquivo, re.I) or arquivo.endswith(".pdpj.txt"):
        return arquivo
    try:
        with open(os.path.join(pasta, arquivo), "rb") as f:
            cabeca = f.read(600)
    except OSError:
        return arquivo
    certa = extensao_de("", cabeca)
    if certa == ".bin" or certa == os.path.splitext(arquivo)[1]:
        return arquivo
    novo = re.sub(r"\.(txt|bin)$", certa, arquivo, flags=re.I)
    try:
        os.rename(os.path.join(pasta, arquivo), os.path.join(pasta, novo))
        return novo
    except OSError:
        return arquivo


def _ja_baixado(pasta: str, base: str, eh_texto: bool = False) -> str:
    data_id = re.sub(r"^\d{3}_", "", base) + "_"
    try:
        nomes = os.listdir(pasta)
    except OSError:
        return ""
    for f in nomes:
        if (re.match(r"^\d{3}_", f) and not f.endswith(".part") and f[4:].startswith(data_id)
                and f.endswith(".pdpj.txt") == eh_texto and os.path.getsize(os.path.join(pasta, f)) > 0):
            return f
    return ""


def _separar_fora_do_indice(pasta: str, indice: List[dict]) -> int:
    usados = {v for x in indice for v in (x.get("arquivo"), x.get("texto")) if v}
    sobras = [f for f in os.listdir(pasta) if re.match(r"^\d{3}_", f) and f not in usados]
    if not sobras:
        return 0
    destino = os.path.join(pasta, "_fora_do_indice")
    os.makedirs(destino, exist_ok=True)
    for f in sobras:
        os.replace(os.path.join(pasta, f), os.path.join(destino, f))
    return len(sobras)


def _ajustar_nome(pasta: str, antigo: str, prefixo: str, sufixo: str = "") -> str:
    novo = prefixo + (sufixo or os.path.splitext(antigo)[1])
    if antigo == novo:
        return antigo
    try:
        os.rename(os.path.join(pasta, antigo), os.path.join(pasta, novo))
        return novo
    except OSError:
        return antigo


def _celula(v) -> str:
    if v is None:
        s = ""
    elif isinstance(v, bool):
        s = "true" if v else "false"
    else:
        s = str(v)
    return f'"{s.replace(chr(34), chr(34) * 2)}"' if re.search(r'[;"\n]', s) else s


def para_csv(linhas: List[dict], colunas: List[str]) -> str:
    """CSV com ';' e BOM (abre direto no Excel em português)."""
    return "\ufeff" + "\n".join([";".join(colunas)] + [";".join(_celula(x.get(c)) for c in colunas) for x in linhas]) + "\n"


def _json(caminho: str, dados) -> None:
    with open(caminho, "w", encoding="utf-8", newline="\n") as f:
        json.dump(dados, f, ensure_ascii=False, indent=1)


def gravar_indice(pasta_proc: str, indice: List[dict]) -> None:
    _json(os.path.join(pasta_proc, "indice.json"), indice)
    with open(os.path.join(pasta_proc, "indice.csv"), "w", encoding="utf-8", newline="") as f:
        f.write(para_csv(indice, COLUNAS_INDICE))


def baixar_autos(cliente, numero: str, destino: str, com_texto: bool = False, filtro: Optional[Pattern] = None,
                 texto_se_sem_binario: bool = True, pericia: bool = True, log: Callable[[str], None] = print) -> dict:
    """
    Baixa os autos de `numero` em <destino>/<número>/autos/. Devolve {numero, pasta, total, resumo, perito, indice}.
    Lança ErroPdpj da consulta; sem_sessao no meio grava o índice parcial e relança.
    """
    if not destino:
        raise ValueError("baixar_autos: informe destino")
    r = cliente.consultar_processo(numero)
    pasta_proc = os.path.join(destino, r["numero"])
    pasta = os.path.join(pasta_proc, "autos")
    os.makedirs(pasta, exist_ok=True)
    _json(os.path.join(pasta_proc, "processo.json"), r)

    docs = listar_documentos(r.get("path"))
    data_dist = data_distribuicao(r.get("path")) or data_distribuicao(r.get("query"))
    itens = montar_indice(docs, r.get("query"))
    log(f"{r['numero']}: {len(docs)} documentos" + ("" if r.get("query") else ' (sem o endpoint ②: "juntado por" ficará vazio)'))

    indice: List[dict] = []

    def interromper(e):
        if getattr(e, "codigo", "") == "sem_sessao":
            indice.extend(itens[len(indice):])
            gravar_indice(pasta_proc, indice)
            raise e

    for i, d in enumerate(docs):
        item = itens[i]
        nb = nome_base(d, i + 1)
        base, prefixo = nb["base"], nb["prefixo"]
        if filtro is not None and not filtro.search(f"{item['tipo']} {d.get('nome') or ''}"):
            item["status"] = "filtrado"
            indice.append(item)
            continue
        cache = {}

        def obter_texto(d=d, cache=cache):
            if "t" not in cache:
                cache["t"] = cliente.baixar_texto(d.get("hrefTexto"), r["numero"], data_dist)
            return cache["t"]

        existente = _ja_baixado(pasta, base)
        if existente:
            item["arquivo"] = _corrigir_extensao(pasta, _ajustar_nome(pasta, existente, prefixo))
            item["status"] = "ja_baixado"
        elif not d.get("hrefBinario") and not (texto_se_sem_binario and d.get("hrefTexto")):
            item["status"] = "sem_href"
        else:
            try:
                arq = cliente.baixar_arquivo(d["hrefBinario"], r["numero"], data_dist) if d.get("hrefBinario") else None
                if arq:
                    item["arquivo"] = prefixo + extensao_de(arq["tipo"] or item.get("mime") or "", arq["bytes"])
                    _gravar(pasta, item["arquivo"], arq["bytes"])
                    item["mime"] = item.get("mime") or arq["tipo"]
                    item["status"] = "baixado"
                elif texto_se_sem_binario and d.get("hrefTexto") and obter_texto():
                    t = obter_texto()
                    item["arquivo"] = prefixo + (".html" if t["html"] else ".txt")
                    _gravar(pasta, item["arquivo"], t["bruto"].replace("\x00", ""))
                    item["status"] = "baixado_texto"
                else:
                    item["status"] = "vazio"
            except Exception as e:  # sem_acesso = peça sigilosa ou fora do acesso
                item["status"] = getattr(e, "codigo", "") or "erro"
                interromper(e)
        if com_texto and d.get("hrefTexto"):
            txt_existente = _ja_baixado(pasta, base, True)
            if txt_existente:
                item["texto"] = _ajustar_nome(pasta, txt_existente, prefixo, ".pdpj.txt")
            else:
                try:
                    t = obter_texto()
                    if t:
                        item["texto"] = f"{prefixo}.pdpj.txt"
                        _gravar(pasta, item["texto"], t["texto"])
                except Exception as e:  # o texto é opcional
                    interromper(e)
        log(f"  [{item['status']}] {item['ordem']}. {str(item['data_juntada'])[:10]} {item['tipo'] or item['nome']}")
        indice.append(item)

    gravar_indice(pasta_proc, indice)
    if filtro is None:
        n = _separar_fora_do_indice(pasta, indice)
        if n:
            log(f"  {n} arquivo(s) que não estão no índice (ex.: cópias de outra instância) foram para autos/_fora_do_indice/")

    per = {"numero": r["numero"], **resumir_pericia(indice)}
    if pericia:
        _json(os.path.join(pasta_proc, "pericia.json"), per)
    resumo: dict = {}
    for x in indice:
        resumo[x["status"]] = resumo.get(x["status"], 0) + 1
    return {"numero": r["numero"], "pasta": pasta_proc, "total": len(docs), "resumo": resumo, "perito": per["perito_provavel"], "indice": indice}


class _Offline(Exception):
    codigo = "nao_baixado_offline"


class ClienteOffline:
    """Refaz o índice de um processo JÁ baixado, sem login: devolve o processo.json salvo e recusa downloads."""

    def __init__(self, pasta_proc: str):
        with open(os.path.join(pasta_proc, "processo.json"), encoding="utf-8") as f:
            self._salvo = json.load(f)

    def consultar_processo(self, numero):
        return self._salvo

    def baixar_arquivo(self, *a, **k):
        raise _Offline("offline: documento ainda não baixado")

    baixar_texto = baixar_arquivo


def reindexar(destino: str, **opcoes) -> List[dict]:
    """Refaz índices e nomes de todos os processos já baixados em `destino` (sem rede)."""
    res = []
    for nome in sorted(os.listdir(destino)):
        pasta = os.path.join(destino, nome)
        if os.path.isfile(os.path.join(pasta, "processo.json")):
            res.append(baixar_autos(ClienteOffline(pasta), nome, destino, **{"com_texto": True, "log": lambda _l: None, **opcoes}))
    return res
