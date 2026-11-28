# Migrar cada projeto para o pdpj-login

Nenhum projeto foi alterado ainda. Os passos abaixo trocam as cópias locais pela biblioteca, um projeto por vez.
Rode os testes de cada um antes e depois.

## tipagem-medica (`ferramentas/pdpj/`)

O tipagem-medica é a versão mais próxima da biblioteca. A troca é quase mecânica.

1. `npm install github:paulohgss/pdpj-login#v0.1.0` na raiz. Se preferir manter o "não precisa instalar pacotes",
   use `node ..\pdpj-login\bin\vendorizar.mjs --node ferramentas\pdpj\vendor`.
2. Apague `pdpj-local.mjs` e `sessao-salva.mjs`. Em `autos.mjs`, mantenha só `mapearPeritos` (que depende da
   `FICHA.md`, coisa do protocolo deste projeto) e importe o resto:
   ```js
   import { baixarAutos, clienteOffline, paraCsv } from 'pdpj-login/node';
   import { extrairNumeros, listarDocumentos, marcarPericiais } from 'pdpj-login';
   ```
3. `baixar-autos.mjs` vira um invólucro da CLI, que refaz o mapa de peritos no fim:
   ```js
   import { executar } from 'pdpj-login/node/cli';   // ou o caminho da cópia: ./vendor/node/cli-autos.mjs
   import { mapearPeritos } from './autos.mjs';
   await executar(process.argv.slice(2), { aoTerminar: ({ destino }) => mapearPeritos(destino) });
   ```
   O destino padrão da CLI é a pasta atual. O atalho `Baixar autos do PDPJ.cmd` já passa `--destino`.
4. **Sessão:** a pasta padrão passa a ser `%LOCALAPPDATA%\pdpj-login`, e não `%LOCALAPPDATA%\tipagem-medica`. O
   primeiro uso pede login de novo. Use `--sessao` para manter a pasta antiga.
5. **Mudanças visíveis:**
   - o `.pdpj.txt` agora sai sem HTML e com os acentos certos;
   - peças sem binário no PDPJ passam a ser salvas a partir do texto (`baixado_texto`), em vez de ficarem `vazio`;
   - no `indice.json`, `paginas` e `mime` ausentes aparecem como `null` em vez de sumir.
6. `teste/teste-download.mjs` e o simulador passam a viver aqui (`teste/autos.test.mjs`). No tipagem-medica, fica
   só o teste do mapa de peritos.

## relatorio-juridico (`gerador/ferramentas/`)

1. Instale como acima (`npm install …` dentro de `gerador/`).
2. Em `servidor.mjs`, troque `criarClientePdpj` e a função `rotaPdpj` pelas rotas da biblioteca:
   ```js
   import { clienteDoAmbiente, criarRotasPdpj, injetarToken } from 'pdpj-login/node';
   const pdpj = clienteDoAmbiente();                      // lê PDPJ_SSO, PDPJ_API, PDPJ_PORTAL, PDPJ_PJE_LOGIN, PDPJ_ESPERAS
   const rotas = criarRotasPdpj({ cliente: pdpj, token: TOKEN, porta: PORTA });
   // no createServer: if (await rotas(req, res)) return;   e, ao servir HTML: injetarToken(html, TOKEN)
   ```
   A página continua funcionando sem mudanças: a rota aceita o cabeçalho antigo `X-Gerador-Token` e o
   `injetarToken` grava também o `<meta name="gerador-local">`. Há uma rota nova, `texto`, para a Fase 3 (o
   conteúdo das peças).
3. Apague `ferramentas/pdpj-local.mjs` e `teste/simulador-pdpj.mjs`. Em `teste/pdpj-local.test.mjs`, fica só o teste
   do servidor. Ele pode importar o simulador de `pdpj-login/teste/simulador`.
4. Os testes passam `esperas: [0, 0]`. Com o padrão novo (3 → 7 → 15 s), passe também `esperasMascarado: [0, 0]`.

## Égide (Edge Functions, Deno)

O Égide é a origem do fluxo e tem o seu próprio armazenamento (banco, `pdpj_token_cache`, Storage). A biblioteca
não substitui isso. Ela pode substituir as **peças sem estado**, para que uma correção sirva aos quatro projetos:

