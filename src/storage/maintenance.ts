import { ConfigError, type PostgresConfig } from '../shared/index.js';
import { withDatabase } from './database.js';
import { migrate } from './migrations.js';

/** Offline only. The cluster operator creates the database and initial admin
 * login before enabling the deployment's peer-only authentication policy. */
export async function bootstrapRolesAndSchema(config: PostgresConfig): Promise<void> {
  await withDatabase(config, 'bootstrap', async client => {
    const result = await client.query<{ valid: boolean }>(`
      SELECT (SELECT jsonb_agg(jsonb_build_array(type,database,user_name,auth_method,options,error)
                ORDER BY rule_number) FROM pg_catalog.pg_hba_file_rules) = '[
          ["local",["archon_lite"],["archon_app"],"peer",["map=archon_local"],null],
          ["local",["archon_lite"],["archon_migrator"],"peer",["map=archon_local"],null],
          ["local",["archon_lite"],["archon_admin"],"peer",["map=archon_local"],null],
          ["local",["all"],["all"],"reject",null,null]]'::jsonb
        AND (SELECT jsonb_agg(jsonb_build_array(map_name,sys_name,pg_username,error)
               ORDER BY map_number) FROM pg_catalog.pg_ident_file_mappings) = '[
          ["archon_local","archon-lite","archon_app",null],
          ["archon_local","archon-migrator","archon_migrator",null],
          ["archon_local","archon-admin","archon_admin",null]]'::jsonb AS valid`);
    if (result.rows[0]?.valid !== true) throw new ConfigError('Unexpected PostgreSQL peer policy.');
    await migrate(client, 'bootstrap');
  });
}
