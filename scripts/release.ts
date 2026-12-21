// C-07 Deploy and service control as ordered steps over a host interface, so the order and the
// failure handling can be tested offline (Flows 2–3). The real steps (SSH, Git, systemd, HTTP)
// are in release-ops.ts. Independent of src/: node: built-ins and scripts/ only.
import {
  ARENA,
  DB_BIND,
  DB_CONTAINER,
  DB_IMAGE,
  DB_MEMORY_BYTES,
  DB_PASSWORD_FILE,
  DB_PORT,
  DB_TEST_NAME,
  DB_VOLUME,
  DEV_CONTAINER_NAME,
  Failure,
  HEALTH_TIMEOUT_MS,
  LEGACY_PORT,
  SERVICE_HOST,
  SERVICE_PORT,
  SERVICE_URL,
  SSH_HOST,
  STANDIN_PORT,
  STANDIN_UNIT,
  UNIT,
  UNITS,
} from "./ubuntu.ts";
import type { UnitName } from "./ubuntu.ts";

/** `<UTC time>-<short commit>`; names sort by time. */
export const RELEASE_NAME = /^\d{8}T\d{6}Z-[0-9a-f]{7,40}$/;
/** Releases kept before the current one. */
export const KEEP_PREVIOUS = 2;
const JOURNAL_LINES = 20;
const STOP_TIMEOUT_MS = 15 * 1000;
const APP = `~/${ARENA}/app`;

export interface Commit {
  full: string;
  short: string;
  subject: string;
}

export type AppTarget =
  | { kind: "missing" }
  | { kind: "release"; release: string }
  /** The v0.1 git checkout of this repository, replaced once by the first deploy. */
  | { kind: "legacy" }
  | { kind: "unexpected"; detail: string };

export interface RemoteState {
  app: AppTarget;
  /** Names in `releases/` (only RELEASE_NAME ones are ever pruned). */
  releases: string[];
}

export interface UnitState {
  load: string;
  active: string;
  sub: string;
  pid: string;
  invocation: string;
  since: string;
  restarts: string;
}

/** The host and this machine as deploy and remote control see them. */
export interface ReleaseOps {
  head(): Promise<Commit>;
  dirty(): Promise<boolean>;
  remoteNode(): Promise<string>;
  runId(): string;
  now(): Date;
  lock(runId: string): Promise<{ acquired: true } | { acquired: false; owner: string }>;
  /** Removes the lock only if `runId` still owns it. */
  unlock(runId: string): Promise<void>;
  inspect(): Promise<RemoteState>;
  /** Unpacks the commit into the release's scratch folder. */
  upload(release: string, commit: string): Promise<void>;
  /** `npm ci --omit=dev` in the scratch folder, which becomes `releases/<release>` on success. */
  install(release: string, node: string): Promise<{ ok: boolean; output: string }>;
  /** Removes the release's scratch folder if it is still there. */
  discard(release: string): Promise<void>;
  /** Stops one transient unit (it then disappears). */
  stop(unit: UnitName): Promise<void>;
  /**
   * Flow 3's host preparation, before the running unit is touched: git 2.31 or later, a rootless
   * Docker daemon and the pinned node:24-alpine digest (inspected read-only), then the certificate,
   * made once and then checked. No host credential is read (A-29). key=value report lines; a
   * refusal throws a Failure with one line.
   */
  prepare(): Promise<string[]>;
  /**
   * While a populated schema is older than BACKUP_BEFORE_SCHEMA (004), a verified 0600 archive of
   * data/ and a verified c1-pg dump under the 0700 backups/, named with `stamp`; otherwise nothing.
   * key=value report lines; a refusal throws a Failure with one line and keeps neither file.
   */
  backup(stamp: string): Promise<string[]>;
  /** Removes the withdrawn stand-in's files if present; the paths it removed (relative to the arena). */
  removeLeftovers(): Promise<string[]>;
  /** Names of the running containers whose name starts with c1-dc- (unvalidated). */
  devContainers(): Promise<string[]>;
  /** Moves the legacy checkout to `~/arena/c1/<name>`, outside releases/. */
  moveLegacyAside(name: string): Promise<void>;
  /** Atomically points `app` at `releases/<release>`. */
  switchTo(release: string): Promise<void>;
  /** Creates the c1-archon transient unit; false when systemd refuses it. */
  start(node: string): Promise<boolean>;
  /** GET /healthz over HTTPS, trusting only the deployed certificate (read over SSH). */
  healthy(timeoutMs: number): Promise<boolean>;
  portClosed(port: number, timeoutMs: number): Promise<boolean>;
  journal(lines: number, unit: UnitName): Promise<string>;
  prune(releases: string[]): Promise<void>;
  unitState(unit: UnitName): Promise<UnitState>;
  /** Creates or reuses c1-pg (password file, volume, container, readiness, c1_test); key=value report lines. */
  dbUp(): Promise<string[]>;
  dbStatus(): Promise<DbState>;
  /** Stops c1-pg and keeps c1-pgdata; the container's state afterwards. */
  dbStop(): Promise<string>;
  /** `npm run test:pg` in the deployed app against c1_test; its exit code and output. */
  dbTest(node: string): Promise<{ code: number | null; output: string }>;
  print(line: string): void;
}

