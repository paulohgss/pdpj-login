// Tipos do núcleo portátil de pdpj-login (src/index.mjs). Escritos à mão: mantenha em dia com o código.

export interface Tribunal { id: string; nome: string; login: string }
export interface EstadoPdpj {
  conectado: boolean;
  tribunais: { id: string; nome: string }[];
  padrao: string;
  tribunal?: { id: string; nome: string };
  /** ISO 8601 */
  expiraEm?: string;
}
export interface SessaoExportada { token: string; expiraEm: number; tribunal: { id: string; nome: string }; api: string }
export interface ResultadoConsulta { numero: string; query: any | null; path: any | null }
export interface Arquivo { bytes: Uint8Array; tipo: string }
export interface TextoDocumento { texto: string; bruto: string; html: boolean }
export interface OpcoesDocumento { dataDistribuicao?: string }

export interface OpcoesCliente {
  sso?: string; api?: string; portal?: string; clientId?: string;
  tribunais?: Tribunal[];
  fetch?: typeof fetch;
  /** ms por chamada (padrão 30000) */ timeout?: number;
  /** ms por download (padrão 120000) */ timeoutDownload?: number;
  /** ms entre tentativas em erro de rede/429/5xx (padrão [3000, 7000, 15000]) */ esperas?: number[];
  /** ms entre tentativas quando o binário volta com erro mascarado (padrão [3000, 7000, 15000, 30000]) */ esperasMascarado?: number[];
}

export interface ClientePdpj {
  entrar(credenciais: { cpf: string; senha: string; otp?: string; tribunal?: string }): Promise<EstadoPdpj>;
  consultarProcesso(numero: string): Promise<ResultadoConsulta>;
  baixarArquivo(href: string, numero: string, opcoes?: OpcoesDocumento): Promise<Arquivo | null>;
  baixarTexto(href: string, numero: string, opcoes?: OpcoesDocumento): Promise<TextoDocumento | null>;
  estado(): EstadoPdpj;
  sair(): EstadoPdpj;
  exportarSessao(): SessaoExportada | null;
  restaurarSessao(s: SessaoExportada | null | undefined): boolean;
}

export type CodigoErro =
  | 'cpf_invalido' | 'tribunal_invalido' | 'credenciais' | 'otp_necessario' | 'otp_invalido' | 'tela_inesperada'
  | 'pje_indisponivel' | 'danca_recusada' | 'token' | 'rede' | 'sem_sessao' | 'numero_invalido' | 'sem_acesso'
  | 'nao_encontrado' | 'indisponivel' | 'resposta_invalida';
export class ErroPdpj extends Error { codigo: CodigoErro; detalhe: string; constructor(codigo: CodigoErro, detalhe?: string) }
export const MENSAGENS: Record<CodigoErro, string>;
export const PDPJ_PADRAO: { sso: string; api: string; portal: string; clientId: string };
export const PJE_TRIBUNAIS: Tribunal[];
export const UA: string;
export function criarClientePdpj(opcoes?: OpcoesCliente): ClientePdpj;
export function lerFormularioKc(html: string): { action: string; campos: Record<string, string> };
export function limparDadosPessoais<T>(v: T): T;

export function respostaMascarada(texto: string | null | undefined): 'transitorio' | 'vazio' | '';
export function ehErroCodex(texto: string): boolean;
export function ehEnvelopeVazio(texto: string): boolean;
export function ehPaginaDeGateway(texto: string): boolean;

export function htmlParaTexto(html: string): string;
export function pareceHtml(texto: string): boolean;
export function prepararTexto(bruto: string | null | undefined): string | null;
export function decodificarEntidades(s: string): string;

export interface ItemIndice {
  ordem: number; data_juntada: string; id_pje: string; id_pje_outras: string; tipo: string; nome: string;
  juntado_por: string; origem_juntada: '' | 'movimento' | 'anexo' | 'inicial'; movimento: string; pericial: boolean;
  grau: string; sigilo: number | string; paginas?: number; mime?: string; arquivo: string; texto: string;
  /** baixado | baixado_texto | ja_baixado | filtrado | vazio | sem_href | sem_acesso | indisponivel | rede | ... */
  status: string;
}
export interface Juntada { juntado_por: string; movimento: string; data_movimento: string; hierarquia: string }
export function digitos(s: unknown): string;
export function mascaraCnj(n: string): string;
export function extrairNumeros(texto: string): string[];
export function raizProcesso(payload: any): any | null;
export function uuidDe(href: string | null | undefined): string;
export function dataDistribuicao(payload: any): string;
export function listarDocumentos(pathPayload: any): any[];
export function juntadasPorUuid(queryPayload: any): Map<string, Juntada>;
export function atribuirJuntadas<T extends Partial<ItemIndice>>(itens: T[]): T[];
export const JANELA_ANEXO_MS: number;
export const PERICIAL: RegExp;
export const NAO_PERICIAL: RegExp;
export function ehPericial(x: Partial<ItemIndice>): boolean;
export function marcarPericiais<T extends Partial<ItemIndice>>(itens: T[]): T[];
export function resumirPericia(itens: ItemIndice[]): { perito_provavel: string; juntado_por_todos: string[]; data_laudo: string; documentos: Partial<ItemIndice>[]; confirmar: string };
export const COLUNAS_INDICE: (keyof ItemIndice)[];
export function montarIndice(docs: any[], queryPayload: any): ItemIndice[];
export function slug(s: string): string;
export function nomeBase(doc: any, ordem: number): { base: string; prefixo: string };
export function extensaoDe(tipo: string, bytes: Uint8Array): string;
