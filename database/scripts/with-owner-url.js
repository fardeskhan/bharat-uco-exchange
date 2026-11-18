// Runs a Prisma CLI command with DATABASE_URL set to the OWNER role (migrations need DDL rights).
// The application itself always connects as the restricted ucoex_app role.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

function loadEnv() {
  const envFile = path.resolve(__dirname, '../../.env');
  if (!fs.existsSync(envFile)) return;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

loadEnv();
const ownerUrl = process.env.DATABASE_OWNER_URL;
if (!ownerUrl) {
  console.error('DATABASE_OWNER_URL is not set');
  process.exit(1);
}
const [cmd, ...args] = process.argv.slice(2);
const res = spawnSync(cmd, args, {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, DATABASE_URL: ownerUrl },
});
process.exit(res.status ?? 1);
