import * as fs from 'node:fs';
import * as path from 'node:path';
import { authenticator } from 'otplib';
import { expect, it } from 'vitest';
import { startApp } from '../test/helpers';
import { stockedOffer, tradeWorld } from '../test/helpers-deal';

// LOCAL BROWSER-UAT SEED (M4 Increment 2). Synthetic data only. Builds a trade world in the LOCAL DEV database through the real
// API, in-process: verified organisations (real verification flow), staff with TOTP, stock from confirmed collection records
// received into lots, published offers, and test-only commission rules activated by maker-checker. It writes the synthetic
// logins to UAT_OUT (outside the repository). It refuses to run unless .env says APP_ENV=local with a localhost database.
//   Run: vitest run --config uat/vitest.uat.config.ts   (with UAT_OUT set)

function env(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(path.resolve(__dirname, '../../../.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

it('seeds the local UAT trade world', async () => {
  const e = env();
  if (e.APP_ENV !== 'local' || !/@localhost:\d+\/ucoex$/.test(e.DATABASE_URL ?? '') || !process.env.UAT_OUT) {
    throw new Error('seed-uat runs only with APP_ENV=local against the localhost ucoex database, with UAT_OUT set');
  }
  // helpers.ts resolves its shared clients from these: point them at the dev database.
  process.env.TEST_RUN_DB = 'ucoex';
  process.env.TEST_DATABASE_OWNER_URL = e.DATABASE_OWNER_URL;
  process.env.TEST_DATABASE_URL = e.DATABASE_URL;
  // Same keys as the local API, so the TOTP secrets and identifiers written here are readable by it.
  const ctx = await startApp({ FIELD_ENCRYPTION_KEY: e.FIELD_ENCRYPTION_KEY, IDENTIFIER_HASH_PEPPER: e.IDENTIFIER_HASH_PEPPER,
    S3_BUCKET_PREFIX: e.S3_BUCKET_PREFIX, RATE_LIMIT_AUTH_PER_MIN: '10000', RATE_LIMIT_USER_PER_MIN: '100000' });
  try {
    const t = await tradeWorld(ctx, `uat${Date.now().toString(36)}`);
    const offers = {
      journey: await stockedOffer(ctx, t, '1000.000'),
      contention: await stockedOffer(ctx, t, '500.000'),
      amendment: await stockedOffer(ctx, t, '1000.000'),
      eway_require: await stockedOffer(ctx, t, '1000.000'),
    };
    const out = {
      note: 'Synthetic local UAT accounts only. Password for every account below: correct-horse-battery-9',
      buyer_owner: t.buyerOwner.email, buyer_staff: t.buyerStaff.email, buyer_org_id: t.buyer.id,
      seller_owner: t.aggOwner.email, seller_org_id: t.agg.id, seller_agent: t.agent.email,
      competing_buyer_owner: t.outsiderOwner.email, competing_buyer_org_id: t.outsider.id,
      compliance: { email: t.compliance.email, totp_secret: t.compliance.secret },
      super_admin: { email: t.sa.email, totp_secret: t.sa.secret },
      finance: { email: t.finance.email, totp_secret: t.finance.secret },
      offers,
      totp_now: { compliance: authenticator.generate(t.compliance.secret) },
    };
    fs.writeFileSync(process.env.UAT_OUT, JSON.stringify(out, null, 2));
    expect(out.buyer_owner).toContain('@example.test');
  } finally {
    await ctx.close();
  }
}, 600000);
