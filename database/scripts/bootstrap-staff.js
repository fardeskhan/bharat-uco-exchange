// LOCAL ONLY: grants the very first platform role to an existing, active (email-verified) user, so that
// maker-checker can work at all (every later grant goes through staff.grant_role with a different checker).
// v3.2 §19.8: "Production starts empty except for roles, settings, and COSMY staff accounts" — production seeding
// will be a reviewed, audited runbook step, not this script.
// Usage: node scripts/bootstrap-staff.js <email> <role>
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
  if (process.env.APP_ENV !== 'local') throw new Error('bootstrap-staff is for APP_ENV=local only');
  const [email, role] = process.argv.slice(2);
  if (!email || !role) throw new Error('usage: node scripts/bootstrap-staff.js <email> <role>');
  const db = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_OWNER_URL } } });
  try {
    const user = await db.user.findUnique({ where: { email } });
    if (!user || user.status !== 'active') throw new Error('user must exist and have a verified email');
    const r = await db.role.findUnique({ where: { code: role } });
    if (!r || r.scope !== 'platform') throw new Error(`unknown platform role ${role}`);
    const existing = await db.platformStaffRole.count({ where: { userId: user.id, roleId: r.id, revokedAt: null } });
    if (existing) {
      console.log('already granted');
      return;
    }
    await db.$transaction([
      db.platformStaffRole.create({ data: { userId: user.id, roleId: r.id } }),
      db.auditLog.create({ data: { action: 'staff.role_bootstrapped', resourceType: 'user', resourceId: user.id,
        after: { role, environment: 'local' }, reason: 'Local bootstrap of the first platform role (bootstrap-staff.js)' } }),
    ]);
    console.log(`granted ${role} to ${email} (local). Enrol TOTP before using /admin.`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
