"""Autos em disco (pdpj_login.autos) contra o simulador, e sessão salva compatível com o JS."""

import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

from simulador import NODE, RAIZ, Simulador, precisa_node

from pdpj_login import ArmazemSessao, ClienteOffline, baixar_autos, listar_documentos, reindexar
from pdpj_login.sessao_salva import WINDOWS

silencio = lambda _l: None  # noqa: E731


def ler_json(*partes):
    with open(os.path.join(*partes), encoding="utf-8") as f:
        return json.load(f)


@precisa_node
class TestAutos(unittest.TestCase):
    def setUp(self):
        self.destino = tempfile.mkdtemp(prefix="pdpj-autos-py-")

    def tearDown(self):
        shutil.rmtree(self.destino, ignore_errors=True)

    def test_tjce_completo(self):
        with Simulador(mascararBinario=True, exigirDataDistribuicao=True) as sim:
            c = sim.cliente()
            c.entrar(**sim.credenciais)
            num = sim.processos["PROCESSO"]
            esperados = len(listar_documentos(ler_json(RAIZ, "teste", "fixtures", "tjce-path.json")))
            r1 = baixar_autos(c, num, self.destino, com_texto=True, log=silencio)
            self.assertEqual(r1["resumo"].get("baixado"), esperados, r1["resumo"])
            pasta = os.path.join(r1["pasta"], "autos")
            arquivos = os.listdir(pasta)
            self.assertEqual(len([f for f in arquivos if f.endswith(".pdf")]), esperados)
            self.assertFalse(any(f.endswith(".part") for f in arquivos))
            txt = next(f for f in arquivos if f.endswith(".pdpj.txt"))
            with open(os.path.join(pasta, txt), encoding="utf-8") as f:
                self.assertRegex(f.read(), r"^Texto do documento .*: concessão do benefício\nSegunda linha$")
            with open(os.path.join(r1["pasta"], "indice.csv"), encoding="utf-8") as f:
                self.assertTrue(f.read().startswith("﻿ordem;data_juntada;"))
            proc = json.dumps(ler_json(r1["pasta"], "processo.json"))
            for proibido in ["cadastroReceitaFederal", "documentosPrincipais", '"oab"', '"login"']:
                self.assertNotIn(proibido, proc)
            r2 = baixar_autos(c, num, self.destino, com_texto=True, log=silencio)
            self.assertEqual(r2["resumo"].get("ja_baixado"), esperados)
            r3 = baixar_autos(c, num, os.path.join(self.destino, "filtro"), filtro=re.compile(r"^$"), log=silencio)
            self.assertEqual(r3["resumo"].get("filtrado"), esperados)
            with self.assertRaises(Exception) as ctx:
                baixar_autos(c, sim.processos["SIGILOSO"], self.destino, log=silencio)
            self.assertEqual(ctx.exception.codigo, "sem_acesso")

    def test_fallback_do_texto(self):
        with Simulador(binarioAusente=["b0000000-0000-4000-8000-000000000001"]) as sim:
            c = sim.cliente()
            c.entrar(**sim.credenciais)
            r = baixar_autos(c, sim.processos["PROCESSO"], self.destino, log=silencio)
            self.assertEqual(r["resumo"].get("baixado_texto"), 1, r["resumo"])
            item = next(x for x in r["indice"] if x["status"] == "baixado_texto")
            self.assertTrue(item["arquivo"].endswith(".html"))

    def test_jef_igual_ao_js(self):
        """O indice.json do Python é igual ao do JS para o mesmo processo (rodando o JS de verdade)."""
        with Simulador(processo="0999999-11.2025.4.05.8100") as sim:
            c = sim.cliente()
            c.entrar(**sim.credenciais)
            r = baixar_autos(c, sim.processos["PROCESSO_JEF"], self.destino, log=silencio)
            self.assertEqual(r["perito"], "DR. PERITO FICTÍCIO")
            indice_py = ler_json(r["pasta"], "indice.json")
            pericia_py = ler_json(r["pasta"], "pericia.json")
            destino_js = os.path.join(self.destino, "js")
            script = (
                "import { iniciarSimulador, CREDENCIAIS, PROCESSO_JEF } from './teste/simulador-pdpj.mjs';"
                "import { criarClientePdpj } from './src/index.mjs'; import { baixarAutos } from './src/node/index.mjs';"
                "const sim = await iniciarSimulador({ processo: PROCESSO_JEF });"
                "const c = criarClientePdpj({ sso: sim.sso, api: sim.api, portal: sim.portal, esperas: [0], tribunais: [{ id: 'trf5-1g', nome: 'x', login: sim.pjeLogin }] });"
                "await c.entrar(CREDENCIAIS); const r = await baixarAutos(c, PROCESSO_JEF, { destino: process.argv[1], log: () => {} });"
                "await sim.fechar(); console.log(r.pasta);"
            )
            pasta_js = subprocess.run([NODE, "--input-type=module", "-e", script, destino_js], cwd=RAIZ, capture_output=True,
                                      text=True, encoding="utf-8", check=True).stdout.strip()
            self.assertEqual(indice_py, ler_json(pasta_js, "indice.json"))
            self.assertEqual(pericia_py, ler_json(pasta_js, "pericia.json"))
            with open(os.path.join(pasta_js, "indice.csv"), encoding="utf-8") as a, open(os.path.join(r["pasta"], "indice.csv"), encoding="utf-8") as b:
                self.assertEqual(a.read(), b.read())
            # reindexar sem rede
            ri = baixar_autos(ClienteOffline(r["pasta"]), sim.processos["PROCESSO_JEF"], self.destino, log=silencio)
            self.assertEqual(ri["resumo"].get("ja_baixado"), len(indice_py))
            self.assertEqual(len(reindexar(self.destino)), 1)