/** `db status` facts as key=value pairs (state, image, bindings, published, memory, …). */
export type DbState = Record<string, string>;

const DB_BINDINGS = JSON.stringify({ "5432/tcp": [{ HostIp: DB_BIND, HostPort: String(DB_PORT) }] });

/** Every way the container differs from the design (A-13, A-16); empty when it is ready and safe. */
export function dbProblems(db: DbState): string[] {
  const problems: string[] = [];
  const expect = (key: string, wanted: string, what: string) => {
    if (db[key] !== wanted) problems.push(`${what} is ${db[key] ?? "unknown"}, expected ${wanted}`);
  };
  expect("state", "running", DB_CONTAINER);
  if (db.state === undefined || db.state === "missing") return problems;
  expect("image", DB_IMAGE, "the image");
  expect("bindings", DB_BINDINGS, "the port binding");
  expect("published", `${DB_BIND}:${DB_PORT}`, "the published address");
  expect("memory", String(DB_MEMORY_BYTES), "the memory limit");
  expect("memory_max", String(DB_MEMORY_BYTES), "the effective memory.max");
  expect("restart", "unless-stopped", "the restart policy");
  expect("ready", "yes", "pg_isready");
  expect("test_db", "1", `the ${DB_TEST_NAME} database count`);
  expect("password_env", "no", "a POSTGRES_PASSWORD variable");
  if ((db.volume ?? "missing") === "missing") problems.push(`the volume ${DB_VOLUME} is missing`);
  expect("password_file", "600", "the password file mode");
  return problems;
}

function printDb(ops: ReleaseOps, db: DbState): void {
  const value = (key: string) => (db[key] ?? "-").replace(CONTROL, "").slice(0, 200);
  ops.print(`remote: ${DB_CONTAINER} ${value("state")} (container ${value("id").slice(0, 12)}, created ${value("created")}, started ${value("started")})`);
  ops.print(`remote: image ${value("image")}`);
  ops.print(`remote: published ${value("published")}; memory.max ${value("memory_max")}; restart ${value("restart")}; ready ${value("ready")}`);
  ops.print(`remote: volume ${DB_VOLUME} created ${value("volume")}; ${DB_TEST_NAME} present ${value("test_db") === "1" ? "yes" : "no"}`);
  ops.print(`remote: password file ~/${ARENA}/${DB_PASSWORD_FILE} mode ${value("password_file")}`);
}

const pad = (n: number) => String(n).padStart(2, "0");

export function utcStamp(at: Date): string {
  return `${at.getUTCFullYear()}${pad(at.getUTCMonth() + 1)}${pad(at.getUTCDate())}T${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}${pad(at.getUTCSeconds())}Z`;
}

export function releaseName(at: Date, shortCommit: string): string {
  const name = `${utcStamp(at)}-${shortCommit}`;
  if (!RELEASE_NAME.test(name)) throw new Failure(`unexpected commit name ${JSON.stringify(shortCommit)}`);
  return name;
}

/** Releases to delete: all but the current one and the KEEP_PREVIOUS newest older ones. */
export function releasesToPrune(names: readonly string[], current: string, keepPrevious = KEEP_PREVIOUS): string[] {
  return names
    .filter((name) => RELEASE_NAME.test(name) && name !== current)
    .sort()
    .reverse()
    .slice(keepPrevious);
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REDACTED = "[redacted]";

/** One log line without colour codes, control characters or anything that looks like a secret (A-05). */
function sanitizeLine(line: string): string {
  return line
    .replace(ANSI, "")
    .replace(CONTROL, "")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})/g, REDACTED)
    .replace(/\b(bearer)\s+\S+/gi, `$1 ${REDACTED}`)
    .replace(
      /\b([A-Za-z_-]*(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|authorization|cookie|archon_access))(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      `$1$2${REDACTED}`,
    )
    .replace(/[A-Za-z0-9_-]{32,}/g, (run) => (UUID.test(run) ? run : REDACTED))
    .slice(0, 400)
    .trimEnd();
}

