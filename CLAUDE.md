# pdpj-login — instruções para agentes

Biblioteca compartilhada (privada) de login no PJe/SSO do CNJ e acesso ao PDPJ. Consumidores: Égide (Deno, cópia
vendorizada), IusPrev (Python), relatorio-juridico e tipagem-medica (Node). Leia o README.md antes de mudar algo.

- **Paridade JS ↔ Python é obrigatória.** Toda mudança em `src/` tem a mesma mudança em `python/pdpj_login/`, e
  vice-versa. As regras puras começam por `teste/vetores.json`. Mudança no índice exige rodar `npm run referencia`
  e conferir o diff de `teste/referencia/`.
- Antes de concluir, rode as duas suítes: `npm test` e `npm run test:python`.
- O núcleo (`src/*.mjs`) só usa APIs web (fetch, URL, Uint8Array, TextDecoder), porque precisa rodar no Deno. Nada
  de `node:*` nem `Buffer` fora de `src/node/`.
- O pacote Python usa só a biblioteca padrão: ele é empacotado no .exe do IusPrev.
- Dados reais nunca entram no repositório. Fixtures são escritas à mão, com valores inventados.
- Não registre CPF, senha nem token em log ou mensagem de erro (`detalhe` é técnico, sem dado pessoal).
- Mudança no fluxo de login: anote no CHANGELOG que precisa de validação no PJe real.
- Comentários e mensagens em português, como no resto do código.