@unittest.skipUnless(WINDOWS, "DPAPI só existe no Windows")
class TestSessaoSalva(unittest.TestCase):
    def test_python_grava_e_o_js_le(self):
        pasta = tempfile.mkdtemp(prefix="pdpj-sessao-")
        try:
            a = ArmazemSessao(pasta=pasta)
            s = {"token": "tok-teste", "expiraEm": int(time.time() * 1000) + 3600_000, "tribunal": {"id": "trf5-1g", "nome": "TRF5 – 1º grau"}, "api": "https://x/api"}
            self.assertTrue(a.salvar(s))
            self.assertEqual(a.carregar(), s)
            self.assertNotIn(b"tok-teste", Path(a.arquivo).read_bytes(), "o arquivo é criptografado")
            if NODE:
                script = ("import { criarArmazemSessao } from './src/node/sessao-salva.mjs';"
                          "console.log(JSON.stringify(criarArmazemSessao({ pasta: process.argv[1] }).carregar()));")
                saida = subprocess.run([NODE, "--input-type=module", "-e", script, pasta], cwd=RAIZ, capture_output=True,
                                       text=True, encoding="utf-8", check=True).stdout
                self.assertEqual(json.loads(saida), s, "o JS abre a sessão gravada pelo Python")
                s2 = {**s, "token": "tok-do-js"}
                grava = ("import { criarArmazemSessao } from './src/node/sessao-salva.mjs';"
                         "process.exit(criarArmazemSessao({ pasta: process.argv[1] }).salvar(JSON.parse(process.argv[2])) ? 0 : 1);")
                subprocess.run([NODE, "--input-type=module", "-e", grava, pasta, json.dumps(s2, ensure_ascii=False)], cwd=RAIZ, check=True)
                self.assertEqual(a.carregar(), s2, "o Python abre a sessão gravada pelo JS (com acento)")
            a.salvar({**s, "expiraEm": int(time.time() * 1000) + 1000})
            self.assertIsNone(a.carregar(), "vencendo: descarta")
            self.assertFalse(os.path.exists(a.arquivo))
        finally:
            shutil.rmtree(pasta, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
