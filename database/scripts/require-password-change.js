// LOCAL ONLY: marks an existing account as needing a password change at its next sign-in (an account provisioned with an initial
// password, e.g. an internal administrator). Audited. It never sets, reads or prints a password. Staging and production use a
// reviewed, audited runbook step instead of this script.
// Usage: node scripts/require-password-change.js <email>
const path = require('node:path');
const fs = require('node:fs');
const { PrismaClient } = require('../generated/client');

function loadEnv() {
  const envFile = path.resolve(__dirname, '../../.env');
  if (!fs.existsSync(envFile)) return;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

async function main() {
  loadEnv();
  if (process.env.APP_ENV !== 'local') throw new Error('require-password-change is for APP_ENV=local only');
  const [email] = process.argv.slice(2);
  if (!email) throw new Error('usage: node scripts/require-password-change.js <email>');
  const db = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_OWNER_URL } } });
  try {
    const user = await db.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    if (!user) throw new Error('no such user');
    if (user.passwordChangeRequired) { console.log('already required'); return; }
    await db.$transaction([
      db.user.update({ where: { id: user.id }, data: { passwordChangeRequired: true } }),
      db.auditLog.create({ data: { action: 'user.password_change_required', resourceType: 'user', resourceId: user.id,
        after: { password_change_required: true, environment: 'local' }, reason: 'Initial password must be changed at first sign-in (require-password-change.js)' } }),
    ]);
    console.log('password change required at next sign-in (local).');
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
