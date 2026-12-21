// The real C-07 steps: Git on this machine, bash over SSH on the host, systemd's user manager
// and HTTPS/HTTP/TCP probes from this machine. Every remote step writes only under ~/arena/c1 (A-13);
// values reach the scripts only after validation, as single-quoted assignments.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { RELEASE_NAME, sanitizeLines, utcStamp } from "./release.ts";
import type { AppTarget, Commit, DbState, ReleaseOps, RemoteState, UnitState } from "./release.ts";
import { CODE_WORD_PROMPT } from "./remote-check.ts";
import type { Authors, PreDeploySession, RepositoryEvidence, TokenCounts, Verification } from "./remote-check.ts";
import {
  ARENA,
  ARENA_REPOSITORY,
  BACKUP_BEFORE_SCHEMA,
  BACKUP_PREFIX,
  BACKUPS_DIR,
  bashCommand,
  DB_IMAGE,
  DB_PASSWORD_FILE,
  DB_SERVICE_URL,
  DB_TEST_URL,
  DEV_IMAGE,
  DEV_LIMITS,
  DEV_PREFIX,
  Failure,
  GITDIRS_DIR,
  GITHUB_CLIENT_ID,
  MIN_GIT,
  OWNER_GITHUB_ID,
  PEM_CERTIFICATE,
  portClosed,
  QUICK_TIMEOUT_MS,
  remoteNode,
  SERVICE_HOST,
  SERVICE_PORT,
  serviceHealthy,
  ssh,
  SSH_HOST,
  STANDIN_LEFTOVERS,
  STANDIN_UNIT,
  TLS_CERT_FILE,
  TLS_DAYS,
  TLS_KEY_FILE,
  UNIT,
  UNITS,
  WORKTREES_DIR,
} from "./ubuntu.ts";

const run = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, "..");
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const DB_UP_TIMEOUT_MS = 5 * 60 * 1000;
const DB_TEST_TIMEOUT_MS = 15 * 60 * 1000;
const BACKUP_TIMEOUT_MS = 10 * 60 * 1000;
const SAFE_VALUE = /^[A-Za-z0-9._/:@ -]*$/;
const NODE_PATH = /^\/[A-Za-z0-9._/-]+$/;

