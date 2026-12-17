import type { PostgresConfig } from '../shared/index.js';
import { withDatabase } from './database.js';
import { migrate } from './migrations.js';

/** Offline only. The cluster operator creates the database and initial admin
 * login, installs the peer files and reloads the cluster before provisioning. */
export async function bootstrapRolesAndSchema(config: PostgresConfig): Promise<void> {
  await withDatabase(config, 'bootstrap', client => migrate(client, 'bootstrap'));
}
