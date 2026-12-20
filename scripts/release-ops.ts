// The real C-07 steps: Git on this machine, bash over SSH on the host, systemd's user manager
// and HTTP/TCP probes from this machine. Every remote step writes only under ~/arena/c1 (A-13);
// values reach the scripts only after validation, as single-quoted assignments.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { RELEASE_NAME, sanitizeLines, utcStamp } from "./release.ts";
import type { AppTarget, Commit, DbState, ReleaseOps, RemoteState, UnitState } from "./release.ts";
import type { ImportedArchive } from "./remote-check.ts";
import {
  ARENA,
  bashCommand,
  DB_IMAGE,
  DB_PASSWORD_FILE,
  DB_SERVICE_URL,
  DB_TEST_URL,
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
const DB_UP_TIMEOUT_MS = 5 * 60 * 1000;
const DB_TEST_TIMEOUT_MS = 15 * 60 * 1000;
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
  -E ARCHON_STORE=postgres \\
  -E ARCHON_DATABASE_URL='${DB_SERVICE_URL}' \\
  -E ARCHON_DATABASE_PASSWORD_FILE="$A/${DB_PASSWORD_FILE}" \\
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

/**
 * `db up` (C-07, A-13, A-16): password file once (0600, never printed), volume, container with the
 * pinned image, loopback port, 1 GiB and unless-stopped, then readiness, effective limits and c1_test.
 * Refusals print `error: <reason>` and exit 3. Every Docker command names c1-pg or c1-pgdata.
 */
const DB_UP = `
PW="$A/data/db-password"
fail() { echo "error: $1"; exit 3; }
mkdir -p "$A/data"
if docker volume inspect c1-pgdata >/dev/null 2>&1; then volume=kept; else volume=new; fi
if [ ! -e "$PW" ] && [ ! -L "$PW" ]; then
  if [ "$volume" = kept ]; then fail "the volume c1-pgdata exists but $PW is missing; restore the password file first"; fi
  rm -f "$PW.new"
  tr -dc A-Za-z0-9 </dev/urandom | head -c 40 > "$PW.new"
  chmod 600 "$PW.new"
  mv "$PW.new" "$PW"
  echo "password_file=created"
else
  echo "password_file=kept"
fi
if [ -L "$PW" ] || [ ! -f "$PW" ] || [ ! -s "$PW" ]; then fail "$PW must be a non-empty regular file"; fi
if [ "$(stat -c %a "$PW")" != 600 ]; then fail "$PW must have mode 600"; fi
if [ "$volume" = new ]; then docker volume create c1-pgdata >/dev/null; volume=created; fi
echo "volume=$volume"
state=missing
if docker container inspect c1-pg >/dev/null 2>&1; then state=$(docker container inspect -f '{{.State.Status}}' c1-pg); fi
if [ "$state" = missing ]; then
  docker run -d --name c1-pg --memory 1g --restart unless-stopped -p 127.0.0.1:4132:5432 \\
    -v c1-pgdata:/var/lib/postgresql/data -v "$PW:/run/secrets/db-password:ro" \\
    -e POSTGRES_USER=archon -e POSTGRES_DB=archon -e POSTGRES_PASSWORD_FILE=/run/secrets/db-password \\
    "$IMAGE" >/dev/null
  echo "container=created"
else
  config=$(docker container inspect -f '{{.Config.Image}} {{json .HostConfig.PortBindings}} {{.HostConfig.Memory}} {{.HostConfig.RestartPolicy.Name}}' c1-pg)
  if [ "$config" != "$IMAGE {\\"5432/tcp\\":[{\\"HostIp\\":\\"127.0.0.1\\",\\"HostPort\\":\\"4132\\"}]} 1073741824 unless-stopped" ]; then
    fail "c1-pg exists with other settings than the design (image, port, memory or restart policy); fix it by hand"
  fi
  if docker container inspect -f '{{range .Config.Env}}{{println .}}{{end}}' c1-pg | grep -q '^POSTGRES_PASSWORD='; then
    fail "c1-pg has a POSTGRES_PASSWORD variable; it must read the password file"
  fi
  if ! docker container inspect -f '{{range .Mounts}}{{println .Name .Destination}}{{end}}' c1-pg | grep -qx 'c1-pgdata /var/lib/postgresql/data'; then
    fail "c1-pg does not keep its data in the volume c1-pgdata"
  fi
  if [ "$state" = running ]; then echo "container=reused"; else docker start c1-pg >/dev/null; echo "container=started"; fi
fi
deadline=$((SECONDS + 60))
until docker exec c1-pg pg_isready -q -h 127.0.0.1 -U archon -d archon; do
  if [ "$SECONDS" -ge "$deadline" ]; then fail "c1-pg did not accept connections within 60 s"; fi
  sleep 1
done
limit=$(docker exec c1-pg cat /sys/fs/cgroup/memory.max)
if [ "$limit" != 1073741824 ]; then
  docker stop c1-pg >/dev/null
  fail "the 1 GiB memory limit is not in effect in c1-pg (memory.max $limit); c1-pg was stopped"
fi
published=$(docker port c1-pg 5432/tcp | tr '\\n' ' ' | sed 's/ $//')
if [ "$published" != "127.0.0.1:4132" ]; then
  docker stop c1-pg >/dev/null
  fail "c1-pg is published at $published, not 127.0.0.1:4132 only; c1-pg was stopped"
fi
if [ "$(docker exec c1-pg psql -U archon -d archon -tAc "SELECT count(*) FROM pg_database WHERE datname = 'c1_test'")" = 0 ]; then
  docker exec c1-pg createdb -U archon c1_test
  echo "test_db=created"
else
  echo "test_db=kept"
fi`;

/** `db status`: key=value facts; the evaluation is dbProblems() on this machine. */
const DB_STATUS = `
state=missing
if docker container inspect c1-pg >/dev/null 2>&1; then state=$(docker container inspect -f '{{.State.Status}}' c1-pg); fi
echo "state=$state"
if [ "$state" != missing ]; then
  docker container inspect -f 'id={{.Id}}{{println}}created={{.Created}}{{println}}started={{.State.StartedAt}}{{println}}image={{.Config.Image}}{{println}}memory={{.HostConfig.Memory}}{{println}}restart={{.HostConfig.RestartPolicy.Name}}{{println}}bindings={{json .HostConfig.PortBindings}}' c1-pg
  if docker container inspect -f '{{range .Config.Env}}{{println .}}{{end}}' c1-pg | grep -q '^POSTGRES_PASSWORD='; then echo "password_env=yes"; else echo "password_env=no"; fi
  echo "published=$(docker port c1-pg 5432/tcp 2>/dev/null | tr '\\n' ' ' | sed 's/ $//')"
  if [ "$state" = running ]; then
    echo "memory_max=$(docker exec c1-pg cat /sys/fs/cgroup/memory.max 2>/dev/null || echo unknown)"
    if docker exec c1-pg pg_isready -q -h 127.0.0.1 -U archon -d archon; then echo "ready=yes"; else echo "ready=no"; fi
    echo "test_db=$(docker exec c1-pg psql -U archon -d archon -tAc "SELECT count(*) FROM pg_database WHERE datname = 'c1_test'" 2>/dev/null || echo unknown)"
  fi
fi
volume=missing
if docker volume inspect c1-pgdata >/dev/null 2>&1; then volume=$(docker volume inspect -f '{{.CreatedAt}}' c1-pgdata); fi
echo "volume=$volume"
echo "password_file=$(stat -c %a "$A/data/db-password" 2>/dev/null || echo missing)"`;

/** `db stop`: stops the container only; the volume and password file stay. */
const DB_STOP = `
state=missing
if docker container inspect c1-pg >/dev/null 2>&1; then
  docker stop c1-pg >/dev/null
  state=$(docker container inspect -f '{{.State.Status}}' c1-pg)
fi
echo "state=$state"`;

/**
 * The host's `npm run test:pg` run step, shared with M-10: `$S` is a scratch folder (`$S/tmp`,
 * `$S/cache`) and the current folder a production install. Only the test database, never the service's.
 */
export const TEST_PG_RUN = `
if [ ! -f "$A/${DB_PASSWORD_FILE}" ]; then echo "error: no database password file; run npm run remote -- db up"; exit 3; fi
PATH="\${NODE%/*}:$PATH" TMPDIR="$S/tmp" XDG_CACHE_HOME="$S/cache" npm_config_cache="$A/npm-cache" \\
  npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false \\
  ARCHON_TEST_DATABASE_URL='${DB_TEST_URL}' ARCHON_DATABASE_PASSWORD_FILE="$A/${DB_PASSWORD_FILE}" \\
  timeout 600 "\${NODE%/*}/npm" run test:pg`;

/** A unique arena candidate from the tar on stdin, the release install, test:pg, unconditional cleanup. */
const TEST_PG = `
mkdir -p "$A/npm-cache"
S=$(mktemp -d "$A/c1-pgtest-XXXXXX")
trap 'rm -rf "$S"' EXIT
trap 'exit 130' HUP INT TERM
mkdir "$S/app" "$S/tmp" "$S/cache"
tar -x -f - -C "$S/app"
cd "$S/app"
echo "test-pg-ubuntu: staged in $S with Node $("$NODE" --version)"
set +e
PATH="\${NODE%/*}:$PATH" TMPDIR="$S/tmp" XDG_CACHE_HOME="$S/cache" npm_config_cache="$A/npm-cache" \\
  npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false \\
  "\${NODE%/*}/npm" ci --omit=dev > "$S/npm-ci.log" 2>&1
code=$?
if [ "$code" -ne 0 ]; then tail -n 20 "$S/npm-ci.log"; exit 10; fi
echo "test-pg-ubuntu: npm ci --omit=dev installed $(ls node_modules | wc -l) top-level packages"
${TEST_PG_RUN}`;

/** `db test` (C-07): test:pg in the deployed app against c1_test, with its own arena temp folders, always removed. */
const DB_TEST = `
cd "$A/app" || { echo "error: no deployed app; run npm run deploy"; exit 3; }
mkdir -p "$A/npm-cache"
S=$(mktemp -d "$A/c1-dbtest-XXXXXX")
trap 'rm -rf "$S"' EXIT
trap 'exit 130' HUP INT TERM
mkdir "$S/tmp" "$S/cache"
echo "db test: release $(readlink "$A/app") with Node $("$NODE" --version)"
${TEST_PG_RUN}`;

/**
 * Flow 4's import evidence: the newest \`data/sessions.imported-*\` folder read through the deployed
 * file store (same skip rules as the import), printed as \`session=<id> <settled 0|1> <messages>\`.
 * Read-only: nothing is written, moved or imported.
 */
const IMPORTED = `
cd "$A/app" || { echo "error: no deployed app; run npm run deploy"; exit 3; }
for D in "$A/data"/sessions.imported-*; do :; done
if [ ! -d "$D" ]; then echo "error: no sessions.imported-* folder in the data folder"; exit 3; fi
echo "folder=\${D##*/}"
"$NODE" --input-type=module -e '
import { createFileStore } from "./src/store/file-store.ts";
const sessions = await createFileStore(process.argv[1], { log: function () {} }).loadAll();
for (const s of sessions) console.log("session=" + s.id + " " + (s.state !== "running" && s.partial === null ? 1 : 0) + " " + s.messages.length);
' "$D"`;

/** The host test:pg run for a Node path (exported for the arena checks). */
export function testPgScript(node: string): string {
  if (!NODE_PATH.test(node)) throw new Failure("unsafe Node path");
  return script(TEST_PG, { NODE: node });
}

function dbTestScript(node: string): string {
  if (!NODE_PATH.test(node)) throw new Failure("unsafe Node path");
  return script(DB_TEST, { NODE: node });
}

function importedScript(node: string): string {
  if (!NODE_PATH.test(node)) throw new Failure("unsafe Node path");
  return script(IMPORTED, { NODE: node });
}

const SESSION_LINE = /^session=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) ([01]) (\d{1,6})$/;
const ARCHIVE_NAME = /^sessions\.imported-\d{8}T\d{6}Z$/;