/** Prelude plus body; `$A` is the arena, `$UNIT` the unit (`vars.UNIT`, default c1-archon), `vars` validated assignments. */
function script(body: string, vars: Record<string, string> = {}): string {
  const { UNIT: unit = UNIT, ...rest } = vars;
  if (!(UNITS as readonly string[]).includes(unit)) throw new Failure(`unknown unit ${JSON.stringify(unit)}`);
  const assignments = Object.entries(rest).map(([key, value]) => {
    if (!SAFE_VALUE.test(value)) throw new Failure(`unsafe value for ${key}`);
    return `${key}='${value}'`;
  });
  return ["set -eu", "umask 077", `A="$HOME/${ARENA}"`, `UNIT='${unit}'`, ...assignments, body.trim(), ""].join("\n");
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

/** The rootless Docker daemon's socket, as the service and the checks address it (A-28). */
const DOCKER_SOCKET = "/run/user/$UID/docker.sock";

/**
 * Flow 3's host preparation (C-07, A-13, A-20, A-28), under umask 077 and before the unit stops:
 * git 2.31 or later, a rootless Docker daemon at the service's socket and
 * the pinned node:24-alpine digest, only inspected (never pulled, tagged or removed). Then the
 * self-signed certificate (P-256, SAN IP, 825 days, key 0600) is made once and then only checked.
 * No host credential is read: per-user tokens come only from the product's sign-in (A-29). Prints
 * key=value facts; a refusal prints \`error: <reason>\` and exits 3.
 */
const PREPARE = `
fail() { echo "error: $1"; exit 3; }
v=$(git --version 2>/dev/null | sed -n 's/^git version \\([0-9][0-9]*\\)\\.\\([0-9][0-9]*\\).*/\\1 \\2/p')
[ -n "$v" ] || fail "git is not installed on the host"
set -- $v
if [ "$1" -lt ${MIN_GIT.major} ] || { [ "$1" -eq ${MIN_GIT.major} ] && [ "$2" -lt ${MIN_GIT.minor} ]; }; then fail "git $1.$2 is older than ${MIN_GIT.major}.${MIN_GIT.minor} on the host"; fi
echo "git=$1.$2"
export DOCKER_HOST="unix://${DOCKER_SOCKET}"
[ -S "${DOCKER_SOCKET}" ] || fail "no rootless Docker socket at ${DOCKER_SOCKET}"
docker info --format '{{json .SecurityOptions}}' 2>/dev/null | grep -q 'name=rootless' || fail "Docker at ${DOCKER_SOCKET} is not rootless"
echo "daemon=rootless"
docker image inspect --format '{{.Id}}' "$DEVIMG" >/dev/null 2>&1 || fail "the pinned node:24-alpine image is not on the host (it is only inspected by digest, never pulled)"
echo "dev_image=present"
command -v openssl >/dev/null 2>&1 || fail "openssl is not installed on the host"
mkdir -p "$A/data/tls"
chmod 700 "$A/data/tls"
T="$A/data/tls"
CERT="$A/${TLS_CERT_FILE}"
KEY="$A/${TLS_KEY_FILE}"
if [ ! -e "$CERT" ] && [ ! -e "$KEY" ]; then
  rm -f "$T/.new-cert" "$T/.new-key"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days ${TLS_DAYS} \\
    -subj "/CN=$HOST" -addext "subjectAltName=IP:$HOST" \\
    -keyout "$T/.new-key" -out "$T/.new-cert" >/dev/null 2>&1 || fail "openssl could not create the certificate"
  chmod 600 "$T/.new-key"
  chmod 644 "$T/.new-cert"
  mv "$T/.new-key" "$KEY"
  mv "$T/.new-cert" "$CERT"
  echo "certificate=created"
elif [ -f "$CERT" ] && [ -f "$KEY" ]; then
  echo "certificate=kept"
else
  fail "only one of ${TLS_CERT_FILE} and ${TLS_KEY_FILE} exists; remove ~/${ARENA}/data/tls and deploy again"
fi
[ -L "$KEY" ] && fail "${TLS_KEY_FILE} must be a regular file"
[ "$(stat -c %a "$KEY")" = 600 ] || fail "${TLS_KEY_FILE} must have mode 600"
openssl x509 -in "$CERT" -noout -checkend 0 >/dev/null 2>&1 || fail "the certificate has expired; remove ~/${ARENA}/data/tls and deploy again"
openssl x509 -in "$CERT" -noout -ext subjectAltName 2>/dev/null | grep -q "IP Address:$HOST\\$" || fail "the certificate does not name IP $HOST"
[ "$(openssl x509 -in "$CERT" -noout -pubkey 2>/dev/null)" = "$(openssl pkey -in "$KEY" -pubout 2>/dev/null)" ] || fail "the certificate does not match its key"
echo "certificate_expires=$(openssl x509 -in "$CERT" -noout -enddate | sed 's/^notAfter=//')"`;

/**
 * The withdrawn stand-in's files (C-07): exactly these paths under the arena, removed if present
 * and then checked gone. Prints `removed=<path>` for each; a refusal prints `error:` and exits 3.
 */
const LEFTOVERS = `
for f in ${STANDIN_LEFTOVERS.join(" ")}; do
  if [ -e "$A/$f" ] || [ -L "$A/$f" ]; then
    rm -rf "$A/$f"
    if [ -e "$A/$f" ] || [ -L "$A/$f" ]; then echo "error: could not remove $f"; exit 3; fi
    echo "removed=$f"
  fi
done`;

/**
 * The backups before a schema migration first applies (T-04, T-08), with the service stopped
 * (C-07, A-13, A-15): the schema version is read read-only; a new database (0) or one already at
 * BACKUP_BEFORE_SCHEMA needs none. Otherwise, under backups/ (refused unless a 0700 folder), a
 * tar.gz of data/ and a pg_dump of c1-pg are written as .partial files and verified (the archive
 * reads back with an entry for every file under data/ and data/db-password; the dump is complete,
 * defines every live table and holds as many rows of each as c1-pg; both 0600), then kept as a
 * pair named with the stamp. A name already taken is refused; a refusal leaves neither file.
 * Existing backups are never touched. Prints key=value facts; a refusal prints `error: <reason>`
 * and exits 3.
 */
const BACKUP = `
fail() { echo "error: $1"; exit 3; }
q() { docker exec c1-pg psql -U archon -d archon -X -q -At -c "$1"; }
has=$(q "SELECT to_regclass('public.schema_migrations') IS NOT NULL") || fail "could not read the schema version from c1-pg"
version=0
if [ "$has" = t ]; then
  version=$(q "SELECT coalesce(max(version), 0) FROM schema_migrations") || fail "could not read the schema version from c1-pg"
fi
case "$version" in ''|*[!0-9]*) fail "c1-pg reported no schema version";; esac
echo "schema=$version"
if [ "$version" -eq 0 ]; then echo "backup=not needed (new database)"; exit 0; fi
if [ "$version" -ge ${BACKUP_BEFORE_SCHEMA} ]; then echo "backup=not needed (schema ${BACKUP_BEFORE_SCHEMA} or later)"; exit 0; fi
B="$A/${BACKUPS_DIR}"
if [ -L "$B" ] || { [ -e "$B" ] && [ ! -d "$B" ]; }; then fail "~/${ARENA}/${BACKUPS_DIR} is not a folder"; fi
mkdir -p "$B" || fail "could not create ~/${ARENA}/${BACKUPS_DIR}"
[ "$(stat -c %a "$B")" = 700 ] || fail "~/${ARENA}/${BACKUPS_DIR} must have mode 700 (chmod 700 it and deploy again)"
D="$B/${BACKUP_PREFIX}-data-$STAMP.tgz"
S="$B/${BACKUP_PREFIX}-archon-$STAMP.sql"
for f in "$D" "$S"; do if [ -e "$f" ] || [ -L "$f" ]; then fail "a backup named $STAMP already exists"; fi; done
kept=no
trap 'rm -f "$D.partial" "$S.partial"; [ "$kept" = yes ] || rm -f "$D" "$S"' EXIT
trap 'exit 3' HUP INT TERM
tar -czf "$D.partial" -C "$A" data || fail "could not archive the data folder"
docker exec c1-pg pg_dump -U archon -d archon > "$S.partial" || fail "pg_dump of c1-pg failed"
chmod 600 "$D.partial" "$S.partial" || fail "the backups must have mode 600"
listing=$(tar -tzf "$D.partial") || fail "the data archive cannot be read back"
printf '%s\\n' "$listing" | grep -qx 'data/db-password' || fail "the data archive does not hold data/db-password"
entries=$(printf '%s\\n' "$listing" | wc -l)
files=$(find "$A/data" ! -type s -printf x | wc -c)
[ "$entries" = "$files" ] || fail "the data archive holds $entries entries, the data folder $files"
tail -n 8 "$S.partial" | grep -q 'PostgreSQL database dump complete' || fail "the c1-pg dump is incomplete"
grep -q '^CREATE TABLE public.schema_migrations ' "$S.partial" || fail "the c1-pg dump has no schema_migrations table"
grep -q '^CREATE TABLE public.sessions ' "$S.partial" || fail "the c1-pg dump has no sessions table"
tables=$(q "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1") || fail "could not list the tables in c1-pg"
count=0
set -f
for t in $tables; do
  case "$t" in *[!a-z0-9_]*) fail "c1-pg has a table with an unexpected name";; esac
  grep -q "^CREATE TABLE public\\.$t " "$S.partial" || fail "the c1-pg dump has no $t table"
  live=$(q "SELECT count(*) FROM public.$t") || fail "could not count the rows of $t in c1-pg"
  dumped=$(awk -v c="COPY public.$t " 'index($0, c) == 1 {f=1; next} f && $0 == "\\\\." {f=0} f {n++} END {print n+0}' "$S.partial")
  [ "$dumped" = "$live" ] || fail "the c1-pg dump holds $dumped rows of $t, c1-pg $live"
  if [ "$t" = sessions ]; then sessions=$live; fi
  count=$((count + 1))
done
set +f
[ "$(stat -c %a "$D.partial")" = 600 ] && [ "$(stat -c %a "$S.partial")" = 600 ] || fail "the backups must have mode 600"
mv "$D.partial" "$D" || fail "could not keep the backups"
mv "$S.partial" "$S" || fail "could not keep the backups"
kept=yes
echo "backup_data=${BACKUPS_DIR}/\${D##*/} entries=$entries mode=600"
echo "backup_db=${BACKUPS_DIR}/\${S##*/} tables=$count sessions=$sessions mode=600"`;

/** Containers named c1-dc-* on the service's daemon; `-a` also lists stopped ones. */
function devPsScript(all: boolean): string {
  return script(`
export DOCKER_HOST="unix://${DOCKER_SOCKET}"
docker ps ${all ? "-a " : ""}--filter 'name=^${DEV_PREFIX}' --format '{{.Names}}'`);
}

/** git on one session's git dir and worktree, without the host's own configuration, hooks or credentials. */
const SESSION_GIT = `
G="$A/${GITDIRS_DIR}/$ID.git"
W="$A/${WORKTREES_DIR}/$ID"
if [ ! -d "$G" ] || [ ! -d "$W" ]; then echo "error: session $SHORT has no workspace on the host"; exit 3; fi
g() { GIT_DIR="$G" GIT_WORK_TREE="$W" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -c core.hooksPath=/dev/null "$@"; }`;

/**
 * Flow 4's repository evidence, read-only (C-12, C-13, A-28): the branch, commits no remote ref has,
 * the author, the two files in HEAD, archon/ refs among the remote-tracking refs and on GitHub (an
 * anonymous ls-remote of the public repository, no host credential), and ownership.
 */
const REPOSITORY_EVIDENCE = `${SESSION_GIT}
echo "branch=$(g symbolic-ref --quiet --short HEAD || true)"
echo "ahead=$(g rev-list --count HEAD --not --remotes)"
echo "author=$(g log -1 --format='%an <%ae>' HEAD)"
echo "files=$(g ls-tree --name-only HEAD -- c1-multiply.js c1-multiply.test.js | tr '\\n' ' ')"
echo "remote_refs=$(g for-each-ref --format='%(refname)' refs/remotes | grep -c '/archon/' || true)"
heads=$(GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 timeout 60 git -c credential.helper= ls-remote --heads "https://github.com/$REPO.git" "refs/heads/archon/$SHORT") || { echo "error: could not list the branches of $REPO on GitHub"; exit 3; }
echo "pushed=$(printf '%s' "$heads" | grep -c . || true)"
echo "owner=$(stat -c %U "$W")"
echo "foreign=$(find "$G" "$W" ! -user "$(id -un)" | wc -l)"`;

/**
 * Token shapes (GitHub user, OAuth, server and refresh tokens, fine-grained tokens and the clone's
 * base64 Basic header) counted, never shown (A-05): in the git dir's files and decompressed
 * objects, the worktree and the unit's whole journal.
 */
const TOKEN_SCAN = `${SESSION_GIT}
P='gh[opsur]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,}|eC1hY2Nlc3MtdG9rZW46'
echo "gitdir=$(grep -rEoa -- "$P" "$G" | wc -l)"
echo "objects=$(g cat-file --batch-all-objects --batch | grep -Eoa -- "$P" | wc -l)"
echo "worktree=$(grep -rEoa --exclude=.git -- "$P" "$W" | wc -l)"
echo "journal=$(journalctl --user -u "$UNIT" --no-pager -o cat 2>/dev/null | grep -Eoa -- "$P" | wc -l)"`;

/**
 * Flow 4's verification (C-14, A-13, A-28): the worktree's \`npm test\` again in a fresh
 * \`c1-dc-<short-id>-verify\` container with the runner's fixed limits and pinned image, never
 * pulled, removed on every exit. Prints only the exit code and the pass and fail counts.
 */
const VERIFY = `
export DOCKER_HOST="unix://${DOCKER_SOCKET}"
W="$A/${WORKTREES_DIR}/$ID"
if [ ! -d "$W" ]; then echo "error: session $SHORT has no worktree on the host"; exit 3; fi
N="${DEV_PREFIX}$SHORT-verify"
trap 'docker rm -f "$N" >/dev/null 2>&1 || true' EXIT
set +e
out=$(timeout 300 docker run --rm --pull never --name "$N" ${DEV_LIMITS.join(" ")} -v "$W:/workspace" -w /workspace -e HOME=/tmp "$IMAGE" sh -c 'npm test' 2>&1)
code=$?
set -e
echo "verify_exit=$code"
echo "verify_pass=$(printf '%s\\n' "$out" | sed -n 's/^[^ ]* pass \\([0-9][0-9]*\\)$/\\1/p' | tail -n 1)"
echo "verify_fail=$(printf '%s\\n' "$out" | sed -n 's/^[^ ]* fail \\([0-9][0-9]*\\)$/\\1/p' | tail -n 1)"`;

/** Removes Flow 4's verification container of one session, if it is there. */
const REMOVE_VERIFY = `
export DOCKER_HOST="unix://${DOCKER_SOCKET}"
N="${DEV_PREFIX}$SHORT-verify"
docker rm -f "$N" >/dev/null 2>&1 || true`;

const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SAMPLE_SESSION = "0123abcd-0000-4000-8000-000000000001";

/** Flow 4's per-session evidence steps (exported for the arena checks). */
export function sessionScript(kind: "repository" | "tokens" | "verify" | "removeVerify", sessionId: string): string {
  if (!SESSION_UUID.test(sessionId)) throw new Failure("unexpected session id");
  const ids = { ID: sessionId, SHORT: sessionId.slice(0, 8) };
  if (kind === "repository") return script(REPOSITORY_EVIDENCE, { ...ids, REPO: ARENA_REPOSITORY });
  if (kind === "tokens") return script(TOKEN_SCAN, ids);
  if (kind === "verify") return script(VERIFY, { ...ids, IMAGE: DEV_IMAGE });
  return script(REMOVE_VERIFY, { SHORT: ids.SHORT });
}

/** key=value lines as numbers and strings; every expected key must be present. */
function report(lines: string[], keys: readonly string[], what: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of lines) {
    const at = line.indexOf("=");
    values.set(line.slice(0, at), line.slice(at + 1).trim());
  }
  if (keys.some((key) => !values.has(key))) throw new Failure(`unexpected output from ${what}`);
  return values;
}

