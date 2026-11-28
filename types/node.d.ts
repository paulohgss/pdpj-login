// Tipos de pdpj-login/node (src/node/index.mjs). Escritos à mão: mantenha em dia com o código.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ClientePdpj, ItemIndice, OpcoesCliente, SessaoExportada, Tribunal } from './index.js';
export * from './index.js';

export interface OpcoesAutos {
  destino: string;
  comTexto?: boolean;
  filtro?: RegExp | null;
  textoSeSemBinario?: boolean;
  pericia?: boolean;
  log?: (linha: string) => void;
}
export interface ResultadoAutos { numero: string; pasta: string; total: number; resumo: Record<string, number>; perito: string; indice: ItemIndice[] }
export function baixarAutos(cliente: Pick<ClientePdpj, 'consultarProcesso' | 'baixarArquivo' | 'baixarTexto'>, numero: string, opcoes: OpcoesAutos): Promise<ResultadoAutos>;
export function clienteOffline(pastaProcesso: string): Pick<ClientePdpj, 'consultarProcesso' | 'baixarArquivo' | 'baixarTexto'>;
export function reindexar(destino: string, opcoes?: Partial<OpcoesAutos>): Promise<ResultadoAutos[]>;
export function gravarIndice(pastaProcesso: string, indice: ItemIndice[]): void;
export function paraCsv(linhas: Record<string, unknown>[], colunas: string[]): string;

export interface ArmazemSessao {
  salvar(s: SessaoExportada | null): boolean;
  carregar(): SessaoExportada | null;
  apagar(): void;
  ultimoProcesso(): number;
  marcarProcesso(quando?: number): void;
  arquivo: string;
}
export function criarArmazemSessao(opcoes?: { pasta?: string; arquivo?: string; margemMs?: number; windows?: boolean }): ArmazemSessao;
export function PASTA_PADRAO(): string;

export function criarRotasPdpj(o: { cliente: ClientePdpj; token: string; porta: number; log?: (l: string) => void }): (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
export function injetarToken(html: string, token: string): string;
export function clienteDoAmbiente(opcoes?: OpcoesCliente & { tribunais?: Tribunal[] }, env?: Record<string, string | undefined>): ClientePdpj;