| No Égide | Na biblioteca |
|---|---|
| `_shared/pdpj-corpo-suspeito.ts` e as funções `is*Body` de `pdpj-fetch.ts` | `respostaMascarada`, `ehErroCodex`, `ehEnvelopeVazio`, `ehPaginaDeGateway` |
| `_shared/html-text.ts`, `looksLikeHtml`, `prepararTextoPdpj` | `htmlParaTexto`, `pareceHtml`, `prepararTexto` |
| `_shared/pdpj-doc-id.ts`, `extractDataDistribuicao` | `uuidDe`, `dataDistribuicao` |
| regras de "juntado por" (HEURISTICAS-juntadoPor.md) | `juntadasPorUuid`, `atribuirJuntadas`, `montarIndice` |

Passos:

1. `node ..\pdpj-login\bin\vendorizar.mjs --js supabase\functions\_shared\pdpj-login`. Essa pasta entra no Git do
   Égide e é carimbada com a versão. O deploy da CLI do Supabase empacota a pasta como qualquer outro `_shared`.
2. Importe com o caminho relativo: `import { respostaMascarada } from '../_shared/pdpj-login/index.mjs'`.
3. Troque uma peça por vez e rode os testes do Égide a cada troca (`pdpj-401-recurso.test.ts` entre eles).
4. O `criarClientePdpj` (login e dança) também roda no Deno. Porém, o `pje-auth` grava a sessão no banco e faz a
   dança dentro de `waitUntil`. Trocar isso é uma decisão à parte, porque muda o caminho validado em produção.

Para atualizar: gere a cópia de novo com a tag nova. Nunca edite a cópia.

## IusPrev (Python, PyInstaller)

1. No venv do projeto: `pip install "git+https://github.com/paulohgss/pdpj-login.git@v0.1.0#subdirectory=python"`.
   Para o `.exe`, o PyInstaller encontra o pacote sozinho: é Python puro, sem dados nem binários. Se preferir não
   depender do pip, use `node bin\vendorizar.mjs --python ..\iusprev\pdpj_login`.
2. Uso mínimo:
   ```python
   from pdpj_login import ClientePdpj, ArmazemSessao, ErroPdpj
   pdpj, sessao = ClientePdpj(), ArmazemSessao()
   if not pdpj.restaurar_sessao(sessao.carregar()):
       pdpj.entrar(cpf=cpf, senha=senha, otp=otp)     # ErroPdpj.codigo diz o que mostrar na tela
       sessao.salvar(pdpj.exportar_sessao())
   processo = pdpj.consultar_processo(numero)
   ```
3. **Transporte:** o padrão é o `http.client` da biblioteca padrão. Se o PJe ou o SSO recusarem o TLS do OpenSSL,
   como faz o INSS, passe `transporte=` com uma função que use o `transporte.py` (curl.exe/Schannel). A assinatura
   é `(metodo, url, cabecalhos, corpo, timeout) -> Resposta(status, [(nome, valor)], bytes)`, e ela **não pode
   seguir redirecionamentos** (no curl, sem `-L`).
4. A interface do IusPrev chama o Python direto, sem servidor. Rode o login numa thread para não travar a janela:
   cada chamada leva alguns segundos, e as esperas entre tentativas, até 30 s.

## Validação no PDPJ real

O simulador reproduz o que já se sabe. A biblioteca **ainda não rodou contra o PDPJ real**. Antes de migrar o
primeiro projeto, rode uma vez com um processo próprio:

```powershell
node bin\pdpj-autos.mjs <processo próprio> --destino "%TEMP%\pdpj-validacao" --texto
```

Confira:
1. o login com OTP e a mensagem de "conectado";
2. que os PDFs abrem e têm o mesmo tamanho dos baixados pelo tipagem-medica no mesmo processo;
3. que nenhuma peça ficou `indisponivel` (se ficou, o Referer com `dataDistribuicao` merece um olhar);
4. que o `.pdpj.txt` está legível e acentuado;
5. que o `indice.csv` é igual ao do tipagem-medica, menos as diferenças esperadas (item 5 da seção do
   tipagem-medica).

Se tudo bater, publique a tag `v0.1.0` como validada no CHANGELOG.
