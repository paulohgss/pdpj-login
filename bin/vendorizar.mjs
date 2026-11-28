#!/usr/bin/env node
/**
 * bin/vendorizar.mjs — copia a biblioteca para dentro de outro projeto, com a versão e o commit carimbados.
 *
 * Para quem não pode (ou não quer) instalar o pacote: as Edge Functions do Égide (Deno, deploy pela CLI do
 * Supabase) e o .exe do IusPrev (PyInstaller). A cópia é somente leitura por contrato: correções voltam para
 * este repositório e uma nova cópia é gerada — nunca edite a cópia.
 *
 *   node bin/vendorizar.mjs --js     <pasta>   núcleo portátil (src/*.mjs + types/index.d.ts) — Deno, Workers, Node
 *   node bin/vendorizar.mjs --node   <pasta>   núcleo + src/node (autos em disco, sessão DPAPI, rotas HTTP, CLI)
 *   node bin/vendorizar.mjs --python <pasta>   pacote python/pdpj_login
 *
 * A pasta de destino é apagada e recriada (só se tiver o carimbo VERSAO-PDPJ-LOGIN.txt ou estiver vazia).
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [modo, destinoArg] = process.argv.slice(2);
if (!['--js', '--node', '--python'].includes(modo) || !destinoArg) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*\n|^ \* ?/gm, ''));
  process.exit(1);
}
const destino = path.resolve(destinoArg);
const CARIMBO = 'VERSAO-PDPJ-LOGIN.txt';
if (existsSync(destino) && readdirSync(destino).length && !existsSync(path.join(destino, CARIMBO))) {
  console.error(`${destino} não está vazia e não é uma cópia anterior (falta ${CARIMBO}). Nada foi feito.`);
  process.exit(1);
}
rmSync(destino, { recursive: true, force: true });
mkdirSync(destino, { recursive: true });

const semPycache = { filter: s => !/__pycache__|\.pyc$/.test(s) };
if (modo === '--python') cpSync(path.join(RAIZ, 'python', 'pdpj_login'), destino, { recursive: true, ...semPycache });
else {
  for (const f of readdirSync(path.join(RAIZ, 'src'))) if (f.endsWith('.mjs')) cpSync(path.join(RAIZ, 'src', f), path.join(destino, f));
  cpSync(path.join(RAIZ, 'types', 'index.d.ts'), path.join(destino, 'index.d.ts'));
  if (modo === '--node') {
    cpSync(path.join(RAIZ, 'src', 'node'), path.join(destino, 'node'), { recursive: true });
    cpSync(path.join(RAIZ, 'types', 'node.d.ts'), path.join(destino, 'node.d.ts'));
  }
}

const pacote = JSON.parse(readFileSync(path.join(RAIZ, 'package.json'), 'utf8'));
let commit = 'desconhecido';
try { commit = execSync('git rev-parse --short HEAD', { cwd: RAIZ, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* fora de um clone */ }
let sujo = '';
try { sujo = execSync('git status --porcelain -- src python types', { cwd: RAIZ, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() ? ' (com alterações não commitadas!)' : ''; } catch { /* idem */ }
writeFileSync(path.join(destino, CARIMBO), `pdpj-login ${pacote.version} · commit ${commit}${sujo} · ${modo.slice(2)} · ${new Date().toISOString()}
Cópia gerada por bin/vendorizar.mjs. NÃO EDITE: corrija em github.com/paulohgss/pdpj-login e gere a cópia de novo.
`);
console.log(`pdpj-login ${pacote.version} (${commit})${sujo} -> ${destino}`);