function count(values: Map<string, string>, key: string, what: string): number {
  const text = values.get(key) ?? "";
  if (!/^\d{1,9}$/.test(text)) throw new Failure(`unexpected output from ${what}`);
  return Number(text);
}

/** Flow 4's repository evidence for one session (read-only, over SSH). */
export async function readRepository(sessionId: string): Promise<RepositoryEvidence> {
  const what = "the repository evidence";
  const keys = ["branch", "ahead", "author", "files", "remote_refs", "pushed", "owner", "foreign"] as const;
  const values = report(await refusable("read the session's repository", sessionScript("repository", sessionId), 2 * QUICK_TIMEOUT_MS), keys, what);
  return {
    branch: values.get("branch") ?? "",
    ahead: count(values, "ahead", what),
    author: values.get("author") ?? "",
    files: (values.get("files") ?? "").split(" ").filter((f) => f !== ""),
    remoteRefs: count(values, "remote_refs", what),
    pushed: count(values, "pushed", what),
    owner: values.get("owner") ?? "",
    foreign: count(values, "foreign", what),
  };
}

/** Token-shaped matches for one session, counts only (over SSH). */
export async function readTokenCounts(sessionId: string): Promise<TokenCounts> {
  const what = "the token scan";
  const values = report(await refusable("scan for tokens", sessionScript("tokens", sessionId), 2 * QUICK_TIMEOUT_MS), ["gitdir", "objects", "worktree", "journal"], what);
  return { gitdir: count(values, "gitdir", what), objects: count(values, "objects", what), worktree: count(values, "worktree", what), journal: count(values, "journal", what) };
}