/** The v0.2 sessions the import archived (Flow 4): the newest folder's IDs and message counts. */
export async function readImportedSessions(node: string): Promise<ImportedArchive> {
  const result = await step("read the imported sessions", importedScript(node), { allow: [3] });
  const lines = result.stdout.split("\n").map((l) => l.trim());
  if (result.code === 3) throw new Failure(lines.find((l) => l.startsWith("error: "))?.slice("error: ".length) ?? "no imported sessions");
  const folder = lines.find((l) => l.startsWith("folder="))?.slice("folder=".length) ?? "";
  if (!ARCHIVE_NAME.test(folder)) throw new Failure("unexpected name of the imported sessions folder");
  const sessions = lines.flatMap((line) => {
    const match = SESSION_LINE.exec(line);
    return match ? [{ id: match[1] ?? "", settled: match[2] === "1", messages: Number(match[3]) }] : [];
  });
  return { folder, sessions };
}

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
    dbUp: script(DB_UP, { IMAGE: DB_IMAGE }),
    dbStatus: script(DB_STATUS),
    dbStop: script(DB_STOP),
    testPg: testPgScript("/usr/local/bin/node"),
    dbTest: dbTestScript("/usr/local/bin/node"),
    imported: importedScript("/usr/local/bin/node"),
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
    async dbUp() {
      const result = await step("db up", script(DB_UP, { IMAGE: DB_IMAGE }), { timeoutMs: DB_UP_TIMEOUT_MS, allow: [3] });
      const lines = result.stdout.split("\n").map((l) => l.trim());
      if (result.code === 3) {
        const reason = lines.find((l) => l.startsWith("error: "))?.slice("error: ".length) ?? "refused";
        throw new Failure(sanitizeLines(reason, 1)[0] ?? "db up refused");
      }
      return lines.filter((l) => /^[a-z_]+=/.test(l));
    },
    async dbStatus(): Promise<DbState> {
      return keyValues((await step("db status", script(DB_STATUS))).stdout);
    },
    async dbStop() {
      return keyValues((await step("db stop", script(DB_STOP))).stdout).state ?? "unknown";
    },
    async dbTest(node) {
      const result = await ssh(bashCommand(dbTestScript(node)), { timeoutMs: DB_TEST_TIMEOUT_MS });
      if (result.code === 255) throw new Failure(`could not reach ${SSH_HOST} over SSH during db test`);
      return { code: result.code, output: `${result.stdout}\n${result.stderr}` };
    },
    print,
  };
}

function keyValues(text: string): DbState {
  const values: DbState = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) values[line.slice(0, at)] = line.slice(at + 1).trim();
  }
  return values;
}
