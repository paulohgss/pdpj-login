/**
 * src/node/sessao-salva.mjs — guarda a sessão do PDPJ entre execuções, para não fazer login a cada vez.
 *
 * O quê: só o token (Bearer), a validade (~8 h), o tribunal e a API. A senha NUNCA é gravada.
 * Onde: %LOCALAPPDATA%\pdpj-login\pdpj-sessao.dat (ou `pasta`, ou a variável PDPJ_SESSAO_DIR) — fora dos projetos.
 *       A pasta padrão é a MESMA para todos os programas que usam esta biblioteca (JS e Python): um login vale para
 *       todos nesta máquina, até vencer. Passe outra `pasta` para isolar um programa.
 * Como: criptografado com a DPAPI do Windows (escopo do usuário atual) — só o seu usuário do Windows, nesta
 *       máquina, consegue abrir. A criptografia é feita pelo Windows PowerShell; o conteúdo passa por stdin, nunca
 *       pela linha de comando. Fora do Windows, a sessão não é gravada (vale só enquanto o processo estiver vivo).
 *       O arquivo é o base64 do blob da DPAPI — o pacote Python (sessao_salva.py) lê e grava o mesmo formato.
 *
 * Também guarda (sem criptografia, não é segredo) a hora do último processo consultado, para respeitar um intervalo
 * mínimo entre processos mesmo entre execuções diferentes.
 *
 * Origem: ferramentas/pdpj/sessao-salva.mjs do tipagem-medica.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const PASTA_PADRAO = () => process.env.PDPJ_SESSAO_DIR
  || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'pdpj-login');

// Pelo pipe só passa base64 (ASCII): o console do PowerShell usa a página de código OEM, e texto com acento ("1º
// grau") chegava corrompido nos dois sentidos (defeito da versão do tipagem-medica). O blob guarda os bytes UTF-8.
const PROTEGER = 'Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); '
  + '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,"CurrentUser"))';
const ABRIR = 'Add-Type -AssemblyName System.Security; $s=[Console]::In.ReadToEnd().Trim(); '
  + '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($s),$null,"CurrentUser"))';
const paraB64 = texto => Buffer.from(texto, 'utf8').toString('base64');
const deB64 = b64 => Buffer.from(b64, 'base64').toString('utf8');

function powershell(script, entrada) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { input: entrada, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (r.status !== 0) throw new Error((r.stderr || 'falha no PowerShell').trim().split('\n')[0]);
  return r.stdout.trim();
}

/**
 * Armazém da sessão. Opções: { pasta, arquivo = 'pdpj-sessao.dat', margemMs = 5 min, windows }.
 * `windows: false` desliga a gravação (útil em testes fora do Windows).
 */
export function criarArmazemSessao({ pasta = PASTA_PADRAO(), arquivo = 'pdpj-sessao.dat', margemMs = 5 * 60000, windows = process.platform === 'win32' } = {}) {
  const ARQ = path.join(pasta, arquivo);
  const ULTIMO = path.join(pasta, 'ultimo-processo.txt');

  /** Grava a sessão criptografada (o que exportarSessao() devolve). true se gravou. */
  function salvar(sessao) {
    if (!windows || !sessao) return false;
    try { mkdirSync(pasta, { recursive: true }); writeFileSync(ARQ, powershell(PROTEGER, paraB64(JSON.stringify(sessao)))); return true; }
    catch { return false; }
  }
  /** Lê a sessão salva; null se não houver, se vencer em menos de `margemMs` ou se não der para abrir. */
  function carregar() {
    if (!windows || !existsSync(ARQ)) return null;
    try {
      const s = JSON.parse(deB64(powershell(ABRIR, readFileSync(ARQ, 'utf8'))));
      if (!(s.expiraEm > Date.now() + margemMs)) { apagar(); return null; }
      return s;
    } catch { apagar(); return null; }
  }
  function apagar() { try { rmSync(ARQ, { force: true }); } catch { /* nada */ } }
  /** Hora (ms) do último processo consultado no PDPJ, em qualquer execução; 0 se não houver. */
  function ultimoProcesso() { try { return Number(readFileSync(ULTIMO, 'utf8')) || 0; } catch { return 0; } }
  function marcarProcesso(quando = Date.now()) { try { mkdirSync(pasta, { recursive: true }); writeFileSync(ULTIMO, String(quando)); } catch { /* nada */ } }

  return { salvar, carregar, apagar, ultimoProcesso, marcarProcesso, arquivo: ARQ };
}
