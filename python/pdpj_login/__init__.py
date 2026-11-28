"""
pdpj_login — login do advogado no PJe/SSO do CNJ e acesso ao PDPJ (consulta, peças e texto extraído), em Python
puro (só biblioteca padrão). Espelho do pacote JS deste mesmo repositório; ver README.md na raiz.
"""

from ._http import Resposta, transporte_padrao
from .autos import ClienteOffline, baixar_autos, gravar_indice, para_csv, reindexar
from .cliente import MENSAGENS, PDPJ_PADRAO, PJE_TRIBUNAIS, UA, ClientePdpj, ErroPdpj, ler_formulario_kc, limpar_dados_pessoais
from .corpo_suspeito import eh_envelope_vazio, eh_erro_codex, eh_pagina_de_gateway, resposta_mascarada
from .documentos import (
    COLUNAS_INDICE, JANELA_ANEXO_MS, NAO_PERICIAL, PERICIAL, atribuir_juntadas, data_distribuicao, digitos, eh_pericial,
    extensao_de, extrair_numeros, juntadas_por_uuid, listar_documentos, marcar_periciais, mascara_cnj, montar_indice,
    nome_base, raiz_processo, resumir_pericia, slug, uuid_de,
)
from .html_texto import decodificar_entidades, html_para_texto, parece_html, preparar_texto
from .sessao_salva import ArmazemSessao, pasta_padrao

__version__ = "0.1.0"
