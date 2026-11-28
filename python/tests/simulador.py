"""
Sobe o MESMO simulador dos testes JS (teste/simulador-pdpj.mjs, via teste/simulador-cli.mjs) num processo Node.
Os testes que precisam dele são pulados se o Node não estiver instalado.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import unittest
import urllib.request

RAIZ = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
NODE = shutil.which("node")
sys.path.insert(0, os.path.join(RAIZ, "python"))

precisa_node = unittest.skipUnless(NODE, "Node.js não encontrado: os testes contra o simulador foram pulados")


class Simulador:
    def __init__(self, **opcoes):
        self.proc = subprocess.Popen([NODE, os.path.join(RAIZ, "teste", "simulador-cli.mjs"), json.dumps(opcoes)],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8")
        linha = self.proc.stdout.readline()
        if not linha:
            raise RuntimeError("simulador não subiu: " + self.proc.stderr.read())
        self.info = json.loads(linha)
        self.credenciais = self.info["credenciais"]
        self.processos = self.info["processos"]

    def cliente(self, **extra):
        from pdpj_login import ClientePdpj
        i = self.info
        return ClientePdpj(sso=i["sso"], api=i["api"], portal=i["portal"], esperas=(0, 0), esperas_mascarado=(0, 0),
                           tribunais=[{"id": "trf5-1g", "nome": "TRF5 – 1º grau", "login": i["pjeLogin"]},
                                      {"id": "trf5-2g", "nome": "TRF5 – 2º grau", "login": i["pjeLogin"]}], **extra)

    def reg(self) -> dict:
        with urllib.request.urlopen(self.info["base"] + "/__reg") as r:
            return json.loads(r.read())

    def fechar(self):
        try:
            self.proc.stdin.close()
            self.proc.wait(timeout=10)
        except Exception:
            self.proc.kill()
        for s in (self.proc.stdout, self.proc.stderr):
            try:
                s.close()
            except Exception:
                pass

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.fechar()
