// Host unit tests (pure logic: dates, growth percentiles, NIP plan, red flags, parsing, RAG math).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const env = { ...process.env, PATH: join(homedir(), '.cargo', 'bin') + (process.platform === 'win32' ? ';' : ':') + process.env.PATH };
let target = [];
if (process.platform === 'win32') {
  const sysroot = spawnSync('rustc', ['--print', 'sysroot'], { env, encoding: 'utf8' }).stdout.trim();
  const dll = join(sysroot, 'lib', 'rustlib', 'x86_64-pc-windows-gnu', 'bin', 'llvm-dlltool.exe');
  if (existsSync(dll)) env.CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS = `-C dlltool=${dll}`;
  target = ['--target', 'x86_64-pc-windows-gnu'];
} else {
  const host = spawnSync('rustc', ['-vV'], { env, encoding: 'utf8' }).stdout.match(/host: (\S+)/)[1];
  target = ['--target', host];
}
const r = spawnSync('cargo', ['test', ...target, '--lib', ...process.argv.slice(2)], { env, stdio: 'inherit' });
process.exit(r.status ?? 1);
