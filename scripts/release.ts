// C-07 Deploy and service control as ordered steps over a host interface, so the order and the
// failure handling can be tested offline (Flows 2–3). The real steps (SSH, Git, systemd, HTTP)
// are in release-ops.ts. Independent of src/: node: built-ins and scripts/ only.
import { ARENA, Failure, HEALTH_TIMEOUT_MS, SERVICE_HOST, SERVICE_PORT, SERVICE_URL, SSH_HOST, UNIT } from "./ubuntu.ts";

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
  print(line: string): void;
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

const USAGE = "usage: npm run remote -- status|stop|logs|restart";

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
    default:
      throw new Failure(USAGE);
  }
}
