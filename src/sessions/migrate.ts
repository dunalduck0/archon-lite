import pg from 'pg';
import { databaseConfig } from '../server/database.js';
import { migrationRole } from '../identity/migrations.js';
import { migrate } from './migrations.js';

const config = databaseConfig(process.env);
if (config.user !== migrationRole) throw new Error('Sessions migrations require the separate migration role');
const pool = new pg.Pool(config);
try {
  await migrate(pool);
  console.log('Sessions migrations ready');
} catch {
  console.error('Sessions migrations failed');
  process.exitCode = 1;
} finally {
  await pool.end();
}
