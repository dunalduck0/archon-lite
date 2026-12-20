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
  Failure,
  HEALTH_TIMEOUT_MS,
  SERVICE_HOST,
  SERVICE_PORT,
  SERVICE_URL,
  SSH_HOST,
  UNIT,
} from "./ubuntu.ts";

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
  stop(): Promise<void>;
  /** Moves the legacy checkout to `~/arena/c1/<name>`, outside releases/. */
  moveLegacyAside(name: string): Promise<void>;
  /** Atomically points `app` at `releases/<release>`. */
  switchTo(release: string): Promise<void>;
  /** Creates the transient unit; false when systemd refuses it. */
  start(node: string): Promise<boolean>;
  healthy(timeoutMs: number): Promise<boolean>;
  portClosed(timeoutMs: number): Promise<boolean>;
  journal(lines: number): Promise<string>;
  prune(releases: string[]): Promise<void>;
  unitState(): Promise<UnitState>;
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

async function unhealthy(ops: ReleaseOps, what: string, extra: string[] = []): Promise<Failure> {
  const journal = sanitizeLines(await ops.journal(JOURNAL_LINES), JOURNAL_LINES);
  return new Failure(`${what}, but ${SERVICE_URL}/healthz did not return 200 within ${HEALTH_TIMEOUT_MS / 1000} s`, [
    `last ${JOURNAL_LINES} journal lines of ${UNIT}:`,
    ...journal,
    ...extra,
  ]);
}

/** `npm run deploy`: ship HEAD as a new release and make it the running service (Flow 2). */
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
    // Flow 2: the database must be up before the running unit is touched.
    try {
      await dbUpChecked(ops);
    } catch (error) {
      const reason = error instanceof Failure ? error.message : `unexpected ${error instanceof Error ? error.name : typeof error}`;
      throw new Failure(`the database is not ready (${reason}); app and the running service are unchanged; run npm run remote -- db status`);
    }
    await ops.stop();
    if (state.app.kind === "legacy") {
      const aside = `legacy-v0.1-${utcStamp(ops.now())}`;
      await ops.moveLegacyAside(aside);
      ops.print(`deploy: moved the v0.1 checkout to ~/${ARENA}/${aside}`);
    }
    await ops.switchTo(release);
    if (!(await ops.start(node)) || !(await ops.healthy(HEALTH_TIMEOUT_MS))) {
      const earlier = state.releases.filter((n) => RELEASE_NAME.test(n)).sort();
      const back = earlier.at(-1);
      throw await unhealthy(ops, `release ${release} is now app and ${UNIT} was started; no release was removed`, [
        `releases kept: ${[...earlier, release].join(", ")}`,
        back === undefined
          ? "no earlier release to switch back to"
          : `switch back by hand: ssh ${SSH_HOST} 'cd ~/${ARENA} && ln -sfn releases/${back} app.new && mv -T app.new app' then npm run remote -- restart`,
      ]);
    }
    const prune = releasesToPrune([...state.releases, release], release);
    if (prune.length > 0) await ops.prune(prune);
    ops.print(
      `deploy: commit ${commit.short} is live at ${SERVICE_URL} (release ${release}${prune.length > 0 ? `; pruned ${prune.length} old release(s)` : ""})`,
    );
  });
}

const USAGE = "usage: npm run remote -- status|stop|logs|restart|db up|db status|db stop|db test";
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

/** `npm run remote -- status|stop|logs [lines]|restart`. */
export async function remote(args: readonly string[], ops: ReleaseOps): Promise<void> {
  const [command, extra] = args;
  switch (command) {
    case "status": {
      const unit = await ops.unitState();
      const state = await ops.inspect();
      const ok = unit.active === "active" && (await ops.healthy(3000));
      const release = state.app.kind === "release" ? state.app.release : state.app.kind;
      ops.print(`remote: ${UNIT} ${unit.active}/${unit.sub} (load ${unit.load}) pid ${unit.pid} invocation ${unit.invocation} since ${unit.since} restarts ${unit.restarts}`);
      ops.print(`remote: app -> release ${release}`);
      ops.print(`remote: releases ${state.releases.filter((n) => RELEASE_NAME.test(n)).sort().join(", ") || "none"}`);
      ops.print(`remote: ${SERVICE_URL}/healthz ${ok ? "200 ok" : "not answering"}`);
      if (!ok) throw new Failure(`${UNIT} is not running healthy; run npm run remote -- restart or npm run deploy`);
      return;
    }
    case "logs": {
      const lines = extra === undefined ? 50 : Number(extra);
      if (!Number.isInteger(lines) || lines < 1 || lines > 1000) throw new Failure("logs takes a line count from 1 to 1000");
      for (const line of sanitizeLines(await ops.journal(lines), lines)) ops.print(line);
      return;
    }
    case "stop":
      await withLock(ops, async () => {
        await ops.stop();
        if (!(await ops.portClosed(STOP_TIMEOUT_MS))) {
          throw new Failure(`${UNIT} was stopped but ${SERVICE_HOST}:${SERVICE_PORT} still accepts connections`);
        }
      });
      ops.print(`remote: ${UNIT} stopped; ${SERVICE_HOST}:${SERVICE_PORT} is closed`);
      return;
    case "restart": {
      const node = await ops.remoteNode();
      const release = await withLock(ops, async () => {
        const state = await ops.inspect();
        if (state.app.kind !== "release") throw new Failure(`no deployed release at ${APP}; run npm run deploy`);
        await ops.stop();
        if (!(await ops.start(node)) || !(await ops.healthy(HEALTH_TIMEOUT_MS))) {
          throw await unhealthy(ops, `${UNIT} was restarted on release ${state.app.release}`);
        }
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
