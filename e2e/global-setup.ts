import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// relative dist imports: the root package does not depend on @esp/core (test:e2e runs build:libs first)
import { createContainer, runMigrations, seedDatabase } from '../packages/core/dist/index.js';
import { clause, preparePublishable } from '../packages/core/dist/test/testing.js';
import { TMP_DIR, apiEnv } from './env';

/** Fresh esp_e2e database: drop, migrate, seed, and one TEST ONLY publishable rules package for the tournament spec. */
export default async function globalSetup(): Promise<void> {
  rmSync(TMP_DIR, { recursive: true, force: true });
  mkdirSync(apiEnv['DATA_DIR']!, { recursive: true });
  const ct = await createContainer({ serviceName: 'e2e-setup', env: { ...process.env, ...apiEnv, LOG_LEVEL: 'silent' } });
  try {
    await ct.dbh.db.dropDatabase();
    await runMigrations(ct.dbh.db);
    await seedDatabase(ct.c, ct.acl);
    const rulesPackageId = await preparePublishable(ct, [clause('roster.min', 1)]);
    writeFileSync(join(TMP_DIR, 'fixture.json'), JSON.stringify({ rulesPackageId }));
  } finally {
    await ct.close();
  }
}
