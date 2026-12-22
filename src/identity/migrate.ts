import pg from 'pg';
import { databaseConfig } from '../server/database.js';
import { migrate, migrationRole } from './migrations.js';

const config = databaseConfig(process.env);
if (config.user !== migrationRole) throw new Error('Identity migrations require the separate migration role');
const pool = new pg.Pool(config);
try {
  await migrate(pool);
  console.log('Identity migrations ready');
} catch {
  console.error('Identity migrations failed');
  process.exitCode = 1;
} finally {
  await pool.end();
}
