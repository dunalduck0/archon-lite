// The real C-07 steps: Git on this machine, bash over SSH on the host, systemd's user manager
// and HTTP/TCP probes from this machine. Every remote step writes only under ~/arena/c1 (A-13);
// values reach the scripts only after validation, as single-quoted assignments.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { RELEASE_NAME, sanitizeLines, utcStamp } from "./release.ts";
import type { AppTarget, Commit, ReleaseOps, RemoteState, UnitState } from "./release.ts";
import {
  ARENA,
  bashCommand,
  Failure,
  QUICK_TIMEOUT_MS,
  remoteNode,
  SERVICE_HOST,
  SERVICE_PORT,
  serviceHealthy,
  servicePortClosed,
  ssh,
  SSH_HOST,
  UNIT,
} from "./ubuntu.ts";

const run = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, "..");
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const SAFE_VALUE = /^[A-Za-z0-9._/:@ -]*$/;
const NODE_PATH = /^\/[A-Za-z0-9._/-]+$/;

/** Prelude plus body; `$A` is the arena, `$UNIT` the unit, `vars` validated assignments. */
function script(body: string, vars: Record<string, string> = {}): string {
  const assignments = Object.entries(vars).map(([key, value]) => {
    if (!SAFE_VALUE.test(value)) throw new Failure(`unsafe value for ${key}`);
    return `${key}='${value}'`;
  });
  return ["set -eu", "umask 077", `A="$HOME/${ARENA}"`, `UNIT='${UNIT}'`, ...assignments, body.trim(), ""].join("\n");
}

const INSPECT = `
if [ -L "$A/app" ]; then echo "app=link $(readlink "$A/app")"
elif [ -d "$A/app" ]; then
  if [ -d "$A/app/.git" ] && grep -q '"name": "archon-lite"' "$A/app/package.json" 2>/dev/null; then echo "app=legacy"; else echo "app=folder"; fi
elif [ -e "$A/app" ]; then echo "app=other"
else echo "app=missing"; fi
if [ -d "$A/releases" ]; then
  for d in "$A/releases"/*; do if [ -d "$d" ]; then echo "release=\${d##*/}"; fi; done
fi`;

const LOCK = `
mkdir -p "$A"
if mkdir "$A/deploy.lock" 2>/dev/null; then printf '%s\\n' "$RUN" > "$A/deploy.lock/owner"; echo acquired
else echo "held $(head -c 120 "$A/deploy.lock/owner" 2>/dev/null | tr -cd 'A-Za-z0-9._-')"; fi`;

const UNLOCK = `
if [ -d "$A/deploy.lock" ] && [ "$(cat "$A/deploy.lock/owner" 2>/dev/null)" = "$RUN" ]; then rm -rf "$A/deploy.lock"; fi`;

/** Holding the lock, any other scratch release is a leftover of an interrupted run. */
const UPLOAD = `
mkdir -p "$A/releases"
rm -rf "$A/releases/".*.partial
P="$A/releases/.$RELEASE.partial"
mkdir "$P"
tar -x -f - -C "$P"`;

const INSTALL = `
P="$A/releases/.$RELEASE.partial"
mkdir -p "$A/npm-cache" "$A/tmp" "$A/cache"
cd "$P"
set +e
PATH="\${NODE%/*}:$PATH" TMPDIR="$A/tmp" XDG_CACHE_HOME="$A/cache" npm_config_cache="$A/npm-cache" \\
  npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false \\
  "\${NODE%/*}/npm" ci --omit=dev 2>&1
code=$?
set -e
if [ "$code" -ne 0 ]; then exit 10; fi
mv "$P" "$A/releases/$RELEASE"`;

const DISCARD = `rm -rf "$A/releases/.$RELEASE.partial"`;

const STOP = `
systemctl --user stop "$UNIT" 2>/dev/null || true
systemctl --user reset-failed "$UNIT" 2>/dev/null || true
echo "state=$(systemctl --user show "$UNIT" -p ActiveState --value 2>/dev/null || true)"`;

const MOVE_ASIDE = `
if [ -L "$A/app" ] || [ ! -d "$A/app/.git" ]; then exit 3; fi
if [ -e "$A/$ASIDE" ]; then exit 4; fi
mv "$A/app" "$A/$ASIDE"`;

