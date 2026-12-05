import { Logger } from '@nestjs/common';
import { createApp } from './bootstrap';
import { loadConfig } from './platform/config';

async function main(): Promise<void> {
  const config = loadConfig(); // throws on APP_ENV=production (not authorised: G2 not met)
  const app = await createApp(config);
  // SIGTERM/SIGINT (a platform redeploy or scale-down): stop accepting connections, let in-flight requests finish and close
  // the database and job clients through the modules' destroy hooks.
  app.enableShutdownHooks();
  await app.listen(config.API_PORT);
  new Logger('Bootstrap').log(`Bharat UCO Exchange API listening on :${config.API_PORT} (APP_ENV=${config.APP_ENV})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
