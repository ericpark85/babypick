// Release from this PC: unit tests -> remote D1 migrations -> wrangler deploy (which runs the Rust build).
// Secrets (JWT_SECRET, ENC_KEY, OAuth keys, DATA_GO_KR_KEY, HUB_SSO_SECRET ...) are set once with `wrangler secret put`.
import { spawnSync } from 'node:child_process';
const sh = (cmd, args) => {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
if (!process.argv.includes('--skip-tests')) sh('node', ['scripts/test.mjs']);
sh('npx', ['wrangler', 'd1', 'migrations', 'apply', 'babypick-db', '--remote']);
sh('npx', ['wrangler', 'deploy']);
console.log('\nDeployed: https://babypick.net (also https://babypick.prototie-ent.workers.dev)  (admin: /admin/)');