/** The last `max` non-empty lines of `text`, sanitized. */
export function sanitizeLines(text: string, max = JOURNAL_LINES): string[] {
  return text
    .split(/\r?\n|\r/)
    .map(sanitizeLine)
    .filter((line) => line.trim() !== "")
    .slice(-max);
}

/** Runs `body` holding the arena lock; always releases it, never someone else's. */
async function withLock<T>(ops: ReleaseOps, body: () => Promise<T>): Promise<T> {
  const runId = ops.runId();
  const lock = await ops.lock(runId);
  if (!lock.acquired) {
    throw new Failure(
      `another deploy or service command is running (${lock.owner}); if none is, remove ~/${ARENA}/deploy.lock on the host and try again`,
    );
  }
  try {
    return await body();
  } finally {
    await ops.unlock(runId);
  }
}

/** A Failure's fixed text, or only the type of anything else; never raw error text (A-05). */
function reasonOf(error: unknown): string {
  return error instanceof Failure ? error.message : `unexpected ${error instanceof Error ? error.name : typeof error}`;
}

/** Starts Archon-Lite (Flow 3) and waits for health; on failure one line, then its last journal lines. */
async function startUnit(ops: ReleaseOps, node: string, what: string, extra: string[] = []): Promise<void> {
  if ((await ops.start(node)) && (await ops.healthy(HEALTH_TIMEOUT_MS))) return;
  const journal = sanitizeLines(await ops.journal(JOURNAL_LINES, UNIT), JOURNAL_LINES);
  const probe = `${SERVICE_URL}/healthz did not return 200 within ${HEALTH_TIMEOUT_MS / 1000} s (trusting only the deployed certificate)`;
  throw new Failure(`${what}, but ${probe}`, [`last ${JOURNAL_LINES} journal lines of ${UNIT}:`, ...journal, ...extra]);
}

/** Stops Archon-Lite, then the withdrawn stand-in if an old deploy left it running. */
async function stopUnits(ops: ReleaseOps): Promise<void> {
  await ops.stop(UNIT);
  await ops.stop(STANDIN_UNIT);
}

/** A-20 and the stand-in's withdrawal: nothing of ours may listen on 4110 or 4144. */
async function retiredPortsClosed(ops: ReleaseOps, timeoutMs: number): Promise<number[]> {
  const open: number[] = [];
  for (const port of [LEGACY_PORT, STANDIN_PORT]) if (!(await ops.portClosed(port, timeoutMs))) open.push(port);
  return open;
}

const RETIRED = `${SERVICE_HOST}:${LEGACY_PORT} and ${SERVICE_HOST}:${STANDIN_PORT}`;

