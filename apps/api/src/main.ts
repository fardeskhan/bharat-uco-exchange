import { Logger } from '@nestjs/common';
import { createApp } from './bootstrap';
import { loadConfig } from './platform/config';

async function main(): Promise<void> {
  const config = loadConfig(); // throws on APP_ENV=production (not authorised: G2 not met)
  const app = await createApp(config);
  await app.listen(config.API_PORT);
  new Logger('Bootstrap').log(`UCOEX API listening on :${config.API_PORT} (APP_ENV=${config.APP_ENV})`);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
