// Build the Rust worker without worker-build: cargo (wasm32) -> wasm-bindgen (bundler) -> ESM shim that wrangler bundles.
// worker-build needs a C toolchain on Windows; this does the same steps with only rustup + wasm-bindgen-cli.
import { execFileSync } from 'node:child_process';
import { mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync, existsSync, cpSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cargoBin = join(homedir(), '.cargo', 'bin');
const env = { ...process.env, PATH: cargoBin + (platform() === 'win32' ? ';' : ':') + process.env.PATH };
const exe = (n) => (platform() === 'win32' && existsSync(join(cargoBin, n + '.exe')) ? join(cargoBin, n + '.exe') : n);
const dev = process.argv.includes('--dev');

// Windows GNU host: point rustc at LLVM's dlltool (rustup component llvm-tools) for raw-dylib imports in build scripts.
if (platform() === 'win32') {
  const sysroot = execFileSync(exe('rustc'), ['--print', 'sysroot'], { env, encoding: 'utf8' }).trim();
  const bin = join(sysroot, 'lib', 'rustlib', 'x86_64-pc-windows-gnu', 'bin');
  const dll = join(bin, 'llvm-dlltool.exe');
  if (!existsSync(dll) && existsSync(join(bin, 'llvm-ar.exe'))) copyFileSync(join(bin, 'llvm-ar.exe'), dll);
  if (existsSync(dll)) env.CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS = `-C dlltool=${dll}`;
}

const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, env, stdio: 'inherit' });
run(exe('cargo'), ['build', '--target', 'wasm32-unknown-unknown', ...(dev ? [] : ['--release'])]);

const wasm = join(root, 'target', 'wasm32-unknown-unknown', dev ? 'debug' : 'release', 'babypick.wasm');
const pkg = join(root, 'build', 'pkg');
const out = join(root, 'build', 'worker');
rmSync(join(root, 'build'), { recursive: true, force: true });
mkdirSync(pkg, { recursive: true });
mkdirSync(out, { recursive: true });
// wasm-bindgen-cli built for wasm32-wasip1 (tools/wb) and run under Node's WASI: a native Windows build crashes.
run(process.execPath, ['--no-warnings', join(root, 'tools', 'wasm-bindgen.mjs'), wasm, '--out-dir', pkg, '--target', 'bundler', '--out-name', 'index', '--no-typescript']);

copyFileSync(join(pkg, 'index_bg.js'), join(out, 'index_bg.js'));
copyFileSync(join(pkg, 'index_bg.wasm'), join(out, 'index.wasm'));
// Inline JS snippets (worker / worker-sys) are imported both by the glue and by the wasm module itself.
const snippets = [];
const walk = (dir, rel) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, rel + '/' + name);
    else snippets.push(rel + '/' + name);
  }
};
if (existsSync(join(pkg, 'snippets'))) {
  cpSync(join(pkg, 'snippets'), join(out, 'snippets'), { recursive: true });
  walk(join(pkg, 'snippets'), './snippets');
}
const snipImports = snippets.map((p, i) => `import * as snippet_${i} from "${p}";`).join('\n');
const snipWasm = snippets.map((p, i) => `"${p}": snippet_${i},`).join(' ');

writeFileSync(join(out, 'shim.mjs'), `import * as imports from "./index_bg.js";
export * from "./index_bg.js";
import wasmModule from "./index.wasm";
import { WorkerEntrypoint } from "cloudflare:workers";
${snipImports}

const instance = new WebAssembly.Instance(wasmModule, { "./index_bg.js": imports, ${snipWasm} });
imports.__wbg_set_wasm(instance.exports);
instance.exports.__wbindgen_start?.();

export default class Entrypoint extends WorkerEntrypoint {
  async fetch(request) { return await imports.fetch(request, this.env, this.ctx); }
}
`);
const size = readFileSync(join(out, 'index.wasm')).length;
console.log(`build/worker ready — wasm ${(size / 1024).toFixed(0)} KiB`);