/** `npm run deploy`: ship HEAD as a new release and make it the running services (Flow 3). */
export async function deploy(ops: ReleaseOps): Promise<void> {
  const commit = await ops.head();
  ops.print(`deploy: shipping commit ${commit.short} ${sanitizeLine(commit.subject).slice(0, 72)}`);
  if (await ops.dirty()) ops.print(`deploy: warning: uncommitted changes are not shipped, only commit ${commit.short}`);
  const node = await ops.remoteNode();
  await withLock(ops, async () => {
    const state = await ops.inspect();
    if (state.app.kind === "unexpected") {
      throw new Failure(
        `${APP} is ${state.app.detail}, not a release link or the v0.1 checkout; move it away by hand and deploy again`,
      );
    }
    const release = releaseName(ops.now(), commit.short);
    try {
      await ops.upload(release, commit.full);
      const install = await ops.install(release, node);
      if (!install.ok) {
        throw new Failure(`npm ci failed on the host; app and the running service are unchanged`, [
          `last ${JOURNAL_LINES} lines of npm ci --omit=dev:`,
          ...sanitizeLines(install.output, JOURNAL_LINES),
        ]);
      }
    } finally {
      await ops.discard(release);
    }
    ops.print(`deploy: installed release ${release}`);
    // The database must be up before the running unit is touched.
    try {
      await dbUpChecked(ops);
    } catch (error) {
      throw new Failure(`the database is not ready (${reasonOf(error)}); app and the running service are unchanged; run npm run remote -- db status`);
    }
    // Flow 3: git, rootless Docker, the pinned image and the certificate, still before the unit stops.
    try {
      for (const line of await ops.prepare()) ops.print(`deploy: host ${line.replace(CONTROL, "").slice(0, 200)}`);
    } catch (error) {
      throw new Failure(`${reasonOf(error)}; app and the running service are unchanged`);
    }
    await stopUnits(ops);
    // With the service stopped: the pre-004 backups (before the new release can migrate), then the
    // stand-in's leftovers. A failure leaves app unchanged and the service stopped.
    try {
      for (const line of await ops.backup(utcStamp(ops.now()))) ops.print(`deploy: ${line.replace(CONTROL, "").slice(0, 200)}`);
      const removed = await ops.removeLeftovers();
      ops.print(`deploy: stand-in leftovers ${removed.length > 0 ? `removed: ${removed.map((p) => p.replace(CONTROL, "").slice(0, 80)).join(", ")}` : "none"}`);
    } catch (error) {
      throw new Failure(
        `${reasonOf(error)}; app is unchanged and ${UNIT} is stopped; fix it and run npm run deploy again`,
      );
    }
    if (state.app.kind === "legacy") {
      const aside = `legacy-v0.1-${utcStamp(ops.now())}`;
      await ops.moveLegacyAside(aside);
      ops.print(`deploy: moved the v0.1 checkout to ~/${ARENA}/${aside}`);
    }
    await ops.switchTo(release);
    const earlier = state.releases.filter((n) => RELEASE_NAME.test(n)).sort();
    const back = earlier.at(-1);
    await startUnit(ops, node, `release ${release} is now app and ${UNIT} was started; no release was removed`, [
      `releases kept: ${[...earlier, release].join(", ")}`,
      back === undefined
        ? "no earlier release to switch back to"
        : `switch back by hand (a release before v0.4 refuses the newer database schema): ssh ${SSH_HOST} 'cd ~/${ARENA} && ln -sfn releases/${back} app.new && mv -T app.new app' then npm run remote -- restart`,
    ]);
    // A-20: v0.3's plain-HTTP port is retired, and so is the stand-in's.
    const open = await retiredPortsClosed(ops, STOP_TIMEOUT_MS);
    if (open.length > 0) {
      throw new Failure(`release ${release} is live, but ${open.map((port) => `${SERVICE_HOST}:${port}`).join(" and ")} still accept${open.length > 1 ? "" : "s"} connections; nothing of ours may listen there`);
    }
    const prune = releasesToPrune([...state.releases, release], release);
    if (prune.length > 0) await ops.prune(prune);
    ops.print(
      `deploy: commit ${commit.short} is live at ${SERVICE_URL}; ${RETIRED} are closed (release ${release}${prune.length > 0 ? `; pruned ${prune.length} old release(s)` : ""})`,
    );
  });
}

const USAGE = "usage: npm run remote -- signin [--force]|status|stop|logs|restart|db up|db status|db stop|db test";
const DB_TEST_LINES = 40;

/** `db up` holding the lock: create or reuse c1-pg, then refuse anything not ready and safe. */
async function dbUpChecked(ops: ReleaseOps): Promise<void> {
  const report = await ops.dbUp();
  for (const line of report) ops.print(`remote: db ${line.replace(CONTROL, "").slice(0, 200)}`);
  const db = await ops.dbStatus();
  printDb(ops, db);
  const problems = dbProblems(db);
  if (problems.length > 0) throw new Failure(`${DB_CONTAINER} is not ready and safe: ${problems.join("; ")}`);
  ops.print(`remote: ${DB_CONTAINER} ready at ${DB_BIND}:${DB_PORT} only`);
}

/** `npm run remote -- db up|status|stop|test`: the private PostgreSQL container (C-07). */
async function db(sub: string | undefined, ops: ReleaseOps): Promise<void> {
  switch (sub) {
    case "up":
      return withLock(ops, () => dbUpChecked(ops));
    case "status": {
      const db = await ops.dbStatus();
      printDb(ops, db);
      const problems = dbProblems(db);
      if (problems.length > 0) throw new Failure(`${DB_CONTAINER} is not ready and safe: ${problems.join("; ")}; run npm run remote -- db up`);
      return;
    }
    case "stop": {
      const state = await withLock(ops, () => ops.dbStop());
      if (state === "running" || state === "restarting") throw new Failure(`${DB_CONTAINER} did not stop (${state})`);
      ops.print(`remote: ${DB_CONTAINER} ${state}; volume ${DB_VOLUME} kept`);
      return;
    }
    case "test": {
      const node = await ops.remoteNode();
      const result = await withLock(ops, () => ops.dbTest(node));
      for (const line of sanitizeLines(result.output, DB_TEST_LINES)) ops.print(line);
      if (result.code !== 0) {
        throw new Failure(`npm run test:pg failed in ${APP} (exit ${String(result.code)}); run npm run remote -- db status`);
      }
      ops.print(`remote: npm run test:pg passed in ${APP} against ${DB_TEST_NAME}`);
      return;
    }
    default:
      throw new Failure(USAGE);
  }
}

