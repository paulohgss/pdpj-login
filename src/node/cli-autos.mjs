/**
 * src/node/cli-autos.mjs — o comando `pdpj-autos`: baixa pelo PDPJ os autos de um ou vários processos.
 *
 * Uso (no PowerShell ou no cmd; no Git Bash/mintty a senha pode aparecer ao digitar):
 *   pdpj-autos 0016631-16.2025.4.05.8100 --destino "C:\casos"
 *   pdpj-autos --lista lista.csv --destino "C:\casos" --texto
 *
 * Opções:
 *   --lista <arquivo>     lê os números CNJ de qualquer arquivo de texto ou CSV
 *   --destino <pasta>     pasta base; cada processo vai para <destino>/<número>/autos   (padrão: pasta atual)
 *   --tribunal <id>       por qual PJe entrar: trf5-1g (padrão), trf5-2g, trf5-tt
 *   --texto               também salva o texto que o PDPJ extrai de cada peça (.pdpj.txt, já sem HTML)
 *   --filtro <regex>      só baixa documentos cujo "tipo nome" casa com a regex (ex.: "laudo|atestado|per[ií]cia")
 *   --intervalo <seg>     espera mínima entre um processo e o próximo (padrão: 60), também entre execuções
 *   --sessao <pasta>      onde guardar a sessão (padrão: %LOCALAPPDATA%\pdpj-login, compartilhada)
 *   --reindexar           refaz índices e nomes dos processos já baixados em --destino, sem acessar o PDPJ
 *   --json                no fim, imprime o resumo em JSON (uma linha)
 *   --sair                apaga a sessão salva (a próxima execução pede login)
 *
 * Login: pede CPF, senha (oculta) e o código do autenticador UMA vez; a sessão (~8 h) fica salva criptografada
 * (DPAPI do Windows) e é reaproveitada nas próximas execuções. A senha nunca é gravada. O CPF pode vir de PDPJ_CPF.
 *
 * Origem: ferramentas/pdpj/baixar-autos.mjs do tipagem-medica.
 */
import readline from 'node:readline';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PJE_TRIBUNAIS } from '../cliente.mjs';
import { extrairNumeros } from '../documentos.mjs';
import { baixarAutos, reindexar } from './autos.mjs';
import { criarArmazemSessao } from './sessao-salva.mjs';
import { clienteDoAmbiente } from './ambiente.mjs';

export const AJUDA = readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].replace(/^\/\*\*\n|^ \* ?/gm, '');

export function lerArgs(argv, env = process.env) {
  const o = { numeros: [], destino: process.cwd(), tribunal: 'trf5-1g', texto: false, filtro: null,
    intervalo: Number(env.PDPJ_INTERVALO ?? 60), sair: false, sessao: undefined, reindexar: false, json: false, ajuda: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--lista') o.numeros.push(...extrairNumeros(readFileSync(argv[++i], 'utf8')));
    else if (a === '--destino') o.destino = path.resolve(argv[++i]);
    else if (a === '--tribunal') o.tribunal = argv[++i];
    else if (a === '--texto') o.texto = true;
    else if (a === '--filtro') o.filtro = new RegExp(argv[++i], 'i');
    else if (a === '--intervalo') o.intervalo = Number(argv[++i]);
    else if (a === '--sessao') o.sessao = path.resolve(argv[++i]);
    else if (a === '--reindexar') o.reindexar = true;
    else if (a === '--json') o.json = true;
    else if (a === '--sair' || a.toLowerCase() === 'sair') o.sair = true;
    else if (a === '-h' || a === '--help') o.ajuda = true;
    else o.numeros.push(...extrairNumeros(a));
  }
  o.numeros = [...new Set(o.numeros)];
  return o;
}

/** Um único leitor de terminal para todo o login (abrir e fechar um por pergunta pausa a entrada). */
function criarTerminal() {
  let rl = null, mudo = false;
  function perguntar(pergunta, oculto = false) {
    if (!rl) {
      rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
      rl._writeToOutput = s => { if (!mudo) rl.output.write(s); };
    }
    return new Promise(resolve => {
      mudo = false;
      rl.question(pergunta, resposta => { if (oculto) { mudo = false; process.stdout.write('\n'); } resolve(resposta.trim()); });
      mudo = oculto;  // a pergunta já foi escrita; daqui em diante o que for digitado não aparece
    });
  }
  const fechar = () => { if (rl) { rl.close(); rl = null; } };
  return { perguntar, fechar };
}

const dormir = ms => new Promise(r => setTimeout(r, ms));

/**
 * Executa o comando. `ganchos.aoTerminar({ destino, resultados })` roda no fim (ex.: o tipagem-medica refaz o mapa
 * de peritos). `ganchos.cliente` substitui o cliente (testes). Devolve a lista de resultados.
 */
