# Changelog

## 0.1.0 — 28/11/2026

Primeira versão: junta as três cópias do login no PDPJ (Égide, relatorio-juridico e tipagem-medica) num lugar só,
com um pacote JS e um pacote Python equivalentes. O que veio de cada uma e o que mudou está em
[docs/COMPARACAO.md](docs/COMPARACAO.md).

- Login PJe → SSO do CNJ → dança → Bearer do PDPJ, consultas ② e ③, download do binário e do texto das peças.
- Autos em disco com índice, "juntado por", perícia, duplicatas entre instâncias, retomada e reindexação sem rede.
- Do Égide:
  - downloads: Referer com `dataDistribuicao`, `Accept` por tipo, repetição do erro mascarado e esperas mais
    longas;
  - texto limpo (HTML → texto) e fallback para o texto quando o binário não existe;
  - login: auto-submit, `kc-otp-login-form`, realm em outro host e `pje_indisponivel`.
- Correções:
  - acento corrompido na sessão salva;
  - Bearer enviado para um href de outro endereço;
  - 4xx gravado como peça;
  - arquivo pela metade contado como baixado.
- Sessão salva compartilhada entre JS e Python (`%LOCALAPPDATA%\pdpj-login`, DPAPI).
- CLI `pdpj-autos` e `bin/vendorizar.mjs`.

**Ainda não validada no PDPJ real.** O login e o download que serviram de base foram validados (11/11 e
28/11/2026), mas as mudanças acima só rodaram contra o simulador. Roteiro em
[docs/MIGRACAO.md](docs/MIGRACAO.md#validação-no-pdpj-real).
