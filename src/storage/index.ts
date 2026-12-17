import type { StorageConfig } from './database.js';
import { acquireInstance } from './lease.js';
import { sessionStore } from './sessions.js';
import { searchStore } from './search.js';
import { credentialStore } from './credentials.js';
import { clockStore } from './clock.js';
import type { RecoveryModeBlockedError } from '../shared/index.js';

export { bootstrapRolesAndSchema, PG16_IMAGE, type MaintenanceConfig } from './maintenance.js';
export { runMigrations } from './migrations.js';
export type { StorageConfig } from './database.js';

export async function openStorage(config: StorageConfig, onLoss: (error: RecoveryModeBlockedError) => void) {
  const { db, ...instance } = await acquireInstance(config, onLoss);
  return { ...instance, ...sessionStore(db), ...searchStore(db), ...credentialStore(db, config.keys), ...clockStore(db) };
}
