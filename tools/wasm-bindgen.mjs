// Runs wasm-bindgen-cli compiled to wasm32-wasip1 under Node's WASI (no native host toolchain needed).
import { WASI } from 'node:wasi';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve, parse } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2).map((a) => (/[\\/]/.test(a) || /\.wasm$/.test(a) ? resolve(a).replace(/\\/g, '/') : a));
const drive = parse(process.cwd()).root; // e.g. C:\
const wasi = new WASI({
  version: 'preview1',
  args: ['wasm-bindgen', ...args.map((a) => a.replace(/^[A-Za-z]:/, ''))],
  env: {},
  preopens: { '/': drive },
  returnOnExit: true,
});
const mod = await WebAssembly.compile(readFileSync(join(here, 'wb', 'bin', 'wasm-bindgen.wasm')));
const inst = await WebAssembly.instantiate(mod, wasi.getImportObject());
const code = wasi.start(inst);
process.exit(code ?? 0);
