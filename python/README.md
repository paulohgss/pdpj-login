# pdpj_login (Python)

Espelho Python do pacote JS deste repositório. Faz o login do advogado no PJe/SSO do CNJ e dá acesso ao PDPJ
(consulta, peças e texto extraído). Usa só a biblioteca padrão.

```powershell
pip install "git+https://github.com/paulohgss/pdpj-login.git@v0.1.0#subdirectory=python"
```

A documentação completa está no [README da raiz](../README.md), e a integração com o IusPrev em
[docs/MIGRACAO.md](../docs/MIGRACAO.md#iusprev-python-pyinstaller). Os testes ficam em `tests/` e precisam do Node,
que sobe o mesmo simulador dos testes JS:

```powershell
python -m unittest discover -s python/tests
```