/** Reruns the session's `npm test` in its verification container (over SSH). */
export async function runVerification(sessionId: string): Promise<Verification> {
  const what = "the verification container";
  const values = report(await refusable("verify in a dev container", sessionScript("verify", sessionId), 6 * QUICK_TIMEOUT_MS), ["verify_exit", "verify_pass", "verify_fail"], what);
  const number = (key: string) => (values.get(key) === "" ? 0 : count(values, key, what));
  return { exit: number("verify_exit"), pass: number("verify_pass"), fail: number("verify_fail") };
}

export async function removeVerifyContainer(sessionId: string): Promise<void> {
  await step("remove the verification container", sessionScript("removeVerify", sessionId));
}

/** Every c1-dc-* container, running or not (over SSH). */
export async function listDevContainers(): Promise<string[]> {
  return (await step("list dev containers", devPsScript(true))).stdout.split("\n").map((l) => l.trim()).filter((l) => l !== "");
}

const MOVE_ASIDE = `
if [ -L "$A/app" ] || [ ! -d "$A/app/.git" ]; then exit 3; fi
if [ -e "$A/$ASIDE" ]; then exit 4; fi
mv "$A/app" "$A/$ASIDE"`;

const SWITCH = `
if [ ! -d "$A/releases/$RELEASE" ]; then exit 3; fi
if [ -e "$A/app" ] && [ ! -L "$A/app" ]; then exit 4; fi
ln -sfn "releases/$RELEASE" "$A/.app.new"
mv -T "$A/.app.new" "$A/app"`;