/** `npm run remote -- status|stop|logs [lines]|restart`: the c1-archon unit (C-07). */
export async function remote(args: readonly string[], ops: ReleaseOps): Promise<void> {
  const [command, extra] = args;
  switch (command) {
    case "status": {
      const active = new Map<UnitName, boolean>();
      for (const name of UNITS) {
        const unit = await ops.unitState(name);
        active.set(name, unit.active === "active");
        ops.print(`remote: ${name} ${unit.active}/${unit.sub} (load ${unit.load}) pid ${unit.pid} invocation ${unit.invocation} since ${unit.since} restarts ${unit.restarts}`);
      }
      const state = await ops.inspect();
      const healthy = active.get(UNIT) === true && (await ops.healthy(3000));
      const open = await retiredPortsClosed(ops, 0);
      const release = state.app.kind === "release" ? state.app.release : state.app.kind;
      ops.print(`remote: app -> release ${release}`);
      ops.print(`remote: releases ${state.releases.filter((n) => RELEASE_NAME.test(n)).sort().join(", ") || "none"}`);
      ops.print(`remote: ${SERVICE_URL}/healthz ${healthy ? "200 ok (deployed certificate)" : "not answering"}`);
      for (const port of [LEGACY_PORT, STANDIN_PORT]) ops.print(`remote: ${SERVICE_HOST}:${port} ${open.includes(port) ? "still accepts connections" : "closed"}`);
      const dev = (await ops.devContainers()).filter((name) => DEV_CONTAINER_NAME.test(name)).sort();
      ops.print(`remote: dev containers running: ${dev.join(", ") || "none"}`);
      if (!healthy) throw new Failure(`${UNIT} is not running healthy; run npm run remote -- restart or npm run deploy`);
      if (active.get(STANDIN_UNIT) === true) throw new Failure(`the withdrawn ${STANDIN_UNIT} is still running; run npm run remote -- restart to stop it`);
      if (open.length > 0) throw new Failure(`${open.map((port) => `${SERVICE_HOST}:${port}`).join(" and ")} still accept${open.length > 1 ? "" : "s"} connections; nothing of ours may listen there`);
      return;
    }
    case "logs": {
      const lines = extra === undefined ? 50 : Number(extra);
      if (!Number.isInteger(lines) || lines < 1 || lines > 1000) throw new Failure("logs takes a line count from 1 to 1000");
      ops.print(`remote: last ${lines} journal lines of ${UNIT}:`);
      for (const line of sanitizeLines(await ops.journal(lines, UNIT), lines)) ops.print(line);
      return;
    }
    case "stop":
      await withLock(ops, async () => {
        await stopUnits(ops);
        for (const port of [SERVICE_PORT, STANDIN_PORT]) {
          if (!(await ops.portClosed(port, STOP_TIMEOUT_MS))) throw new Failure(`${UNIT} was stopped but ${SERVICE_HOST}:${port} still accepts connections`);
        }
      });
      ops.print(`remote: ${UNIT} stopped; ${SERVICE_HOST}:${SERVICE_PORT} and ${SERVICE_HOST}:${STANDIN_PORT} are closed`);
      return;
    case "restart": {
      const node = await ops.remoteNode();
      const release = await withLock(ops, async () => {
        const state = await ops.inspect();
        if (state.app.kind !== "release") throw new Failure(`no deployed release at ${APP}; run npm run deploy`);
        await stopUnits(ops);
        await startUnit(ops, node, `${UNIT} was restarted on release ${state.app.release}`);
        return state.app.release;
      });
      ops.print(`remote: ${UNIT} restarted on release ${release}; healthy at ${SERVICE_URL}`);
      return;
    }
    case "db":
      return db(extra, ops);
    default:
      throw new Failure(USAGE);
  }
}