const SWITCH = `
if [ ! -d "$A/releases/$RELEASE" ]; then exit 3; fi
if [ -e "$A/app" ] && [ ! -L "$A/app" ]; then exit 4; fi
ln -sfn "releases/$RELEASE" "$A/.app.new"
mv -T "$A/.app.new" "$A/app"`;

const START = `
mkdir -p "$A/data" "$A/tmp" "$A/cache"
systemd-run --user --unit=${UNIT} --description="Archon-Lite (c1)" \\
  -p Restart=on-failure -p RestartSec=2 \\
  -p WorkingDirectory="$A/app" \\
  -E ARCHON_HOST=${SERVICE_HOST} \\
  -E ARCHON_PORT=${SERVICE_PORT} \\
  -E ARCHON_DATA_DIR="$A/data" \\
  -E TMPDIR="$A/tmp" \\
  -E XDG_CACHE_HOME="$A/cache" \\
  "$NODE" src/main.ts`;

const JOURNAL = `journalctl --user -u "$UNIT" -n "$LINES" --no-pager -o short-iso 2>&1 || true`;

const PRUNE = `
for n in $NAMES; do
  case "$n" in */*|.*) exit 3;; esac
  rm -rf "$A/releases/$n"
done`;

const STATUS = `systemctl --user show "$UNIT" -p LoadState -p ActiveState -p SubState -p MainPID -p InvocationID -p ExecMainStartTimestamp -p NRestarts 2>/dev/null || true`;

/** The unit creation step for a Node path (exported for the arena checks). */
export function startScript(node: string): string {
  if (!NODE_PATH.test(node)) throw new Failure("unsafe Node path");
  return script(START, { NODE: node });
}

/** Every remote step with sample values, for the offline arena checks (A-13). */
export function remoteScripts(): Record<string, string> {
  const release = { RELEASE: "20261220T000000Z-0123456" };
  return {
    inspect: script(INSPECT),
    lock: script(LOCK, { RUN: "deploy-x" }),
    unlock: script(UNLOCK, { RUN: "deploy-x" }),
    upload: script(UPLOAD, release),
    install: script(INSTALL, { ...release, NODE: "/usr/local/bin/node" }),
    discard: script(DISCARD, release),
    stop: script(STOP),
    moveAside: script(MOVE_ASIDE, { ASIDE: "legacy-v0.1-20261220T000000Z" }),
    switch: script(SWITCH, release),
    start: startScript("/usr/local/bin/node"),
    journal: script(JOURNAL, { LINES: "20" }),
    prune: script(PRUNE, { NAMES: "a b" }),
    status: script(STATUS),
  };
}

async function step(
  name: string,
  text: string,
  options: { timeoutMs?: number; input?: Parameters<typeof ssh>[1]["input"]; allow?: number[] } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const result = await ssh(bashCommand(text), { timeoutMs: options.timeoutMs ?? QUICK_TIMEOUT_MS, input: options.input });
  if (result.code === 255) throw new Failure(`could not reach ${SSH_HOST} over SSH during ${name}`);
  if (result.code !== 0 && !(options.allow ?? []).includes(result.code ?? -1)) {
    throw new Failure(`the ${name} step failed on ${SSH_HOST} (exit ${String(result.code)})`, sanitizeLines(`${result.stderr}\n${result.stdout}`));
  }
  return result;
}

function appTarget(line: string | undefined): AppTarget {
  const value = (line ?? "").replace(/^app=/, "");
  if (value === "missing") return { kind: "missing" };
  if (value === "legacy") return { kind: "legacy" };
  if (value === "folder") return { kind: "unexpected", detail: "a folder that is not the v0.1 checkout" };
  const link = /^link releases\/(.+)$/.exec(value)?.[1];
  if (link !== undefined && RELEASE_NAME.test(link)) return { kind: "release", release: link };
  if (value.startsWith("link ")) return { kind: "unexpected", detail: "a link outside releases/" };
  return { kind: "unexpected", detail: "not a folder or link" };
}

async function git(args: string[]): Promise<string> {
  try {
    return (await run("git", args, { cwd: repoRoot, windowsHide: true })).stdout;
  } catch {
    throw new Failure(`git ${args[0] ?? ""} failed in this checkout`);
  }
}