/**
 * Archon-Lite over HTTPS on the LAN address (A-20), signing in through GitHub's device flow with
 * the public client ID (C-10, A-29): no client secret, and the GitHub URLs at their defaults.
 * run_command uses the rootless daemon (C-14, A-28); the unit's environment has no HOME, so the
 * socket is named explicitly.
 */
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
  -E ARCHON_TLS_CERT_FILE="$A/${TLS_CERT_FILE}" \\
  -E ARCHON_TLS_KEY_FILE="$A/${TLS_KEY_FILE}" \\
  -E ARCHON_OWNER_GITHUB_ID=${OWNER_GITHUB_ID} \\
  -E ARCHON_GITHUB_CLIENT_ID=${GITHUB_CLIENT_ID} \\
  -E ARCHON_DEVCONTAINER=docker \\
  -E DOCKER_HOST="unix://${DOCKER_SOCKET}" \\
  -E TMPDIR="$A/tmp" \\
  -E XDG_CACHE_HOME="$A/cache" \\
  "$NODE" src/main.ts`;

/** The deployed certificate (public), so this machine trusts only it (A-20). */
const CERTIFICATE = `cat "$A/${TLS_CERT_FILE}"`;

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

/** The host test:pg run for a Node path (exported for the arena checks). */
export function testPgScript(node: string): string {
  if (!NODE_PATH.test(node)) throw new Failure("unsafe Node path");
  return script(TEST_PG, { NODE: node });
}

function dbTestScript(node: string): string {
  if (!NODE_PATH.test(node)) throw new Failure("unsafe Node path");
  return script(DB_TEST, { NODE: node });
}

/** psql inside c1-pg as the service's role, unaligned, quiet, stopping at the first error; SQL on stdin. */
const PSQL = `docker exec -i c1-pg psql -U archon -d archon -X -q -At -v ON_ERROR_STOP=1`;

/** Flow 4's author evidence (A-19), read-only: every session's author and the owner's stored login. */
export const AUTHORS_SQL = `BEGIN READ ONLY;
SELECT 'session=' || id || ' ' || author_github_id FROM sessions ORDER BY created_at, id;
SELECT 'owner_login=' || login FROM users WHERE github_id = ${OWNER_GITHUB_ID};
COMMIT;`;

/**
 * Flow 4's pre-deploy session, read-only: the newest session this check started before migration
 * 002 was applied (so reruns pick the same one), its code word and its saved message count.
 */
export const PREDEPLOY_SQL = `BEGIN READ ONLY;
SELECT 'predeploy=' || s.id || ' ' || substring(m.text from '${CODE_WORD_PROMPT.source}') || ' ' || (SELECT count(*) FROM messages c WHERE c.session_id = s.id)
FROM sessions s JOIN messages m ON m.session_id = s.id AND m.seq = 0 AND m.role = 'user'
WHERE m.text ~ '${CODE_WORD_PROMPT.source}' AND s.sdk_session_id IS NOT NULL
  AND s.created_at < coalesce((SELECT applied_at FROM schema_migrations WHERE version = 2), 'infinity')
