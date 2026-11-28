/**
 * teste/simulador-cli.mjs — sobe o simulador e imprime, numa linha JSON, os endereços e as credenciais de teste.
 * Fica no ar até a entrada padrão fechar. É como os testes Python usam o MESMO simulador dos testes JS:
 *   node teste/simulador-cli.mjs '{"processo":"0999999-11.2025.4.05.8100","comOtp":true}'
 */
import { iniciarSimulador, CREDENCIAIS, PROCESSO, SIGILOSO, PROCESSO_JEF, PROCESSO_TRF5 } from './simulador-pdpj.mjs';

const sim = await iniciarSimulador(JSON.parse(process.argv[2] || '{}'));
const { reg, fechar, ...enderecos } = sim;
process.stdout.write(JSON.stringify({ ...enderecos, credenciais: CREDENCIAIS, processos: { PROCESSO, SIGILOSO, PROCESSO_JEF, PROCESSO_TRF5 } }) + '\n');
process.stdin.resume();
process.stdin.on('end', () => fechar().then(() => process.exit(0)));
process.stdin.on('close', () => fechar().then(() => process.exit(0)));
