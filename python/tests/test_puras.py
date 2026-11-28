"""Funções puras contra teste/vetores.json e o índice de referência gerado pelo JS (teste/referencia/*.json)."""

import base64
import json
import os
import unittest

from simulador import RAIZ  # noqa: F401  (ajusta o sys.path)

import pdpj_login as p

with open(os.path.join(RAIZ, "teste", "vetores.json"), encoding="utf-8") as _f:
    VETORES = json.load(_f)
FIXTURES = ["tjce", "trf5", "jef"]


def ler(nome):
    with open(os.path.join(RAIZ, "teste", "fixtures", nome), encoding="utf-8") as f:
        return json.load(f)


class TestVetores(unittest.TestCase):
    def casos(self, nome, fn):
        for entrada, esperado in VETORES[nome]:
            with self.subTest(nome=nome, entrada=str(entrada)[:80]):
                self.assertEqual(fn(entrada), esperado)

    def test_resposta_mascarada(self): self.casos("respostaMascarada", p.resposta_mascarada)
    def test_html_para_texto(self): self.casos("htmlParaTexto", p.html_para_texto)
    def test_parece_html(self): self.casos("pareceHtml", p.parece_html)
    def test_preparar_texto(self): self.casos("prepararTexto", p.preparar_texto)
    def test_extrair_numeros(self): self.casos("extrairNumeros", p.extrair_numeros)
    def test_uuid_de(self): self.casos("uuidDe", p.uuid_de)
    def test_data_distribuicao(self): self.casos("dataDistribuicao", p.data_distribuicao)
    def test_ler_formulario_kc(self): self.casos("lerFormularioKc", p.ler_formulario_kc)
    def test_limpar_dados_pessoais(self): self.casos("limparDadosPessoais", p.limpar_dados_pessoais)

    def test_extensao_de(self):
        for tipo, b64, esperado in VETORES["extensaoDe"]:
            with self.subTest(tipo=tipo, b64=b64):
                self.assertEqual(p.extensao_de(tipo, base64.b64decode(b64)), esperado)


class TestReferencia(unittest.TestCase):
    def test_indice_igual_ao_do_js(self):
        for nome in FIXTURES:
            with self.subTest(fixture=nome):
                caminho, query = ler(f"{nome}-path.json"), ler(f"{nome}-query.json")
                docs = p.listar_documentos(caminho)
                itens = p.montar_indice(docs, query)
                obtido = {"dataDistribuicao": p.data_distribuicao(caminho),
                          "itens": [{**x, "prefixo": p.nome_base(docs[i], i + 1)["prefixo"]} for i, x in enumerate(itens)]}
                with open(os.path.join(RAIZ, "teste", "referencia", f"{nome}-indice.json"), encoding="utf-8") as f:
                    esperado = json.load(f)
                self.assertEqual(obtido, esperado)

    def test_regra_do_perito(self):
        casos = p.marcar_periciais([
            {"tipo": "Laudo Pericial", "nome": "Laudo Pericial.html", "juntado_por": "PERITO X", "origem_juntada": "movimento", "movimento": "Juntada de Petição de laudo pericial"},
            {"tipo": "Memoriais", "nome": "PEDE ESCLARECIMENTOS AO PERITO.html", "juntado_por": "ADVOGADO Y", "origem_juntada": "movimento", "movimento": "Juntada de Petição de memoriais"},
            {"tipo": "Certidão", "nome": "Certidão - Intimação do perito.html", "juntado_por": "SERVIDOR Z", "origem_juntada": "movimento", "movimento": "Juntada de Certidão"},
            {"tipo": "Documento de Comprovação", "nome": "Esclarecimentos", "juntado_por": "PERITO X", "origem_juntada": "movimento", "movimento": "Juntada de esclarecimentos do perito"},
        ])
        self.assertEqual([x["pericial"] for x in casos], [True, False, False, True])


if __name__ == "__main__":
    unittest.main()