/** Uploads `git archive <commit>` into the release's scratch folder. */
async function upload(release: string, commit: string): Promise<void> {
  const archive = spawn("git", ["archive", "--format=tar", commit], { cwd: repoRoot, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  const archived = new Promise<number | null>((done, fail) => {
    archive.once("error", () => fail(new Failure("could not run git archive")));
    archive.once("exit", done);
  });
  await step("upload", script(UPLOAD, { RELEASE: release }), { input: archive.stdout, timeoutMs: UPLOAD_TIMEOUT_MS });
  if ((await archived) !== 0) throw new Failure("git archive failed in this checkout");
}

export function createReleaseOps(label: "deploy" | "remote", print: (line: string) => void): ReleaseOps {
  return {
    async head(): Promise<Commit> {
      const full = (await git(["rev-parse", "HEAD"])).trim();
      const [short = "", subject = ""] = (await git(["log", "-1", "--format=%h%n%s", full])).split("\n");
      return { full, short: short.trim(), subject: subject.trim() };
    },
    async dirty() {
      return (await git(["status", "--porcelain"])).trim() !== "";
    },
    remoteNode,
    runId: () => `${label}-${utcStamp(new Date())}-${randomBytes(4).toString("hex")}`,
    now: () => new Date(),
    async lock(runId) {
      const out = (await step("lock", script(LOCK, { RUN: runId }))).stdout.trim();
      return out === "acquired" ? { acquired: true } : { acquired: false, owner: out.replace(/^held ?/, "") || "unknown" };
    },
    async unlock(runId) {
      await step("unlock", script(UNLOCK, { RUN: runId }));
    },
    async inspect(): Promise<RemoteState> {
      const lines = (await step("inspect", script(INSPECT))).stdout.split("\n").map((l) => l.trim());
      return {
        app: appTarget(lines.find((l) => l.startsWith("app="))),
        releases: lines.filter((l) => l.startsWith("release=")).map((l) => l.slice("release=".length)),
      };
    },
    upload,
    async install(release, node) {
      if (!NODE_PATH.test(node)) throw new Failure("unsafe Node path");
      const result = await step("install", script(INSTALL, { RELEASE: release, NODE: node }), { timeoutMs: INSTALL_TIMEOUT_MS, allow: [10] });
      return { ok: result.code === 0, output: `${result.stdout}\n${result.stderr}` };
    },
    async discard(release) {
      await step("discard", script(DISCARD, { RELEASE: release }));
    },
    async stop() {
      const state = (await step("stop", script(STOP))).stdout.trim();
      if (/^state=(active|activating|deactivating|reloading)/.test(state)) throw new Failure(`${UNIT} did not stop (${state})`);
    },
    async moveLegacyAside(name) {
      await step("move the v0.1 checkout aside", script(MOVE_ASIDE, { ASIDE: name }));
    },
    async switchTo(release) {
      await step("switch app", script(SWITCH, { RELEASE: release }));
    },
    async start(node) {
      const result = await ssh(bashCommand(startScript(node)), { timeoutMs: QUICK_TIMEOUT_MS });
      if (result.code === 255) throw new Failure(`could not reach ${SSH_HOST} over SSH while starting ${UNIT}`);
      return result.code === 0;
    },
    healthy: serviceHealthy,
    portClosed: servicePortClosed,
    async journal(lines) {
      return (await step("journal", script(JOURNAL, { LINES: String(lines) }))).stdout;
    },
    async prune(names) {
      if (!names.every((n) => RELEASE_NAME.test(n))) throw new Failure("refusing to prune an unexpected name");
      await step("prune", script(PRUNE, { NAMES: names.join(" ") }));
    },
    async unitState(): Promise<UnitState> {
      const values = new Map<string, string>();
      for (const line of (await step("status", script(STATUS))).stdout.split("\n")) {
        const at = line.indexOf("=");
        if (at > 0) values.set(line.slice(0, at), line.slice(at + 1).trim());
      }
      const get = (key: string) => values.get(key) || "-";
      return {
        load: get("LoadState"),
        active: get("ActiveState"),
        sub: get("SubState"),
        pid: get("MainPID"),
        invocation: get("InvocationID"),
        since: get("ExecMainStartTimestamp"),
        restarts: get("NRestarts"),
      };
    },
    print,
  };
}
