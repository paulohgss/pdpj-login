"""Login, dança, consultas e downloads (pdpj_login.cliente) contra o simulador — os mesmos casos de teste/cliente.test.mjs."""

import time
import unittest

from simulador import Simulador, precisa_node

from pdpj_login import ClientePdpj, ErroPdpj

HREF = "/processos/02012345620258060154/documentos/b0000000-0000-4000-8000-000000000001"


@precisa_node
class TestCliente(unittest.TestCase):
    def falha(self, codigo, fn, *a, **k):
        with self.assertRaises(ErroPdpj) as ctx:
            fn(*a, **k)
        self.assertEqual(ctx.exception.codigo, codigo)
        return ctx.exception

    def test_login_danca_e_consulta_sem_dados_pessoais(self):
        with Simulador() as sim:
            c = sim.cliente()
            self.assertFalse(c.estado()["conectado"])
            self.assertEqual(c.estado()["padrao"], "trf5-1g")
            e = c.entrar(cpf="000.111.222-33", senha=sim.credenciais["senha"], otp="123 456")
            self.assertTrue(e["conectado"])
            self.assertEqual(e["tribunal"], {"id": "trf5-1g", "nome": "TRF5 – 1º grau"})
            reg = sim.reg()
            self.assertEqual(reg["inicios"], ["pje-trf5-1g"], "o login começa pelo PJe")
            self.assertEqual(reg["dancas"], 1)
            self.assertEqual(reg["retornosAoPje"], 0)
            self.assertTrue(e["expiraEm"].endswith("Z"))
            r = c.consultar_processo(sim.processos["PROCESSO"])
            self.assertTrue(r["query"] and r["path"])
            import json
            txt = json.dumps(r, ensure_ascii=False)
            for pii in ["12345678909", "9876543210", "11111111111", "29979036000140", '"login"', '"oab"', "documentosPrincipais"]:
                self.assertNotIn(pii, txt)
            cab = sim.reg()["cabecalhos"]
            q = next(h for h in cab if "numeroProcesso" in h["url"])
            p = next(h for h in cab if "/processos/" in h["url"])
            self.assertEqual(q["skip"], "true")
            self.assertEqual(p["referer"], f"{sim.info['portal']}/consulta/autosdigitais?processo=02012345620258060154")

    def test_mensagens_de_erro_do_login(self):
        with Simulador() as sim:
            c, cr = sim.cliente(), sim.credenciais
            self.falha("credenciais", c.entrar, cpf=cr["cpf"], senha="errada", otp=cr["otp"])
            self.falha("otp_invalido", c.entrar, cpf=cr["cpf"], senha=cr["senha"], otp="000000")
            self.falha("otp_necessario", c.entrar, cpf=cr["cpf"], senha=cr["senha"])
            self.falha("cpf_invalido", c.entrar, cpf="123", senha="x")
            self.falha("tribunal_invalido", c.entrar, **cr, tribunal="tjxx")
            self.assertFalse(c.estado()["conectado"])

    def test_sem_otp_auto_submit_e_pje_fora_do_ar(self):
        with Simulador(comOtp=False) as sim:
            self.assertTrue(sim.cliente().entrar(cpf=sim.credenciais["cpf"], senha=sim.credenciais["senha"])["conectado"])
        with Simulador(autoSubmit=True) as sim:
            self.assertTrue(sim.cliente().entrar(**sim.credenciais)["conectado"])
            self.assertEqual(sim.reg()["autoEnvios"], 1)
        with Simulador(pjeForaDoAr=True) as sim:
            self.falha("pje_indisponivel", sim.cliente().entrar, **sim.credenciais)

    def test_danca_recusada(self):
        with Simulador(recusarDanca=True) as sim:
            c = sim.cliente()
            self.falha("danca_recusada", c.entrar, **sim.credenciais)
            self.assertFalse(c.estado()["conectado"])

    def test_regressao_comecar_pelo_portal(self):
        with Simulador() as sim:
            from urllib.parse import urlencode
            i = sim.info
            portal = f"{i['sso']}/protocol/openid-connect/auth?" + urlencode(
                {"client_id": "portalexterno-frontend", "redirect_uri": i["portal"], "response_type": "code", "scope": "openid profile email"})
            direto = ClientePdpj(sso=i["sso"], api=i["api"], portal=i["portal"], tribunais=[{"id": "x", "nome": "portal", "login": portal}], esperas=(0, 0))
            self.falha("credenciais", direto.entrar, **sim.credenciais)

    def test_consultas(self):
        with Simulador(mascararPrimeira=True) as sim:
            c = sim.cliente()
            self.falha("sem_sessao", c.consultar_processo, sim.processos["PROCESSO"])
            c.entrar(**sim.credenciais)
            self.falha("numero_invalido", c.consultar_processo, "123")
            self.falha("sem_acesso", c.consultar_processo, sim.processos["SIGILOSO"])
            self.assertTrue(c.estado()["conectado"], "403 de processo não derruba a sessão")
            self.falha("nao_encontrado", c.consultar_processo, "0000001-00.2020.8.06.0001")
            self.assertTrue(c.consultar_processo(sim.processos["PROCESSO"])["path"])
            self.assertEqual(sim.reg()["chamadasPath"], 2)

    def test_binario_com_data_distribuicao_e_mascarado(self):
        with Simulador(exigirDataDistribuicao=True, mascararBinario=True, binarioAusente=["b0000000-0000-4000-8000-000000000002"]) as sim:
            c = sim.cliente()
            c.entrar(**sim.credenciais)
            num = sim.processos["PROCESSO"]
            self.falha("indisponivel", c.baixar_arquivo, f"{HREF}/binario", num)
            arq = c.baixar_arquivo(f"{HREF}/binario", num, data_distribuicao="2025-02-10T09:12:44.120")
            self.assertTrue(arq["bytes"].startswith(b"%PDF"))
            h = sim.reg()["cabecalhos"][-1]
            self.assertTrue(h["referer"].endswith("&dataDistribuicao=20250210091244"))
            self.assertTrue(h["accept"].startswith("application/pdf"))
            ausente = "/processos/02012345620258060154/documentos/b0000000-0000-4000-8000-000000000002/binario"
            self.assertIsNone(c.baixar_arquivo(ausente, num, data_distribuicao="20250210091244"))

    def test_texto_limpo_e_bearer_so_para_a_api(self):
        with Simulador() as sim:
            c = sim.cliente()
            c.entrar(**sim.credenciais)
            t = c.baixar_texto(f"{HREF}/texto", sim.processos["PROCESSO"])
            self.assertTrue(t["html"])
            self.assertEqual(t["texto"], "Texto do documento b0000000-0000-4000-8000-000000000001: concessão do benefício\nSegunda linha")
            self.falha("resposta_invalida", c.baixar_arquivo, "https://exemplo.invalid/documentos/x/binario", sim.processos["PROCESSO"])

    def test_exportar_e_restaurar(self):
        with Simulador() as sim:
            a = sim.cliente()
            a.entrar(**sim.credenciais)
            s = a.exportar_sessao()
            self.assertEqual(sorted(s), ["api", "expiraEm", "token", "tribunal"])
            b = sim.cliente()
            self.assertTrue(b.restaurar_sessao(s))
            self.assertTrue(b.consultar_processo(sim.processos["PROCESSO"])["path"])
            self.assertFalse(b.restaurar_sessao({**s, "expiraEm": int(time.time() * 1000) + 1000}))
            self.assertFalse(b.restaurar_sessao({**s, "api": "https://outra/api"}))

    def test_transporte_plugavel(self):
        with Simulador() as sim:
            vistos = []
            from pdpj_login import transporte_padrao

            def espiao(metodo, url, cab, corpo, timeout):
                vistos.append(url)
                return transporte_padrao(metodo, url, cab, corpo, timeout)

            c = sim.cliente(transporte=espiao)
            c.entrar(**sim.credenciais)
            self.assertTrue(any("/protocol/openid-connect/token" in u for u in vistos))


if __name__ == "__main__":
    unittest.main()
