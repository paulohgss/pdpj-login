# Comparação das três implementações (28/11/2026)

Antes desta biblioteca, o login no PDPJ existia em três lugares:

| | Égide | relatorio-juridico | tipagem-medica |
|---|---|---|---|
| Onde | `supabase/functions/pje-auth`, `_shared/pdpj-token.ts`, `_shared/pdpj-fetch.ts` (Deno, servidor) | `gerador/ferramentas/pdpj-local.mjs` (Node, local) | `ferramentas/pdpj/` (Node, local) |
| Origem | original | porte do Égide | **cópia** do relatorio-juridico |
| Login PJe → SSO → dança | sim | sim (validado no TRF5 em 11/11/2026) | igual ao relatorio-juridico, linha por linha |
| Consulta ② e ③ | sim | sim | sim |
| Download do binário | sim, com fallback para o texto | não | sim (`baixarArquivo`) |
| Texto extraído pelo PDPJ | sim, limpo (HTML → texto) | não | sim, mas **cru** (HTML com entidades) |
| Autos em disco, índice, "juntado por", perícia | parcial (no banco) | não | sim (validado em 28/11/2026) |
| Sessão salva entre execuções | banco (`pdpj_token_cache`) | não (memória) | DPAPI do Windows |

**Conclusão:** o login era o mesmo nos três. O tipagem-medica é a versão mais completa do lado local, porque
acrescentou o download, a sessão salva e o `autos.mjs`. O Égide tinha proteções de download que nenhum dos dois
portes locais copiou. A biblioteca parte do tipagem-medica e acrescenta as proteções do Égide.

## O que veio de cada uma

**Do relatorio-juridico / tipagem-medica (base):** o fluxo de login inteiro, com o porte estrito do Keycloak
(cookies por domínio, entidades decodificadas nos campos hidden, dança imediata, verificação de que o código é do
portal), os testes de regressão, o simulador e as rotas HTTP locais com código secreto.

**Do tipagem-medica:** download de peças, `exportarSessao`/`restaurarSessao`, sessão DPAPI, intervalo mínimo entre
processos, e todas as regras do `autos.mjs`: duplicatas entre instâncias, "juntado por" com herança nos anexos,
petição inicial, perícia, extensão pelo conteúdo, retomada, `_fora_do_indice` e reindexação sem rede.

**Do Égide (melhorias que faltavam nos portes locais):**

1. **Referer com `dataDistribuicao`** nos downloads. O Codex valida o Referer
   `…/autosdigitais?processo={cnj}&dataDistribuicao={yyyymmddhhmmss}`, e sem a data pode devolver o 401 mascarado
   em HTTP 200 (`pdpj-fetch.ts`).
2. **`Accept` por tipo de pedido**: PDF para o binário, HTML/texto para o texto (o Codex negocia o tipo).
3. **Repetição própria para o erro mascarado do binário** (3 → 7 → 15 → 30 s). A repetição por status não o vê,
   porque ele vem com status 200. O texto, que é auxiliar, usa só as esperas curtas.
4. **Esperas entre tentativas como as do Égide** (3 → 7 → 15 s). Os portes usavam 1,5 → 4 s.
5. **Detecção mais ampla do envelope de erro**: qualquer `"code":4xx` com `"message"`, e não só o 404. Antes, a
   checagem do binário só olhava corpos abaixo de 2.000 bytes e de tipo diferente de PDF. Agora ela olha também
   `text/*`, JSON e HTML de qualquer tamanho, e todo corpo abaixo de 256 bytes.
6. **Fallback para o texto**: se o PDPJ não tem o binário (envelope "não encontrado"), a peça é salva a partir do
   `/texto` (status `baixado_texto`), como faz o `pdpj-sync-detail`.
7. **Texto limpo**: HTML → texto com todas as entidades acentuadas e sem byte nulo (`html-text.ts` e `looksLikeHtml`).
   No Égide, 407 de 1.075 textos tinham entidade literal antes dessa correção.
8. **Login**: página do Keycloak que só reenvia campos hidden (auto-submit), id `kc-otp-login-form`, realm de SSO
   em outro host (`/realms/…`) e erro próprio para o PJe/SSO fora do ar (`pje_indisponivel`), em vez de "tela
   inesperada".

Do Égide **não** vieram, de propósito:
- o `j_security_check`: é o PJe sem Keycloak, e por ele não se chega ao token do PDPJ;
- o cookie jar global, que manda todos os cookies para todos os hosts (o porte por domínio é mais estrito e foi o
  validado);
- a gravação em banco.

Também não existe `refresh_token`, nem no Égide: token vencido exige novo login com OTP.

## Correções novas (não estavam em nenhuma das três)

- **Sessão salva com acento corrompido** (tipagem-medica): o texto passava pelo pipe do PowerShell, que usa a
  página de código do console. "TRF5 – 1º grau" voltava trocado. Agora só passa base64 pelo pipe.
- **Bearer para outro endereço**: `baixarArquivo` aceitava um href absoluto qualquer e mandava o token junto. Agora
  só aceita a origem da API.
- **4xx inesperado gravado como peça**: um 400/410 no download caía no caminho de sucesso e virava arquivo. Agora
  vira o erro `resposta_invalida`.
- **Download interrompido**: um arquivo pela metade contava como "já baixado" na rodada seguinte. Agora a gravação
  é atômica (`.part` + rename).

## Tribunais

O `pje_config` do Égide só tem o **TRF5** (1º grau, 2º grau e Turma Recursal), e nenhuma migração o preenche: os
endereços reais estão só no banco de produção. A lista `PJE_TRIBUNAIS` tem os mesmos três. Para outro tribunal com
PJe no SSO do CNJ, passe `tribunais` ao criar o cliente e valide no real.
