#!/usr/bin/env node
// Comando `pdpj-autos` — ver src/node/cli-autos.mjs (ou rode com --help).
import { executar } from '../src/node/cli-autos.mjs';

executar().catch(e => { console.error(e.message || e); process.exit(1); });
