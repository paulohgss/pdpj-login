# pdpj-login

Login do advogado no PJe/SSO do CNJ e acesso ao **PDPJ** (Portal de Serviços do CNJ): consulta de processos,
download das peças (PDF/HTML) e do **texto que o PDPJ já extraiu** de cada peça.

É a **fonte única** de um código que estava copiado em três lugares: Égide (`pje-auth`, `pdpj-token`,
`pdpj-fetch`), `relatorio-juridico/gerador/ferramentas/pdpj-local.mjs` e `tipagem-medica/ferramentas/pdpj/`. A
comparação entre as três e o que foi aproveitado de cada uma estão em [docs/COMPARACAO.md](docs/COMPARACAO.md).

| Pacote | Para quem | Roda em |
|---|---|---|
| `pdpj-login` (JS, `src/`) | Égide, relatorio-juridico, tipagem-medica | Node 20+, Deno, Bun (núcleo sem dependências) |
| `pdpj-login/node` (JS, `src/node/`) | ferramentas locais | Node: autos em disco, sessão salva (DPAPI), rotas HTTP, CLI `pdpj-autos` |
| `pdpj_login` (Python, `python/`) | IusPrev | Python 3.9+, só biblioteca padrão (cabe no PyInstaller) |

Os dois lados têm a mesma API, os mesmos códigos de erro e o mesmo formato de sessão salva, e são testados contra
o **mesmo simulador** e os **mesmos vetores**. Um login feito numa ferramenta vale para as outras nesta máquina,
até vencer (cerca de 8 h).

## Instalar

O repositório é privado. As instalações usam a sua credencial do Git (a mesma do `git clone`). Sempre fixe uma tag.

```powershell
# Node (relatorio-juridico, tipagem-medica)
npm install github:paulohgss/pdpj-login#v0.1.0

# Python (IusPrev): só biblioteca padrão
pip install "git+https://github.com/paulohgss/pdpj-login.git@v0.1.0#subdirectory=python"

# Égide (Edge Functions/Deno) ou qualquer projeto que prefira uma cópia carimbada, sem dependência:
node bin/vendorizar.mjs --js     ..\egide\supabase\functions\_shared\pdpj-login
node bin/vendorizar.mjs --python ..\iusprev\pdpj_login
```

Como migrar cada projeto: [docs/MIGRACAO.md](docs/MIGRACAO.md).

## Usar

### JavaScript

```js
import { criarClientePdpj, listarDocumentos, dataDistribuicao } from 'pdpj-login';

const pdpj = criarClientePdpj();                       // tribunais: PJE_TRIBUNAIS (TRF5 1º grau, 2º grau, Turma Recursal)
await pdpj.entrar({ cpf, senha, otp, tribunal: 'trf5-1g' });
const r = await pdpj.consultarProcesso('0016631-16.2025.4.05.8100');    // { numero, query (②), path (③) }, sem CPF/OAB/login
const opcoes = { dataDistribuicao: dataDistribuicao(r.path) };
for (const d of listarDocumentos(r.path)) {                              // todas as instâncias, sem as cópias da Turma
  const arq = await pdpj.baixarArquivo(d.hrefBinario, r.numero, opcoes); // { bytes: Uint8Array, tipo } | null
  const txt = d.hrefTexto && await pdpj.baixarTexto(d.hrefTexto, r.numero, opcoes); // { texto (limpo), bruto, html } | null
}
```

Os autos inteiros vão para o disco, já com o índice:

```js
import { baixarAutos, criarArmazemSessao } from 'pdpj-login/node';
const sessao = criarArmazemSessao();                   // %LOCALAPPDATA%\pdpj-login, criptografada com a DPAPI
if (!pdpj.restaurarSessao(sessao.carregar())) { await pdpj.entrar({ cpf, senha, otp }); sessao.salvar(pdpj.exportarSessao()); }
const r = await baixarAutos(pdpj, numero, { destino: 'C:\\casos', comTexto: true });
```

### Python

```python
from pdpj_login import ClientePdpj, ArmazemSessao, baixar_autos, ErroPdpj

pdpj = ClientePdpj()               # transporte=... para trocar o HTTP (ex.: curl.exe do IusPrev)
sessao = ArmazemSessao()           # %LOCALAPPDATA%\pdpj-login, a mesma pasta das ferramentas JS
if not pdpj.restaurar_sessao(sessao.carregar()):
    pdpj.entrar(cpf=cpf, senha=senha, otp=otp)
    sessao.salvar(pdpj.exportar_sessao())
r = baixar_autos(pdpj, "0016631-16.2025.4.05.8100", destino=r"C:\casos", com_texto=True)
```

### Linha de comando

