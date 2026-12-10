import { buildSidecar, hostTriple } from '../apps/desktop/scripts/tauri.ts';

const args = process.argv.slice(2);
const i = args.indexOf('--target');
const triple = i >= 0 && args[i + 1] ? args[i + 1]! : hostTriple();
const path = buildSidecar(triple, !args.includes('--debug'));
console.log(path);
