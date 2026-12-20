// The throwaway database of `npm run test:pg` (A-08): its name must end in `_test`, both as
// configured and as connected; runs are serialized with an advisory lock; a reset drops only
// the tables and sequences the test role owns in the public schema; disconnect checks end only
// the store connections of this test database and role. The service URL is never used.
import { readFile } from "node:fs/promises";
import { Client } from "pg";

export const STORE_APPLICATION = "archon-lite";
const RUN_LOCK = 41_320_002;
const LOCK_WAIT_MS = 120_000;
const TEST_NAME = /^[a-z0-9_]+_test$/;

export interface TestSettings {
  url: string;
  passwordFile: string;
  host: string;
  port: number;
  database: string;
  user: string;
}

/** Validates the test settings before anything connects; throws one line otherwise. */
export function testSettings(env: Record<string, string | undefined> = process.env): TestSettings {
  const url = env.ARCHON_TEST_DATABASE_URL;
  const passwordFile = env.ARCHON_DATABASE_PASSWORD_FILE;
  if (!url || !passwordFile) {
    throw new Error("test:pg needs ARCHON_TEST_DATABASE_URL (postgres://user@host:port/<name>_test) and ARCHON_DATABASE_PASSWORD_FILE");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("test:pg: ARCHON_TEST_DATABASE_URL is not a URL");
  }
  if (parsed.password !== "") throw new Error("test:pg: ARCHON_TEST_DATABASE_URL must not contain a password");
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!TEST_NAME.test(database)) {
    throw new Error(`test:pg refuses database "${database}": only a database whose name ends in _test may be reset (A-08)`);
  }
  return {
    url,
    passwordFile,
    host: parsed.hostname,
    port: Number(parsed.port || 5432),
    database,
    user: decodeURIComponent(parsed.username),
  };
}

export interface TestDatabase {
  readonly settings: TestSettings;
  query<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Drops every table and sequence the test role owns in the public schema. */
  reset(): Promise<void>;
  /** Ends the store's connections to this test database (same role), returning how many. */
  terminateStoreConnections(): Promise<number>;
  /** The store's open connections to this test database. */
  storeConnections(): Promise<number>;
  close(): Promise<void>;
}

/** Connects as the test role, checks the connected name too and waits for other runs to finish. */
export async function openTestDatabase(settings = testSettings()): Promise<TestDatabase> {
  const password = (await readFile(settings.passwordFile, "utf8")).replace(/\r?\n$/, "");
  const client = new Client({
    host: settings.host,
    port: settings.port,
    database: settings.database,
    user: settings.user,
    password,
    application_name: "archon-lite-test",
    connectionTimeoutMillis: 5000,
  });
  client.on("error", () => {});
  await client.connect();
  try {
    const [row] = (await client.query<{ name: string }>("SELECT current_database() AS name")).rows;
    if (!row || !TEST_NAME.test(row.name)) throw new Error("test:pg: the connected database's name does not end in _test (A-08)");
    const deadline = Date.now() + LOCK_WAIT_MS;
    while (!(await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [RUN_LOCK])).rows[0]?.ok) {
      if (Date.now() > deadline) throw new Error("test:pg: another test:pg run held the database for 2 minutes");
      await new Promise((done) => setTimeout(done, 500));
    }
  } catch (error) {
    await client.end().catch(() => {});
    throw error;
  }

  const query = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await client.query<T>(sql, params)).rows;
  const storeFilter = "datname = current_database() AND usename = current_user AND application_name = $1 AND pid <> pg_backend_pid()";
  return {
    settings,
    query,
    async reset() {
      const owned = await query<{ statement: string }>(
        `SELECT format(CASE c.relkind WHEN 'S' THEN 'DROP SEQUENCE IF EXISTS %I.%I CASCADE' ELSE 'DROP TABLE IF EXISTS %I.%I CASCADE' END,
                       n.nspname, c.relname) AS statement
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'S') AND pg_get_userbyid(c.relowner) = current_user`,
      );
      for (const { statement } of owned) await client.query(statement);
    },
    async terminateStoreConnections() {
      return (await query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE ${storeFilter}`, [STORE_APPLICATION])).length;
    },
    async storeConnections() {
      return (await query(`SELECT pid FROM pg_stat_activity WHERE ${storeFilter}`, [STORE_APPLICATION])).length;
    },
    async close() {
      await client.query("SELECT pg_advisory_unlock($1)", [RUN_LOCK]).catch(() => {});
      await client.end();
    },
  };
}