```powershell
npx pdpj-autos 0016631-16.2025.4.05.8100 --destino "C:\casos" --texto
npx pdpj-autos --lista lista.csv --destino "C:\casos" --texto   # qualquer arquivo com números CNJ
npx pdpj-autos --reindexar --destino "C:\casos"                 # refaz índices e nomes, sem acessar o PDPJ
npx pdpj-autos --help
```

O login (CPF, senha e código do autenticador) é pedido uma vez e a sessão fica salva por cerca de 8 h. Entre um
processo e o próximo há uma espera mínima de 60 s, que vale também entre execuções (`--intervalo`).

## O que é gravado em disco

```
<destino>/<número do processo>/
├── processo.json   metadados do PDPJ (② e ③), já SEM CPF/CNPJ, OAB e logins
├── indice.json     um item por peça: ordem, data, id no PJe, tipo, nome, JUNTADO POR, movimento, pericial, grau,
├── indice.csv      páginas, arquivo, texto, status   (o CSV abre direto no Excel: ";" e BOM)
├── pericia.json    documentos da perícia judicial e o perito provável
└── autos/
    ├── 001_2025-02-10_81999990_peticao_inicial.pdf
    ├── 001_2025-02-10_81999990_peticao_inicial.pdpj.txt   (com --texto: o texto do PDPJ, já sem HTML)
    └── _fora_do_indice/   arquivos que saíram do índice (ex.: cópias da Turma Recursal); nada é apagado
```

**Status:** `baixado`, `baixado_texto` (o PDPJ não tem o binário, então a peça foi salva a partir do texto),
`ja_baixado`, `filtrado`, `vazio`, `sem_href`, `sem_acesso` (peça sigilosa), `indisponivel`, `rede`.

A regra de cada coluna (quem juntou, anexos, petição inicial, perícia, duplicatas entre instâncias) está nos
comentários de [src/documentos.mjs](src/documentos.mjs).

## Erros

Toda falha é um `ErroPdpj` com `codigo` estável e uma mensagem que diz a causa: `credenciais`, `otp_necessario`,
`otp_invalido`, `danca_recusada`, `pje_indisponivel`, `tela_inesperada`, `token`, `rede`, `sem_sessao`,
`numero_invalido`, `sem_acesso`, `nao_encontrado`, `indisponivel`, `resposta_invalida`, `cpf_invalido`,
`tribunal_invalido`. O texto de cada um está em `MENSAGENS`.

`sem_acesso` (401/403) numa consulta **não derruba a sessão**: pode ser só segredo de justiça (lição #2189 do Égide).

## Segurança e LGPD

- A senha só existe durante `entrar()` e nunca é gravada.
- A sessão exportada contém só o Bearer, a validade, o tribunal e a API. Em disco, ela fica criptografada com a
  DPAPI do Windows (só o seu usuário, nesta máquina, consegue abrir), fora das pastas dos projetos.
- CPF/CNPJ, OAB e logins são removidos das respostas antes de chegar a quem chama.
- O Bearer só vai para a própria API do PDPJ: um `href` de outro endereço é recusado.
- As rotas HTTP locais (`criarRotasPdpj`) exigem um código secreto e Host local, e nunca registram o corpo em log.
- Os autos baixados são dados pessoais (às vezes de saúde): ficam na máquina de quem baixou.

## Testes

```powershell
npm test               # JS: simulador de PJe + SSO + API, vetores e índice de referência
npm run test:python    # Python: o mesmo simulador (precisa do Node), os mesmos vetores e a comparação com o JS
```

Nenhum teste usa credencial ou dado real: os payloads de `teste/fixtures/` são fictícios, escritos à mão com a
estrutura real.

## Manutenção: a regra de ouro

**Toda mudança vale para os dois lados.** Mude o JS e o Python juntos. Se for uma regra de leitura (texto, erro
mascarado, documentos), comece por `teste/vetores.json`. Se mudar o índice, rode `npm run referencia` e confira o
diff. A CI roda as duas suítes. Depois publique uma tag nova (`v0.x.y`) e anote no [CHANGELOG.md](CHANGELOG.md).

Mudanças no fluxo de login exigem uma nova validação manual no PJe real (o simulador só reproduz o que já se sabe).
Validações feitas até aqui: login e consulta no TRF5 1º grau em 11/11/2026 (relatorio-juridico); download de 68
peças de um processo próprio e de um processo de terceiro com fase na Turma Recursal em 28/11/2026 (tipagem-medica).
O código desta biblioteca, com as melhorias, **ainda não rodou contra o PDPJ real**. Veja o roteiro em
[docs/MIGRACAO.md](docs/MIGRACAO.md#validação-no-pdpj-real).