export async function executar(argv = process.argv.slice(2), ganchos = {}) {
  const o = lerArgs(argv);
  if (o.ajuda) { console.log(AJUDA); return []; }
  const armazem = criarArmazemSessao(o.sessao ? { pasta: o.sessao } : {});
  if (o.sair) { armazem.apagar(); console.log('Sessão do PDPJ apagada. A próxima execução vai pedir login.'); return []; }
  if (o.reindexar) {
    const res = await reindexar(o.destino);
    for (const r of res) console.log(`${r.numero}: ${JSON.stringify(r.resumo)}${r.perito ? ` · perito provável: ${r.perito}` : ''}`);
    if (ganchos.aoTerminar) await ganchos.aoTerminar({ destino: o.destino, resultados: res });
    return res;
  }
  if (!o.numeros.length) { console.log('Informe ao menos um número de processo (ou --lista). Use --help.'); process.exitCode = 1; return []; }
  if (!PJE_TRIBUNAIS.some(t => t.id === o.tribunal)) { console.log(`Tribunal desconhecido: ${o.tribunal}. Use: ${PJE_TRIBUNAIS.map(t => t.id).join(', ')}`); process.exitCode = 1; return []; }
  console.log(`${o.numeros.length} processo(s) -> ${o.destino}`);

  const cliente = ganchos.cliente || clienteDoAmbiente();
  const terminal = criarTerminal();

  async function entrar() {
    const cpf = process.env.PDPJ_CPF || await terminal.perguntar('CPF do advogado: ');
    const senha = await terminal.perguntar('Senha do PJe (não aparece ao digitar): ', true);
    for (let tentativa = 1; tentativa <= 3; tentativa++) {
      const otp = await terminal.perguntar('Código do autenticador (6 dígitos; Enter se não usa): ');
      try {
        const e = await cliente.entrar({ cpf, senha, otp, tribunal: o.tribunal });
        const salva = armazem.salvar(cliente.exportarSessao());
        console.log(`Conectado ao PDPJ via ${e.tribunal.nome} até ${new Date(e.expiraEm).toLocaleTimeString('pt-BR')}.`
          + (salva ? ' Sessão salva: as próximas execuções não pedem login até lá.\n' : '\n'));
        return;
      } catch (e) {
        console.log(`  ${e.message}`);
        if (!['otp_necessario', 'otp_invalido', 'danca_recusada'].includes(e.codigo)) throw e;
      }
    }
    throw new Error('Login não concluído após 3 tentativas.');
  }
  /** Usa a sessão salva, se houver e for do mesmo tribunal; senão, pede o login. */
  async function conectar({ forcarLogin = false } = {}) {
    if (!forcarLogin) {
      const s = armazem.carregar();
      if (s && s.tribunal && s.tribunal.id === o.tribunal && cliente.restaurarSessao(s)) {
        console.log(`Usando a sessão salva (${s.tribunal.nome}, válida até ${new Date(s.expiraEm).toLocaleTimeString('pt-BR')}).\n`);
        return 'salva';
      }
    }
    try { await entrar(); } finally { terminal.fechar(); }
    return 'nova';
  }
  /** Garante o intervalo mínimo desde o último processo consultado (nesta ou em outra execução). */
  async function aguardarIntervalo() {
    const falta = armazem.ultimoProcesso() + o.intervalo * 1000 - Date.now();
    if (o.intervalo <= 0 || falta <= 0) return;
    for (let s = Math.ceil(falta / 1000); s > 0; s--) {
      process.stdout.write(`\r  aguardando ${s}s antes do próximo processo (intervalo mínimo de ${o.intervalo}s)...   `);
      await dormir(1000);
    }
    process.stdout.write('\r' + ' '.repeat(78) + '\r');
  }

  let origem = await conectar();
  const resultados = [], linhas = [];
  for (const numero of o.numeros) {
    await aguardarIntervalo();
    for (let tentativa = 1; tentativa <= 2; tentativa++) {
      armazem.marcarProcesso();
      try {
        const r = await baixarAutos(cliente, numero, { destino: o.destino, comTexto: o.texto, filtro: o.filtro });
        resultados.push({ numero: r.numero, pasta: r.pasta, total: r.total, resumo: r.resumo, perito: r.perito });
        linhas.push(`${r.numero}: ${JSON.stringify(r.resumo)}${r.perito ? ` · laudo juntado por ${r.perito}` : ''}`);
        break;
      } catch (e) {
        // Sessão recusada (HTTP 401 = token não vale mais): descarta, faz login de novo e repete este processo.
        // Com sessão salva, um 403 pode ser token vencido OU processo sigiloso: pergunta antes de refazer o login.
        let tokenRecusado = e.codigo === 'sem_sessao' || (e.codigo === 'sem_acesso' && /401/.test(e.detalhe || ''));
        if (tentativa === 1 && !tokenRecusado && origem === 'salva' && e.codigo === 'sem_acesso') {
          const resp = await terminal.perguntar(`${numero}: o PDPJ recusou o acesso. Pode ser processo sigiloso ou a sessão salva ter vencido.\n`
            + '  Fazer o login de novo e tentar outra vez? (s/N): ');
          tokenRecusado = /^s/i.test(resp);
          if (!tokenRecusado) terminal.fechar();
        }
        if (tentativa === 1 && tokenRecusado) {
          console.log('Refazendo o login.');
          armazem.apagar(); origem = await conectar({ forcarLogin: true });
          continue;
        }
        resultados.push({ numero, erro: { codigo: e.codigo || '', mensagem: e.message } });
        linhas.push(`${numero}: ERRO ${e.codigo || ''} ${e.message}`);
        console.log(`${numero}: ${e.message}`);
        break;
      }
    }
  }
  armazem.marcarProcesso();
  terminal.fechar();
  console.log('\nResumo:\n  ' + linhas.join('\n  '));
  if (o.json) console.log(JSON.stringify(resultados));
  if (ganchos.aoTerminar) await ganchos.aoTerminar({ destino: o.destino, resultados });
  return resultados;
}