ORDER BY s.created_at DESC, s.id LIMIT 1;
COMMIT;`;

/** Runs read-only SQL in c1-pg; the text is a quoted here-document, so the shell expands nothing. */
function sqlScript(sql: string): string {
  if (sql.includes("\nSQL\n") || !sql.startsWith("BEGIN READ ONLY;")) throw new Failure("refusing SQL that is not a read-only transaction");
  return script(`${PSQL} <<'SQL'\n${sql}\nSQL`);
}

async function readSql(name: string, sql: string): Promise<string[]> {
  const result = await step(name, sqlScript(sql));
  return result.stdout.split("\n").map((l) => l.trim()).filter((l) => l !== "");
}

const UUID_TEXT = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const AUTHOR_LINE = new RegExp(`^session=(${UUID_TEXT}) (\\d{1,20})$`);
const PREDEPLOY_LINE = new RegExp(`^predeploy=(${UUID_TEXT}) ([a-z]+-[0-9]{4}) (\\d{1,6})$`);
const LOGIN_LINE = /^owner_login=([A-Za-z0-9-]{1,39})$/;

/** Every session's author and the owner's login (Flow 4, A-19); throws on anything unexpected. */
export async function readAuthors(): Promise<Authors> {
  const lines = await readSql("read the session authors", AUTHORS_SQL);
  const sessions: Authors["sessions"] = [];
  let ownerLogin = "";
  for (const line of lines) {
    const author = AUTHOR_LINE.exec(line);
    const login = LOGIN_LINE.exec(line);
    if (author) sessions.push({ id: author[1] ?? "", author: author[2] ?? "" });
    else if (login) ownerLogin = login[1] ?? "";
    else throw new Failure("unexpected output from the session authors query");
  }
  return { sessions, ownerLogin };
}

/** The newest pre-v0.4 code-word session (Flow 4); throws when there is none. */
export async function readPreDeploySession(): Promise<PreDeploySession> {
  const lines = await readSql("read the pre-deploy session", PREDEPLOY_SQL);
  const match = lines.length === 1 ? PREDEPLOY_LINE.exec(lines[0] ?? "") : null;
  if (!match) throw new Failure("no code-word session from before v0.4 in the database");
  return { id: match[1] ?? "", word: match[2] ?? "", messages: Number(match[3]) };
}

/** The c1-archon unit creation step for a Node path (exported for the arena checks). */
export function startScript(node: string): string {
  if (!NODE_PATH.test(node)) throw new Failure("unsafe Node path");
  return script(START, { NODE: node });
}

/** Flow 3's host preparation (exported for the arena checks). */
export function prepareScript(): string {
  return script(PREPARE, { HOST: SERVICE_HOST, DEVIMG: DEV_IMAGE });
}

/** The pre-schema-change backup step (pre-004) for one UTC stamp (exported for the arena checks). */
export function backupScript(stamp: string): string {
  if (!/^\d{8}T\d{6}Z$/.test(stamp)) throw new Failure("unsafe backup name");
  return script(BACKUP, { STAMP: stamp });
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
    stopStandin: script(STOP, { UNIT: STANDIN_UNIT }),
    prepare: prepareScript(),
    backup: backupScript("20261220T000000Z"),
    leftovers: script(LEFTOVERS),
    devPs: devPsScript(false),
    devPsAll: devPsScript(true),
    repository: sessionScript("repository", SAMPLE_SESSION),
    tokens: sessionScript("tokens", SAMPLE_SESSION),
    verify: sessionScript("verify", SAMPLE_SESSION),
    removeVerify: sessionScript("removeVerify", SAMPLE_SESSION),
    moveAside: script(MOVE_ASIDE, { ASIDE: "legacy-v0.1-20261220T000000Z" }),
    switch: script(SWITCH, release),
    start: startScript("/usr/local/bin/node"),
    certificate: script(CERTIFICATE),
    journal: script(JOURNAL, { LINES: "20" }),
    prune: script(PRUNE, { NAMES: "a b" }),
    status: script(STATUS),
    statusStandin: script(STATUS, { UNIT: STANDIN_UNIT }),
    dbUp: script(DB_UP, { IMAGE: DB_IMAGE }),
    dbStatus: script(DB_STATUS),
    dbStop: script(DB_STOP),
    testPg: testPgScript("/usr/local/bin/node"),
    dbTest: dbTestScript("/usr/local/bin/node"),
    authors: sqlScript(AUTHORS_SQL),
    preDeploy: sqlScript(PREDEPLOY_SQL),
  };
}

/** The deployed certificate, read over SSH; it is public, and checked to be one PEM certificate. */
export async function readCertificate(): Promise<string> {
  const pem = (await step("read the certificate", script(CERTIFICATE))).stdout;
  if (!PEM_CERTIFICATE.test(pem)) throw new Failure(`~/${ARENA}/${TLS_CERT_FILE} on ${SSH_HOST} is not one PEM certificate; run npm run deploy`);
  return pem;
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

/**
 * A step whose script refuses with `error: <reason>` and exit 3: that reason as one sanitized
 * line, or its key=value report lines.
 */
async function refusable(name: string, text: string, timeoutMs = QUICK_TIMEOUT_MS): Promise<string[]> {
  const result = await step(name, text, { allow: [3], timeoutMs });
  const lines = result.stdout.split("\n").map((l) => l.trim());
  if (result.code === 3) {
    const reason = lines.find((l) => l.startsWith("error: "))?.slice("error: ".length) ?? "refused";
    throw new Failure(sanitizeLines(reason, 1)[0] ?? `the ${name} step was refused`);
  }
  return lines.filter((l) => /^[a-z_]+=/.test(l));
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
    async stop(unit) {
      const state = (await step(`stop ${unit}`, script(STOP, { UNIT: unit }))).stdout.trim();
      if (/^state=(active|activating|deactivating|reloading)/.test(state)) throw new Failure(`${unit} did not stop (${state})`);
    },
    async prepare() {
      return refusable("prepare the host", prepareScript());
    },
    backup: (stamp) => refusable(`make the ${BACKUP_PREFIX} backups`, backupScript(stamp), BACKUP_TIMEOUT_MS),
    async removeLeftovers() {
      return (await refusable("remove the stand-in leftovers", script(LEFTOVERS))).filter((l) => l.startsWith("removed=")).map((l) => l.slice("removed=".length));
    },
    async devContainers() {
      return (await step("list dev containers", devPsScript(false))).stdout.split("\n").map((l) => l.trim()).filter((l) => l !== "");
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
    async healthy(timeoutMs) {
      return serviceHealthy(await readCertificate(), timeoutMs);
    },
    portClosed: (port, timeoutMs) => portClosed(port, timeoutMs),
    async journal(lines, unit) {
      return (await step("journal", script(JOURNAL, { LINES: String(lines), UNIT: unit }))).stdout;
    },
    async prune(names) {
      if (!names.every((n) => RELEASE_NAME.test(n))) throw new Failure("refusing to prune an unexpected name");
      await step("prune", script(PRUNE, { NAMES: names.join(" ") }));
    },
    async unitState(unit): Promise<UnitState> {
      const values = new Map<string, string>();
      for (const line of (await step("status", script(STATUS, { UNIT: unit }))).stdout.split("\n")) {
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
      return refusable("db up", script(DB_UP, { IMAGE: DB_IMAGE }), DB_UP_TIMEOUT_MS);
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
