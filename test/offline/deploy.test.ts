// C-07 Deploy (Flows 2–3, A-13): release ordering, migration, retention, failure handling and
// locks over a stand-in host, plus the arena constants of the real remote steps. Offline: no
// SSH, Git, systemd or network.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { resolve } from "node:path";
import { test } from "node:test";
import { dbProblems, deploy, releaseName, releasesToPrune, remote, sanitizeLines } from "../../scripts/release.ts";
import type { AppTarget, Commit, DbState, ReleaseOps, UnitState } from "../../scripts/release.ts";
import { AUTHORS_SQL, backupScript, PREDEPLOY_SQL, prepareScript, remoteScripts, sessionScript, startScript, testPgScript } from "../../scripts/release-ops.ts";
import { CODE_WORD_PROMPT } from "../../scripts/remote-check.ts";
import { CONTAINER_PREFIX, DEV_IMAGE as SRC_DEV_IMAGE, LIMITS } from "../../src/devcontainer/devcontainer.ts";
import {
  ARENA,
  ARENA_REPOSITORY,
  BACKUP_BEFORE_SCHEMA,
  DB_IMAGE,
  DB_SERVICE_URL,
  DB_TEST_URL,
  DEV_CONTAINER_NAME,
  DEV_IMAGE,
  DEV_LIMITS,
  DEV_PREFIX,
  Failure,
  httpsHealthy,
  LEGACY_PORT,
  OWNER_GITHUB_ID,
  SERVICE_HOST,
  SERVICE_PORT,
  SERVICE_URL,
  SSH_OPTIONS,
  STANDIN_LEFTOVERS,
  STANDIN_PORT,
  STANDIN_UNIT,
  UNIT,
} from "../../scripts/ubuntu.ts";
import type { UnitName } from "../../scripts/ubuntu.ts";
import { createTestCertificate } from "../support/tls.ts";

const root = resolve(import.meta.dirname, "../..");

const r = (n: number) => `2026122${n}T000000Z-aaaaaa${n}`;

/** An in-memory host: the arena's app link, releases, scratch, lock, the unit, a leftover stand-in and the retired ports. */
class FakeHost implements ReleaseOps {
  calls: string[] = [];
  printed: string[] = [];
  app: AppTarget = { kind: "missing" };
  releases: string[] = [];
  partials = new Set<string>();
  lockOwner: string | null = null;
  /** c1-archon. */
  unit: "active" | "inactive" = "inactive";
  /** A c1-oauth-standin left running by a pre-M-16 deploy. */
  standin: "active" | "inactive" = "inactive";
  /** Something still listens on v0.3's plain-HTTP port. */
  legacyOpen = false;
  /** Something other than the stand-in unit still listens on 4144. */
  standinPortOpen = false;
  dirtyTree = false;
  installResult = { ok: true, output: "added 3 packages" };
  failUpload = false;
  startOk = true;
  healthyAfterStart = true;
  prepareRefusal: string | null = null;
  journalText = "Dec 20 c1-archon: https://192.168.1.55:4143";
  clock = new Date("2026-12-20T12:34:56Z");
  private runs = 0;
  movedAside: string[] = [];

  private async tick(call: string): Promise<void> {
    this.calls.push(call);
    await new Promise((done) => setImmediate(done));
  }
  async head(): Promise<Commit> {
    await this.tick("head");
    return { full: "0123456789abcdef0123456789abcdef01234567", short: "0123456", subject: "feat: things" };
  }
  async dirty(): Promise<boolean> {
    await this.tick("dirty");
    return this.dirtyTree;
  }
  async remoteNode(): Promise<string> {
    await this.tick("remoteNode");
    return "/usr/local/bin/node";
  }
  runId(): string {
    return `run-${++this.runs}`;
  }
  now(): Date {
    return this.clock;
  }
  async lock(runId: string) {
    await this.tick("lock");
    if (this.lockOwner !== null) return { acquired: false as const, owner: this.lockOwner };
    this.lockOwner = runId;
    return { acquired: true as const };
  }
  async unlock(runId: string): Promise<void> {
    await this.tick("unlock");
    if (this.lockOwner === runId) this.lockOwner = null;
  }
  async inspect() {
    await this.tick("inspect");
    return { app: this.app, releases: [...this.releases] };
  }
  async upload(release: string): Promise<void> {
    await this.tick("upload");
    this.partials.add(release);
    if (this.failUpload) throw new Failure("upload failed");
  }
  async install(release: string) {
    await this.tick("install");
    if (this.installResult.ok) {
      this.partials.delete(release);
      this.releases.push(release);
    }
    return this.installResult;
  }
  async discard(release: string): Promise<void> {
    await this.tick("discard");
    this.partials.delete(release);
  }
  async stop(unit: UnitName): Promise<void> {
    await this.tick(`stop ${unit}`);
    if (unit === UNIT) this.unit = "inactive";
    else this.standin = "inactive";
  }
  async prepare(): Promise<string[]> {
    await this.tick("prepare");
    if (this.prepareRefusal !== null) throw new Failure(this.prepareRefusal);
    return ["git=2.53", "daemon=rootless", "dev_image=present", "certificate=kept", "certificate_expires=Mar 24 00:00:00 2029 GMT"];
  }
  /** The service's schema version (0: a new database); a started v0.6 release applies migration 004. */
  schema = 3;
  /** The verified pre-004 pairs kept under backups/, by stamp. */
  backups: string[] = [];
  backupRefusal: string | null = null;
  /** The withdrawn stand-in's files still on the host. */
  leftovers = new Set<string>();
  cleanupRefusal: string | null = null;
  /** `docker ps --filter name=^c1-dc-` as the host answers it. */
  runningDev: string[] = [];
  async backup(stamp: string): Promise<string[]> {
    await this.tick(`backup ${stamp}`);
    assert.equal(this.unit, "inactive", "backups are made only with the service stopped");
    if (this.schema === 0) return ["schema=0", "backup=not needed (new database)"];
    if (this.schema >= BACKUP_BEFORE_SCHEMA) return [`schema=${this.schema}`, "backup=not needed (schema 4 or later)"];
    // A refusal keeps no file of the pair (the script removes its partial and unkept files).
    if (this.backupRefusal !== null) throw new Failure(this.backupRefusal);
    this.backups.push(stamp);
    return [`schema=${this.schema}`, `backup_data=backups/pre-004-data-${stamp}.tgz entries=42 mode=600`, `backup_db=backups/pre-004-archon-${stamp}.sql tables=5 sessions=7 mode=600`];
  }
  async removeLeftovers(): Promise<string[]> {
    await this.tick("removeLeftovers");
    if (this.cleanupRefusal !== null) throw new Failure(this.cleanupRefusal);
    const removed = [...this.leftovers].sort();
    this.leftovers.clear();
    return removed;
  }
  async devContainers(): Promise<string[]> {
    await this.tick("devContainers");
    return [...this.runningDev];
  }
  async moveLegacyAside(name: string): Promise<void> {
    await this.tick("moveLegacyAside");
    assert.equal(this.app.kind, "legacy");
    assert.equal(this.unit, "inactive", "the legacy checkout moves only after the unit stopped");
    this.movedAside.push(name);
    this.app = { kind: "missing" };
  }
  async switchTo(release: string): Promise<void> {
    await this.tick("switchTo");
    assert.ok(this.releases.includes(release));
    this.app = { kind: "release", release };
  }
  async start(node: string): Promise<boolean> {
    await this.tick(`start ${UNIT}`);
    assert.equal(node, "/usr/local/bin/node");
    if (this.startOk) {
      this.unit = "active";
      this.schema = Math.max(this.schema, 4);
    }
    return this.startOk;
  }
  async healthy(): Promise<boolean> {
    await this.tick("healthy");
    return this.unit === "active" && this.healthyAfterStart;
  }
  async portClosed(port: number): Promise<boolean> {
    await this.tick(`portClosed ${port}`);
    if (port === LEGACY_PORT) return !this.legacyOpen;
    return port === STANDIN_PORT ? this.standin === "inactive" && !this.standinPortOpen : this.unit === "inactive";
  }
  async journal(lines: number, unit: UnitName): Promise<string> {
    await this.tick(`journal ${lines} ${unit}`);
    return this.journalText;
  }
  async prune(names: string[]): Promise<void> {
    await this.tick(`prune ${names.join(",")}`);
    this.releases = this.releases.filter((n) => !names.includes(n));
  }
  async unitState(unit: UnitName): Promise<UnitState> {
    await this.tick(`unitState ${unit}`);
    const state = unit === UNIT ? this.unit : this.standin;
    return { load: "loaded", active: state, sub: state === "active" ? "running" : "dead", pid: "4242", invocation: "abc", since: "now", restarts: "0" };
  }
  db: "missing" | "running" | "exited" = "missing";
  dbVolume = false;
  dbOverrides: DbState = {};
  dbUpRefusal: string | null = null;
  dbTestResult = { code: 0 as number | null, output: "# tests 23\n# pass 23\n# fail 0" };
  async dbUp(): Promise<string[]> {
    await this.tick("dbUp");
    if (this.dbUpRefusal !== null) throw new Failure(this.dbUpRefusal);
    const volume = this.dbVolume ? "kept" : "created";
    const container = this.db === "missing" ? "created" : this.db === "running" ? "reused" : "started";
    this.dbVolume = true;
    this.db = "running";
    return [`volume=${volume}`, `container=${container}`];
  }
  async dbStatus(): Promise<DbState> {
    await this.tick("dbStatus");
    const common = { volume: this.dbVolume ? "2026-12-20T13:00:00Z" : "missing", password_file: "600" };
    if (this.db === "missing") return { state: "missing", ...common };
    const running = this.db === "running";
    return {
      state: this.db,
      id: "f".repeat(64),
      created: "2026-12-20T13:00:00Z",
      started: "2026-12-20T13:00:01Z",
      image: DB_IMAGE,
      bindings: '{"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"4132"}]}',
      published: running ? "127.0.0.1:4132" : "",
      memory: "1073741824",
      memory_max: running ? "1073741824" : "-",
      restart: "unless-stopped",
      ready: running ? "yes" : "no",
      test_db: running ? "1" : "-",
      password_env: "no",
      ...common,
      ...this.dbOverrides,
    };
  }
  async dbStop(): Promise<string> {
    await this.tick("dbStop");
    if (this.db === "running") this.db = "exited";
    return this.db;
  }
  async dbTest(node: string) {
    await this.tick(`dbTest ${node}`);
    return this.dbTestResult;
  }
  print(line: string): void {
    this.printed.push(line);
  }
}

async function failure(run: Promise<unknown>): Promise<Failure> {
  try {
    await run;
  } catch (error) {
    assert.ok(error instanceof Failure, `expected a Failure, got ${String(error)}`);
    return error;
  }
  assert.fail("expected the command to fail");
}

test("arena constants: c1- units, HTTPS 4143 on the LAN address, the withdrawn stand-in's 4144, BatchMode SSH without forwarding (A-01, A-13, A-20)", () => {
  assert.equal(ARENA, "arena/c1");
  assert.match(UNIT, /^c1-/);
  assert.equal(STANDIN_UNIT, "c1-oauth-standin");
  for (const port of [SERVICE_PORT, STANDIN_PORT, LEGACY_PORT]) {
    assert.ok(port >= 4100 && port <= 4199 && port !== 4190, String(port));
  }
  assert.equal(SERVICE_PORT, 4143);
  assert.equal(STANDIN_PORT, 4144);
  assert.equal(LEGACY_PORT, 4110);
  assert.equal(SERVICE_HOST, "192.168.1.55");
  assert.equal(SERVICE_URL, "https://192.168.1.55:4143");
  assert.match(OWNER_GITHUB_ID, /^[1-9]\d*$/);
  assert.ok(SSH_OPTIONS.includes("BatchMode=yes"));
  assert.ok(SSH_OPTIONS.includes("ClearAllForwardings=yes"), "no tunnels");
  assert.ok(!SSH_OPTIONS.some((o) => /^-[LRDW]$/.test(o)));
});

test("every remote step writes only under ~/arena/c1 and never installs units or uses sudo (A-13)", () => {
  const scripts = remoteScripts();
  assert.ok(Object.keys(scripts).length >= 10);
  for (const [name, text] of Object.entries(scripts)) {
    for (const home of text.matchAll(/\$HOME[^\s"']*/g)) {
      assert.equal(home[0], "$HOME/arena/c1", `${name}: $HOME is used only as the arena root (${home[0]})`);
    }
    assert.ok(!/~\//.test(text.replace(/fail "[^"]*"/g, "")), `${name}: no ~ paths outside messages`);
    assert.doesNotMatch(text, /\bsudo\b|\.config\/systemd|systemctl --user (enable|link|daemon-reload)|0\.0\.0\.0|\b4190\b/, name);
    // HOME=/tmp is the dev container's own folder (as C-14's runner sets it), not the host's.
    assert.doesNotMatch(text.replaceAll(" -e HOME=/tmp ", " "), /(^|[\s"'=:])\/tmp\b/m, `${name}: no system temp folder`);
    assert.doesNotMatch(text, /\r/, `${name}: no carriage returns`);
  }
});

test("the unit runs the SSH-found Node with the design settings, Restart=on-failure and arena temp/cache (C-07, A-13)", () => {
  const text = startScript("/usr/local/bin/node");
  assert.match(text, /systemd-run --user --unit=c1-archon /);
  assert.match(text, /-p Restart=on-failure/);
  assert.match(text, /-p WorkingDirectory="\$A\/app"/);
  assert.match(text, /-E ARCHON_HOST=192\.168\.1\.55 /);
  assert.match(text, /-E ARCHON_PORT=4143 /);
  assert.match(text, /-E ARCHON_DATA_DIR="\$A\/data"/);
  assert.match(text, /-E TMPDIR="\$A\/tmp"/);
  assert.match(text, /-E XDG_CACHE_HOME="\$A\/cache"/);
  assert.match(text, /"\$NODE" src\/main\.ts/);
  assert.match(text, /^NODE='\/usr\/local\/bin\/node'$/m);
  assert.throws(() => startScript("node; rm -rf ~"), /unsafe/);
});

test("c1-archon serves HTTPS with the deployed pair, the owner and the device-flow client ID; no secret, no stand-in (C-07, C-10, A-20, A-29)", () => {
  const text = startScript("/usr/local/bin/node").replace(/\\\n/g, " ");
  assert.match(text, /-E ARCHON_TLS_CERT_FILE="\$A\/data\/tls\/cert\.pem" /);
  assert.match(text, /-E ARCHON_TLS_KEY_FILE="\$A\/data\/tls\/key\.pem" /);
  assert.match(text, new RegExp(`-E ARCHON_OWNER_GITHUB_ID=${OWNER_GITHUB_ID} `));
  assert.match(text, /-E ARCHON_GITHUB_CLIENT_ID=Ov23lir7EqEd0valI9UY /);
  assert.doesNotMatch(text, /CLIENT_SECRET|github-client-secret|ARCHON_GITHUB_OAUTH_URL|ARCHON_GITHUB_API_URL|4144|standin/, "no secret, default GitHub URLs, no stand-in");
  assert.doesNotMatch(text, /ARCHON_ACCESS|ARCHON_GIT_OWNER_URLS|-E [A-Z_]*(SECRET|TOKEN)=/, "no secret value or test-only seam reaches the unit");
  assert.match(text, /-E ARCHON_DEVCONTAINER=docker /, "run_command runs in the pinned dev container (C-14)");
  assert.match(text, /-E DOCKER_HOST="unix:\/\/\/run\/user\/\$UID\/docker\.sock" /, "on the rootless daemon (A-28)");
});

test("only c1-archon is ever started; every remote step leaves the deleted stand-in and host credentials alone (C-07, A-29)", () => {
  const scripts = remoteScripts();
  for (const [name, text] of Object.entries(scripts)) {
    // The cleanup names the stand-in's files only to remove them (checked below).
    if (name !== "leftovers") assert.doesNotMatch(text, /oauth-standin\.ts|test\/standin|standin-token|\bgh (auth|api)\b|GH_TOKEN|COPILOT_GH_ACCOUNT/, name);
    if (name !== "start") assert.doesNotMatch(text, /systemd-run/, `${name}: no other unit is created`);
  }
  assert.equal(scripts.stopStandin?.includes("UNIT='c1-oauth-standin'"), true, "a leftover stand-in is still stopped");
  assert.equal((scripts.start ?? "").match(/systemd-run --user --unit=c1-archon /g)?.length, 1);
});

test("the stand-in cleanup removes exactly its three paths under the arena, if present, and checks them gone (C-07)", () => {
  assert.deepEqual([...STANDIN_LEFTOVERS], ["data/standin-token", "data/github-client-secret", "data/git-standin"]);
  const text = remoteScripts().leftovers ?? "";
  assert.match(text, /^for f in data\/standin-token data\/github-client-secret data\/git-standin; do$/m);
  assert.deepEqual(text.match(/\brm\b[^\n]*/g), ['rm -rf "$A/$f"'], "the only removal is of those paths");
  assert.match(text, /echo "error: could not remove \$f"; exit 3/);
  assert.match(text, /echo "removed=\$f"/);
  assert.doesNotMatch(text, /\bgh\b|GH_|secret-key|db-password|tls|\*/, "nothing else under data/");
});

test("the preflight checks git 2.31, the rootless daemon and the pinned image read-only before the certificate (C-07, A-13, A-28)", () => {
  const text = prepareScript();
  assert.ok(text.includes(`DEVIMG='${DEV_IMAGE}'`));
  assert.match(text, /if \[ "\$1" -lt 2 \] \|\| \{ \[ "\$1" -eq 2 \] && \[ "\$2" -lt 31 \]; \}; then fail "git \$1\.\$2 is older than 2\.31 on the host"; fi/);
  assert.match(text, /^export DOCKER_HOST="unix:\/\/\/run\/user\/\$UID\/docker\.sock"$/m);
  assert.match(text, /\[ -S "\/run\/user\/\$UID\/docker\.sock" \] \|\| fail/);
  assert.match(text, /docker info --format '\{\{json \.SecurityOptions\}\}' 2>\/dev\/null \| grep -q 'name=rootless' \|\| fail "Docker at [^"]+ is not rootless"/);
  assert.match(text, /docker image inspect --format '\{\{\.Id\}\}' "\$DEVIMG" >\/dev\/null 2>&1 \|\| fail "the pinned node:24-alpine image is not on the host/);
  assert.doesNotMatch(text, /docker (pull|tag|rmi|run|image (rm|pull|tag|prune))\b/, "the shared image is only inspected");
  const order = ["git --version", "docker info", "docker image inspect", "openssl req"].map((s) => text.indexOf(s));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > (order[i - 1] ?? 0))), `preflight order ${order.join(",")}`);
});

test("the pre-004 backups: read-only version check, 0600 archive and dump under a 0700 backups/, verified before they are kept (C-07, A-13, A-15)", () => {
  const text = remoteScripts().backup ?? "";
  assert.match(text, /^STAMP='20261220T000000Z'$/m);
  assert.match(text, /SELECT coalesce\(max\(version\), 0\) FROM schema_migrations/);
  assert.match(text, /^if \[ "\$version" -eq 0 \]; then echo "backup=not needed \(new database\)"; exit 0; fi$/m, "an empty or new store needs none");
  assert.match(text, /^if \[ "\$version" -ge 4 \]; then echo "backup=not needed \(schema 4 or later\)"; exit 0; fi$/m, "an already migrated store needs none");
  assert.match(text, /^B="\$A\/backups"$/m);
  assert.match(text, /^D="\$B\/pre-004-data-\$STAMP\.tgz"$/m);
  assert.match(text, /^S="\$B\/pre-004-archon-\$STAMP\.sql"$/m);
  assert.doesNotMatch(text, /pre-003/, "older backups are neither named nor touched");
  assert.doesNotMatch(text, /\bchmod\b[^\n]*"\$B"/, "a backups folder with the wrong mode is refused, not changed");
  assert.match(text, /if \[ -L "\$B" \] \|\| \{ \[ -e "\$B" \] && \[ ! -d "\$B" \]; \}; then fail "[^"]*is not a folder"; fi/);
  assert.match(text, /\[ "\$\(stat -c %a "\$B"\)" = 700 \] \|\| fail "~\/arena\/c1\/backups must have mode 700[^"]*"/);
  assert.match(text, /for f in "\$D" "\$S"; do if \[ -e "\$f" \] \|\| \[ -L "\$f" \]; then fail "a backup named \$STAMP already exists"; fi; done/, "never overwrites a backup");
  assert.match(text, /trap 'rm -f "\$D\.partial" "\$S\.partial"; \[ "\$kept" = yes \] \|\| rm -f "\$D" "\$S"' EXIT/, "no partial pair is ever left");
  assert.ok(text.indexOf("trap '") > text.indexOf("a backup named $STAMP already exists"), "the cleanup is armed only after the collision check");
  assert.match(text, /^rm -f "\$D\.partial" "\$S\.partial"\nset -C\ntar -czf - -C "\$A" data > "\$D\.partial" \|\| fail[^\n]*\ndocker exec c1-pg pg_dump -U archon -d archon > "\$S\.partial" \|\| fail[^\n]*\nset \+C$/m, "stale or planted partial names are removed, never followed, and written only as new files");
  assert.ok(text.indexOf("set -C") > text.indexOf("trap '"), "written only once the cleanup is armed");
  assert.match(text, /chmod 600 "\$D\.partial" "\$S\.partial" \|\| fail/);
  const kept = text.indexOf('mv "$D.partial" "$D"');
  for (const check of [
    "tar -tzf",
    "grep -qx 'data/db-password'",
    "find \"$A/data\" ! -type s -printf x | wc -c",
    "dump complete",
    "CREATE TABLE public.sessions",
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
    'SELECT count(*) FROM public.$t',
    "the c1-pg dump holds $dumped rows of $t, c1-pg $live",
    "stat -c %a \"$D.partial\"",
  ]) {
    assert.ok(text.indexOf(check) > 0 && text.indexOf(check) < kept, `${check} is verified before the backup is kept`);
  }
  assert.match(text, /mv "\$D\.partial" "\$D" \|\| fail[^\n]*\nmv "\$S\.partial" "\$S" \|\| fail[^\n]*\nkept=yes\n/, "the pair is kept together");
  assert.deepEqual(text.match(/\brm\b[^\n';|]*/g), ['rm -f "$D.partial" "$S.partial"', 'rm -f "$D" "$S"', 'rm -f "$D.partial" "$S.partial"'], "removes only its own files");
  assert.doesNotMatch(text, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|GRANT)\b/, "reads the database only");
  // Every command that can fail reports one line (exit 3), never a raw failure.
  for (const line of text.split("\n").filter((l) => /^(mkdir|tar|docker|chmod|mv) /.test(l))) assert.match(line, /\|\| fail "/, line);
  assert.throws(() => backupScript("2026; rm -rf ~"), /unsafe/);
});

test("the backup threshold is the newest migration, so its first activation is protected (C-07, C-08, A-15)", () => {
  const migrations = readdirSync(resolve(root, "src/store/migrations")).filter((f) => /^\d{3}-.+\.sql$/.test(f)).sort();
  assert.equal(BACKUP_BEFORE_SCHEMA, Number(migrations.at(-1)?.slice(0, 3)), migrations.join(","));
});

test("the dev-container checks use the pinned digest, exact c1-dc- names and fixed limits, the same as C-14's runner (A-13, A-28)", () => {
  assert.equal(DEV_IMAGE, SRC_DEV_IMAGE);
  assert.equal(DEV_PREFIX, CONTAINER_PREFIX);
  assert.deepEqual([...DEV_LIMITS], [...LIMITS]);
  for (const name of ["c1-dc-abcdef01-1734567890123", "c1-dc-abcdef01-verify"]) assert.match(name, DEV_CONTAINER_NAME);
  for (const name of ["c1-dc-", "c1-dc-ABCDEF01-1", "c1-dcx-abcdef01-1", "c1-dc-abcdef01-1 x", "c1-pg", "c1-dc-abcdef01-other"]) assert.doesNotMatch(name, DEV_CONTAINER_NAME);
  const scripts = remoteScripts();
  assert.match(scripts.devPs ?? "", /^docker ps --filter 'name=\^c1-dc-' --format '\{\{\.Names\}\}'$/m);
  assert.match(scripts.devPsAll ?? "", /^docker ps -a --filter 'name=\^c1-dc-' --format '\{\{\.Names\}\}'$/m);
});

test("Flow 4's session evidence: one checked session id, the session's own git dir and worktree, no host git config, hooks or credential (C-12, A-05, A-28)", () => {
  const id = "abcdef01-2345-4678-9abc-def012345678";
  for (const bad of ["", "abcdef01", "ABCDEF01-2345-4678-9ABC-DEF012345678", `${id}; rm -rf ~`, `../${id}`]) {
    assert.throws(() => sessionScript("repository", bad), /unexpected session id/, bad);
  }
  const repository = sessionScript("repository", id);
  assert.match(repository, /^ID='abcdef01-2345-4678-9abc-def012345678'$/m);
  assert.match(repository, /^SHORT='abcdef01'$/m);
  assert.ok(repository.includes(`REPO='${ARENA_REPOSITORY}'`));
  assert.match(repository, /^G="\$A\/data\/gitdirs\/\$ID\.git"$/m);
  assert.match(repository, /^W="\$A\/data\/worktrees\/\$ID"$/m);
  assert.match(repository, /g\(\) \{ GIT_DIR="\$G" GIT_WORK_TREE="\$W" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=\/dev\/null git -c core\.hooksPath=\/dev\/null "\$@"; \}/);
  assert.match(repository, /rev-list --count HEAD --not --remotes/, "commits no remote ref has");
  assert.match(repository, /ls-tree --name-only HEAD -- c1-multiply\.js c1-multiply\.test\.js/);
  // GitHub is asked anonymously: no credential helper, no prompt, no token in the URL.
  assert.match(repository, /GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=\/dev\/null GIT_TERMINAL_PROMPT=0 timeout 60 git -c credential\.helper= ls-remote --heads "https:\/\/github\.com\/\$REPO\.git" "refs\/heads\/archon\/\$SHORT"/);
  assert.match(repository, /find "\$G" "\$W" ! -user "\$\(id -un\)" \| wc -l/);
  for (const kind of ["repository", "tokens", "verify", "removeVerify"] as const) {
    const text = sessionScript(kind, id);
    // The token scan's pattern names token prefixes (gh[opsur]_) only to count them.
    assert.doesNotMatch(text.replace(/^P='[^\n]*$/m, ""), /\b(push|commit|reset|checkout|clean|gc|prune|fetch)\b|git config|\.git-credentials|\bgh\b|GH_|TOKEN=/, `${kind}: reads only, no host credential`);
    assert.doesNotMatch(text, /(?<!--)\brm\b(?! -f "\$N")/, `${kind}: removes nothing but its own verification container`);
  }
});

test("the token scan prints only counts: git dir, decompressed objects, worktree and the unit's journal (A-05)", () => {
  const text = sessionScript("tokens", "abcdef01-2345-4678-9abc-def012345678");
  assert.match(text, /^P='gh\[opsur\]_\[A-Za-z0-9\]\{36\}\|github_pat_\[A-Za-z0-9_\]\{22,\}\|eC1hY2Nlc3MtdG9rZW46'$/m);
  assert.equal(Buffer.from("eC1hY2Nlc3MtdG9rZW46", "base64").toString(), "x-access-token:", "the clone's Basic header prefix");
  for (const where of ["gitdir", "objects", "worktree", "journal"]) assert.match(text, new RegExp(`^echo "${where}=\\$\\(.*\\| wc -l\\)"$`, "m"), where);
  assert.match(text, /cat-file --batch-all-objects --batch/);
  assert.match(text, /journalctl --user -u "\$UNIT" --no-pager -o cat/);
  const echoes = text.split("\n").filter((line) => /\becho\b/.test(line));
  for (const line of echoes) assert.ok(/wc -l\)"$/.test(line) || /^if .*echo "error: /.test(line), `prints a count or a fixed error only: ${line}`);
});

test("Flow 4's verification container: c1-dc-<short-id>-verify, pinned image never pulled, C-14's limits, removed on every exit (C-14, A-13, A-28)", () => {
  const id = "abcdef01-2345-4678-9abc-def012345678";
  const verify = sessionScript("verify", id);
  assert.match(verify, /^N="c1-dc-\$SHORT-verify"$/m);
  assert.match("c1-dc-abcdef01-verify", DEV_CONTAINER_NAME);
  assert.ok(verify.includes(`IMAGE='${DEV_IMAGE}'`));
  assert.match(verify, /^trap 'docker rm -f "\$N" >\/dev\/null 2>&1 \|\| true' EXIT$/m);
  assert.ok(verify.includes(`timeout 300 docker run --rm --pull never --name "$N" ${DEV_LIMITS.join(" ")} -v "$W:/workspace" -w /workspace -e HOME=/tmp "$IMAGE" sh -c 'npm test' 2>&1`));
  assert.match(verify, /^echo "verify_exit=\$code"$/m);
  assert.doesNotMatch(verify, /echo "\$out"|printf '%s\\n' "\$out"$/m, "the test output itself is never printed");
  assert.doesNotMatch(verify, /docker (pull|tag|rmi|image)\b/);
  const remove = sessionScript("removeVerify", id);
  assert.deepEqual(remove.match(/^docker\b[^\n]*/gm), ['docker rm -f "$N" >/dev/null 2>&1 || true']);
  assert.match(remove, /^N="c1-dc-\$SHORT-verify"$/m);
  assert.match(remove, /^SHORT='abcdef01'$/m);
});

test("deploys and restarts keep the stored GitHub grant: the seal key, the users table and c1-pgdata are never touched (C-07, A-29)", () => {
  const scripts = remoteScripts();
  for (const [name, text] of Object.entries(scripts)) {
    assert.doesNotMatch(text, /secret-key/, `${name}: the key sealing stored grants is never named`);
    assert.doesNotMatch(text, /docker volume rm|volume prune|rm -rf "\$A\/data"|rm -rf "\$A"(\s|$)/, `${name}: data and c1-pgdata are kept`);
    assert.doesNotMatch(text, /\b(DELETE FROM|TRUNCATE|DROP TABLE|UPDATE)\b/i, `${name}: no SQL write`);
  }
  assert.match(startScript("/usr/local/bin/node"), /-E ARCHON_DATA_DIR="\$A\/data"/, "the same data folder every release");
  assert.match(remoteScripts().dbUp ?? "", /-v c1-pgdata:\/var\/lib\/postgresql\/data /, "the same database volume");
});

test("prepare makes the P-256 certificate once and reads no host credential (C-07, A-20, A-29)", () => {
  const text = prepareScript();
  assert.match(text, /^umask 077$/m);
  assert.match(text, /^HOST='192\.168\.1\.55'$/m);
  assert.doesNotMatch(text, /OWNER|\bgh\b|GH_|TOKEN|SECRET|client_secret|standin/, "no owner guard, gh, token or client secret");
  assert.match(text, /openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 825 /);
  assert.match(text, /-addext "subjectAltName=IP:\$HOST"/);
  assert.match(text, /if \[ ! -e "\$CERT" \] && \[ ! -e "\$KEY" \]; then/, "the certificate is made only when neither file exists");
  assert.match(text, /chmod 600 "\$T\/\.new-key"/);
  assert.match(text, /stat -c %a "\$KEY"\)" = 600 \] \|\| fail/);
  assert.match(text, /-checkend 0/);
  // Nothing secret is ever printed: echo/printf print only fixed facts.
  for (const line of text.split("\n").filter((l) => /\b(echo|printf)\b/.test(l))) {
    assert.doesNotMatch(line, /\$\(cat/, line);
  }
  assert.doesNotMatch(text, /cat "\$KEY"/, "never prints the key");
});

test("read-only SQL: a READ ONLY transaction in c1-pg, quoted here-document, and the pre-deploy query matches the check's prompt (Flow 4)", () => {
  const scripts = remoteScripts();
  for (const name of ["authors", "preDeploy"]) {
    const text = scripts[name] ?? "";
    assert.match(text, /docker exec -i c1-pg psql -U archon -d archon -X -q -At -v ON_ERROR_STOP=1 <<'SQL'\nBEGIN READ ONLY;/, name);
    assert.doesNotMatch(text, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT)\b/i, name);
  }
  assert.match(AUTHORS_SQL, new RegExp(`WHERE github_id = ${OWNER_GITHUB_ID};`));
  assert.ok(PREDEPLOY_SQL.includes(`'${CODE_WORD_PROMPT.source}'`));
  assert.match(PREDEPLOY_SQL, /created_at < coalesce\(\(SELECT applied_at FROM schema_migrations WHERE version = 2\), 'infinity'\)/);
});

test("the HTTPS probe trusts only the given certificate (A-20)", async () => {
  const right = createTestCertificate(["127.0.0.1"]);
  const wrong = createTestCertificate(["127.0.0.1"]);
  const server = createHttpsServer({ cert: right.cert, key: right.key }, (_req, res) => res.end("ok"));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    assert.equal(await httpsHealthy({ host: "127.0.0.1", port: address.port, ca: right.cert }, 0), true);
    assert.equal(await httpsHealthy({ host: "127.0.0.1", port: address.port, ca: wrong.cert }, 0), false, "another certificate is refused");
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test("the unit gets the PostgreSQL store settings and the password file path, never a password (C-07, A-16)", () => {
  const text = startScript("/usr/local/bin/node").replace(/\\\n/g, " ");
  assert.match(text, /-E ARCHON_STORE=postgres /);
  assert.ok(text.includes(`-E ARCHON_DATABASE_URL='${DB_SERVICE_URL}' `), "the service database, without a password");
  assert.equal(DB_SERVICE_URL, "postgres://archon@127.0.0.1:4132/archon");
  assert.match(text, /-E ARCHON_DATABASE_PASSWORD_FILE="\$A\/data\/db-password" /);
  assert.ok(!text.includes(DB_TEST_URL), "never the test database");
  assert.doesNotMatch(text, /db-password"?\)|\$\(|cat |PGPASSWORD|-E [A-Z_]*PASSWORD=/, "the password itself never reaches the unit");
  assert.doesNotMatch(text, /postgres:\/\/[^@\s]*:[^@\s]*@/, "no password in the URL");
});

test("release names sort by UTC time and carry the short commit", () => {
  assert.equal(releaseName(new Date("2026-12-20T01:02:03.456Z"), "0123abc"), "20261220T010203Z-0123abc");
  assert.throws(() => releaseName(new Date(), "../x"));
});

test("retention keeps the current release and the two newest before it; other entries are never pruned", () => {
  const names = [r(1), r(2), r(3), r(4), "legacy-v0.1-x", ".20261229T000000Z-aaaaaa9.partial", r(5)];
  assert.deepEqual(releasesToPrune(names, r(5)), [r(2), r(1)]);
  assert.deepEqual(releasesToPrune([r(1), r(2), r(3)], r(3)), []);
  // A current release that is not the newest (switched back by hand) is still kept.
  assert.deepEqual(releasesToPrune([r(1), r(2), r(3), r(4)], r(1)), [r(2)]);
});

test("sanitizeLines keeps the last 20 lines without secrets or control characters (A-05)", () => {
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
  lines.push("token=ghp_abcdefghijklmnopqrstuvwxyz0123456789 Bearer abc.def");
  lines.push("Cookie: archon_access=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA; x");
  lines.push("key K5Zr0xT2b8mWq1Lp9sV4yN6cJ3hF7gD0aE2iU8oP5tR session 7f9c1e2a-1b2c-4d3e-8f90-123456789abc save failed: ENOSPC");
  lines.push("\u001b[31mred\u001b[0m\u0007 done");
  const out = sanitizeLines(lines.join("\r\n"));
  assert.equal(out.length, 20);
  const text = out.join("\n");
  assert.doesNotMatch(text, /ghp_|abc\.def|AAAAAAAA|K5Zr0xT2/);
  assert.match(text, /7f9c1e2a-1b2c-4d3e-8f90-123456789abc save failed: ENOSPC/, "session IDs and codes stay");
  assert.equal(out.at(-1), "red done");
  assert.ok(out.every((l) => !/[\u0000-\u001f\u007f]/.test(l)));
});

test("a first deploy ships the commit, moves the v0.1 checkout aside after stopping, switches, starts and reports the URL (Flow 2)", async () => {
  const host = new FakeHost();
  host.app = { kind: "legacy" };
  host.unit = "active";
  await deploy(host);
  assert.deepEqual(host.calls, [
    "head",
    "dirty",
    "remoteNode",
    "lock",
    "inspect",
    "upload",
    "install",
    "discard",
    "dbUp",
    "dbStatus",
    "prepare",
    "stop c1-archon",
    "stop c1-oauth-standin",
    "backup 20261220T123456Z",
    "removeLeftovers",
    "moveLegacyAside",
    "switchTo",
    "start c1-archon",
    "healthy",
    "portClosed 4110",
    "portClosed 4144",
    "unlock",
  ]);
  assert.deepEqual(host.movedAside, ["legacy-v0.1-20261220T123456Z"]);
  assert.deepEqual(host.app, { kind: "release", release: "20261220T123456Z-0123456" });
  assert.equal(host.lockOwner, null);
  assert.equal(host.partials.size, 0);
  assert.match(host.printed[0] ?? "", /0123456/);
  assert.ok(host.printed.includes("deploy: host certificate=kept"));
  assert.ok(!host.printed.some((l) => /owner=|standin_token|client_secret/.test(l)));
  assert.match(
    host.printed.at(-1) ?? "",
    /0123456 is live at https:\/\/192\.168\.1\.55:4143; 192\.168\.1\.55:4110 and 192\.168\.1\.55:4144 are closed/,
  );
  assert.ok(!host.printed.some((l) => /uncommitted/.test(l)));
});

test("a deploy over a running stand-in stops it and never starts it again (A-29)", async () => {
  const host = new FakeHost();
  host.releases = [r(1)];
  host.app = { kind: "release", release: r(1) };
  host.unit = "active";
  host.standin = "active";
  await deploy(host);
  assert.equal(host.standin, "inactive");
  assert.ok(host.calls.indexOf("stop c1-oauth-standin") < host.calls.indexOf("switchTo"));
  assert.deepEqual(host.calls.filter((c) => c.startsWith("start ")), ["start c1-archon"]);

  const lingering = new FakeHost();
  lingering.standinPortOpen = true;
  const error = await failure(deploy(lingering));
  assert.match(error.message, /is live, but 192\.168\.1\.55:4144 still accepts connections; nothing of ours may listen there$/);
  assert.ok(!lingering.calls.some((c) => c.startsWith("prune")));
  assert.equal(lingering.lockOwner, null);
});

test("a preparation refusal stops the deploy before a unit or the app link is touched (Flow 3)", async () => {
  const host = new FakeHost();
  host.releases = [r(1)];
  host.app = { kind: "release", release: r(1) };
  host.unit = "active";
  host.prepareRefusal = "the certificate does not match its key";
  const error = await failure(deploy(host));
  assert.equal(error.message, "the certificate does not match its key; app and the running service are unchanged");
  assert.deepEqual(host.app, { kind: "release", release: r(1) });
  assert.equal(host.unit, "active");
  for (const call of ["stop c1-archon", "stop c1-oauth-standin", "removeLeftovers", "switchTo", "start c1-archon"]) assert.ok(!host.calls.includes(call), call);
  assert.ok(!host.calls.some((c) => c.startsWith("prune") || c.startsWith("backup")));
  assert.equal(host.lockOwner, null);
  assert.ok(host.calls.indexOf("prepare") > host.calls.indexOf("dbStatus"), "after the database is ready");
});

test("a failed preflight (old git, Docker not rootless, the pinned image missing) blocks activation with one line (C-07, A-13, A-28)", async () => {
  for (const reason of [
    "git 2.30 is older than 2.31 on the host",
    "Docker at /run/user/1001/docker.sock is not rootless",
    "the pinned node:24-alpine image is not on the host (it is only inspected by digest, never pulled)",
  ]) {
    const host = new FakeHost();
    host.releases = [r(1)];
    host.app = { kind: "release", release: r(1) };
    host.unit = "active";
    host.leftovers.add("data/standin-token");
    host.prepareRefusal = reason;
    const error = await failure(deploy(host));
    assert.equal(error.message, `${reason}; app and the running service are unchanged`);
    assert.deepEqual(error.details, []);
    assert.equal(host.unit, "active");
    assert.deepEqual(host.app, { kind: "release", release: r(1) });
    assert.ok(host.leftovers.has("data/standin-token"), "nothing is removed before the preflight passes");
    assert.ok(!host.calls.some((c) => /^(stop|backup|removeLeftovers|switchTo|start|prune)/.test(c)), host.calls.join(","));
    assert.equal(host.lockOwner, null);
  }
});

test("a failed backup or stand-in cleanup blocks activation with one safe line: app unchanged, c1-archon stopped, nothing pruned (C-07, A-05, A-15)", async () => {
  for (const [setup, text] of [
    [(host: FakeHost) => (host.backupRefusal = "the c1-pg dump holds 6 rows of sessions, c1-pg 7"), "the c1-pg dump holds 6 rows of sessions, c1-pg 7"],
    [(host: FakeHost) => (host.backupRefusal = "a backup named 20261220T123456Z already exists"), "a backup named 20261220T123456Z already exists"],
    [(host: FakeHost) => (host.backupRefusal = "~/arena/c1/backups must have mode 700 (chmod 700 it and deploy again)"), "~/arena/c1/backups must have mode 700 (chmod 700 it and deploy again)"],
    [(host: FakeHost) => (host.backupRefusal = "the data archive cannot be read back"), "the data archive cannot be read back"],
    [(host: FakeHost) => (host.backupRefusal = "the data archive holds 41 entries, the data folder 42"), "the data archive holds 41 entries, the data folder 42"],
    [(host: FakeHost) => (host.backupRefusal = "the c1-pg dump is incomplete"), "the c1-pg dump is incomplete"],
    [(host: FakeHost) => (host.backupRefusal = "the c1-pg dump has no runs table"), "the c1-pg dump has no runs table"],
    [(host: FakeHost) => (host.cleanupRefusal = "could not remove data/git-standin"), "could not remove data/git-standin"],
  ] as const) {
    const host = new FakeHost();
    host.releases = [r(1), r(2), r(3)];
    host.app = { kind: "release", release: r(3) };
    host.unit = "active";
    host.leftovers.add("data/git-standin");
    setup(host);
    const error = await failure(deploy(host));
    assert.equal(error.message, `${text}; app is unchanged and c1-archon is stopped; fix it and run npm run deploy again`);
    assert.doesNotMatch(error.message, /\n/);
    assert.deepEqual(error.details, []);
    assert.deepEqual(host.app, { kind: "release", release: r(3) }, "the link is unchanged");
    assert.equal(host.schema, 3, "migration 004 never ran");
    assert.equal(host.unit, "inactive");
    assert.ok(!host.calls.some((c) => /^(switchTo|start|moveLegacyAside|prune)/.test(c)), host.calls.join(","));
    assert.equal(host.lockOwner, null);
    if (host.backupRefusal !== null) assert.deepEqual(host.backups, [], "no backup pair is kept");
  }

  // A cleanup is never attempted when the backup fails, so the archive keeps the v0.5 state.
  const backupFirst = new FakeHost();
  backupFirst.backupRefusal = "pg_dump of c1-pg failed";
  backupFirst.leftovers.add("data/standin-token");
  await failure(deploy(backupFirst));
  assert.ok(!backupFirst.calls.includes("removeLeftovers"));
  assert.ok(backupFirst.leftovers.has("data/standin-token"));
});

test("the first v0.6 deploy backs up before 004 and removes the stand-in's leftovers; a clean redeploy is idempotent (C-07, A-15)", async () => {
  const host = new FakeHost();
  host.releases = [r(1)];
  host.app = { kind: "release", release: r(1) };
  host.unit = "active";
  for (const path of ["data/standin-token", "data/github-client-secret", "data/git-standin"]) host.leftovers.add(path);
  await deploy(host);
  assert.deepEqual(host.backups, ["20261220T123456Z"]);
  assert.ok(host.calls.indexOf("backup 20261220T123456Z") < host.calls.indexOf("switchTo"), "verified before the switch");
  assert.ok(host.calls.indexOf("backup 20261220T123456Z") < host.calls.indexOf("start c1-archon"), "backed up before the release can migrate");
  assert.ok(host.calls.indexOf("backup 20261220T123456Z") < host.calls.indexOf("removeLeftovers"), "the archive holds the state before the cleanup");
  assert.equal(host.schema, 4);
  assert.equal(host.leftovers.size, 0);
  assert.ok(host.printed.includes("deploy: schema=3"));
  assert.ok(host.printed.includes("deploy: backup_data=backups/pre-004-data-20261220T123456Z.tgz entries=42 mode=600"));
  assert.ok(host.printed.includes("deploy: backup_db=backups/pre-004-archon-20261220T123456Z.sql tables=5 sessions=7 mode=600"));
  assert.ok(host.printed.includes("deploy: stand-in leftovers removed: data/git-standin, data/github-client-secret, data/standin-token"));
  for (const line of ["deploy: host git=2.53", "deploy: host daemon=rootless", "deploy: host dev_image=present"]) assert.ok(host.printed.includes(line), line);

  host.clock = new Date("2026-12-21T08:00:00Z");
  host.printed = [];
  await deploy(host);
  assert.deepEqual(host.backups, ["20261220T123456Z"], "no second backup once 004 is applied");
  assert.ok(host.printed.includes("deploy: backup=not needed (schema 4 or later)"));
  assert.ok(host.printed.includes("deploy: stand-in leftovers none"));
  assert.equal(host.unit, "active");
  assert.match(host.printed.at(-1) ?? "", /is live at https:\/\/192\.168\.1\.55:4143; 192\.168\.1\.55:4110 and 192\.168\.1\.55:4144 are closed/);
});

test("a new, empty database needs no backup; the first start creates schema 4 (C-07)", async () => {
  const host = new FakeHost();
  host.schema = 0;
  await deploy(host);
  assert.deepEqual(host.backups, []);
  assert.ok(host.printed.includes("deploy: backup=not needed (new database)"));
  assert.equal(host.schema, 4);
  assert.equal(host.unit, "active");
});

test("a deploy that leaves the plain-HTTP port open fails without pruning (A-20)", async () => {
  const host = new FakeHost();
  host.releases = [r(1), r(2), r(3)];
  host.app = { kind: "release", release: r(3) };
  host.legacyOpen = true;
  const error = await failure(deploy(host));
  assert.match(error.message, /is live, but 192\.168\.1\.55:4110 still accepts connections/);
  assert.ok(!host.calls.some((c) => c.startsWith("prune")));
  assert.equal(host.lockOwner, null);
});

test("deploy warns that uncommitted changes are not shipped", async () => {
  const host = new FakeHost();
  host.dirtyTree = true;
  await deploy(host);
  assert.ok(host.printed.some((l) => /uncommitted changes are not shipped/.test(l)));
});

test("a redeploy replaces the link and prunes to the current plus two previous only after health succeeds", async () => {
  const host = new FakeHost();
  host.releases = [r(1), r(2), r(3)];
  host.app = { kind: "release", release: r(3) };
  host.unit = "active";
  await deploy(host);
  const order = host.calls.slice(host.calls.indexOf("switchTo"));
  assert.deepEqual(order, ["switchTo", "start c1-archon", "healthy", "portClosed 4110", "portClosed 4144", `prune ${r(1)}`, "unlock"]);
  assert.deepEqual(host.releases, [r(2), r(3), "20261220T123456Z-0123456"]);
  assert.ok(!host.calls.includes("moveLegacyAside"));
});

test("an install failure leaves app and the running unit unchanged, removes scratch and exits with the install tail", async () => {
  const host = new FakeHost();
  host.releases = [r(1)];
  host.app = { kind: "release", release: r(1) };
  host.unit = "active";
  const output = Array.from({ length: 30 }, (_, i) => `npm line ${i}`).concat("npm error auth token=ghp_abcdefghijklmnopqrstuvwxyz0123");
  host.installResult = { ok: false, output: output.join("\n") };
  const error = await failure(deploy(host));
  assert.match(error.message, /npm ci failed/);
  assert.match(error.message, /app and the running service are unchanged/);
  assert.deepEqual(host.app, { kind: "release", release: r(1) });
  assert.equal(host.unit, "active");
  for (const call of ["stop c1-archon", "switchTo", "start c1-archon", "moveLegacyAside", "prepare"]) assert.ok(!host.calls.includes(call), call);
  assert.ok(!host.calls.some((c) => c.startsWith("prune")));
  assert.equal(host.partials.size, 0, "scratch removed");
  assert.equal(host.lockOwner, null, "lock released");
  assert.equal(error.details.filter((l) => /^npm /.test(l)).length, 20);
  assert.doesNotMatch(error.details.join("\n"), /ghp_/);
});

test("a failed or unsafe db up stops the deploy before the running unit and the app link are touched (Flow 2, C-07)", async () => {
  for (const setup of [
    (host: FakeHost) => (host.dbUpRefusal = "c1-pg did not accept connections within 60 s"),
    (host: FakeHost) => (host.dbOverrides = { memory_max: "max" }),
  ]) {
    const host = new FakeHost();
    host.releases = [r(1)];
    host.app = { kind: "release", release: r(1) };
    host.unit = "active";
    host.db = "running";
    host.dbVolume = true;
    setup(host);
    const error = await failure(deploy(host));
    assert.match(error.message, /^the database is not ready \(.+\); app and the running service are unchanged; run npm run remote -- db status$/);
    assert.doesNotMatch(error.message, /\n/);
    assert.deepEqual(host.app, { kind: "release", release: r(1) }, "the link is unchanged");
    assert.equal(host.unit, "active", "the old unit keeps running");
    for (const call of ["stop c1-archon", "stop c1-oauth-standin", "switchTo", "start c1-archon", "moveLegacyAside", "prepare"]) assert.ok(!host.calls.includes(call), call);
    assert.ok(!host.calls.some((c) => c.startsWith("prune")));
    assert.equal(host.lockOwner, null, "lock released");
    assert.ok(host.calls.indexOf("dbUp") > host.calls.indexOf("install"), "db up runs after the install");
  }
});

test("remote db test runs test:pg in the deployed app under the lock and reports its tail (C-07)", async () => {
  const host = new FakeHost();
  await remote(["db", "test"], host);
  assert.deepEqual(host.calls, ["remoteNode", "lock", "dbTest /usr/local/bin/node", "unlock"]);
  assert.ok(host.printed.includes("# pass 23"));
  assert.match(host.printed.at(-1) ?? "", /^remote: npm run test:pg passed in ~\/arena\/c1\/app against c1_test$/);

  const failing = new FakeHost();
  failing.dbTestResult = { code: 1, output: "not ok 3 - outage\npassword=hunter2hunter2\n# fail 1" };
  const error = await failure(remote(["db", "test"], failing));
  assert.match(error.message, /^npm run test:pg failed in ~\/arena\/c1\/app \(exit 1\)/);
  assert.ok(failing.printed.includes("password=[redacted]"), "output is sanitized");
  assert.ok(!failing.printed.join("\n").includes("hunter2"));
  assert.equal(failing.lockOwner, null);

  const usage = await failure(remote(["db"], new FakeHost()));
  assert.match(usage.message, /db up\|db status\|db stop\|db test/);
});

test("db test runs in the deployed app with arena temp folders against c1_test only (A-08, A-13, A-17)", () => {
  const scripts = remoteScripts();
  const text = scripts.dbTest ?? "";
  assert.match(text, /cd "\$A\/app"/);
  assert.match(text, /S=\$\(mktemp -d "\$A\/c1-dbtest-XXXXXX"\)/);
  assert.match(text, /trap 'rm -rf "\$S"' EXIT/);
  assert.match(text, /npm" run test:pg/);
  assert.ok(text.includes(`ARCHON_TEST_DATABASE_URL='${DB_TEST_URL}'`));
  assert.ok(!text.includes(DB_SERVICE_URL), "never the service database");
  assert.doesNotMatch(text, /npm" ci/, "uses the release's install");
  assert.ok(!("imported" in scripts), "the v0.3 file-store reader is gone");
});

test("a failed health check keeps the new and earlier releases, does not roll back and prints 20 journal lines", async () => {
  const host = new FakeHost();
  host.releases = [r(1), r(2), r(3)];
  host.app = { kind: "release", release: r(3) };
  host.unit = "active";
  host.healthyAfterStart = false;
  host.journalText = Array.from({ length: 25 }, (_, i) => `journal ${i} Bearer secret${i}`).join("\n");
  const error = await failure(deploy(host));
  assert.match(error.message, /did not return 200 within 30 s \(trusting only the deployed certificate\)/);
  assert.match(error.message, /no release was removed/);
  assert.deepEqual(host.releases, [r(1), r(2), r(3), "20261220T123456Z-0123456"]);
  assert.deepEqual(host.app, { kind: "release", release: "20261220T123456Z-0123456" }, "no automatic rollback");
  assert.ok(host.calls.includes("journal 20 c1-archon"));
  assert.ok(!host.calls.some((c) => c.startsWith("prune")));
  const journal = error.details.filter((l) => /^journal /.test(l));
  assert.equal(journal.length, 20);
  assert.doesNotMatch(journal.join("\n"), /secret\d/);
  assert.ok(error.details.some((l) => l.includes(`ln -sfn releases/${r(3)}`)), "manual switch-back is shown");
  assert.equal(host.lockOwner, null);
});

test("a unit that fails to start is reported like a failed health check", async () => {
  const host = new FakeHost();
  host.startOk = false;
  const error = await failure(deploy(host));
  assert.match(error.message, /did not return 200/);
  assert.ok(host.calls.includes("journal 20 c1-archon"));
  assert.ok(!host.calls.includes("healthy"));
  assert.ok(!host.calls.includes("journal 20 c1-oauth-standin"));
});

test("an upload failure removes the scratch release and the lock", async () => {
  const host = new FakeHost();
  host.failUpload = true;
  await failure(deploy(host));
  assert.equal(host.partials.size, 0);
  assert.equal(host.lockOwner, null);
  assert.ok(!host.calls.includes("install"));
});

test("an unexpected app target is refused before anything is uploaded or stopped", async () => {
  const host = new FakeHost();
  host.app = { kind: "unexpected", detail: "a plain folder" };
  host.unit = "active";
  const error = await failure(deploy(host));
  assert.match(error.message, /a plain folder/);
  assert.deepEqual(host.calls, ["head", "dirty", "remoteNode", "lock", "inspect", "unlock"]);
});

test("overlapping deploys are rejected and the running deploy keeps its lock", async () => {
  const host = new FakeHost();
  host.lockOwner = "deploy-elsewhere";
  const error = await failure(deploy(host));
  assert.match(error.message, /another deploy or service command is running \(deploy-elsewhere\)/);
  assert.equal(host.lockOwner, "deploy-elsewhere");
  assert.ok(!host.calls.includes("unlock") && !host.calls.includes("upload"));

  const both = new FakeHost();
  const results = await Promise.allSettled([deploy(both), deploy(both)]);
  assert.deepEqual(results.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(both.calls.filter((c) => c === "upload").length, 1);
  assert.equal(both.lockOwner, null);
});

test("remote stop takes the lock, stops c1-archon and any leftover stand-in and checks that both ports are closed", async () => {
  const host = new FakeHost();
  host.unit = "active";
  host.standin = "active";
  await remote(["stop"], host);
  assert.deepEqual(host.calls, ["lock", "stop c1-archon", "stop c1-oauth-standin", "portClosed 4143", "portClosed 4144", "unlock"]);
  assert.match(host.printed.at(-1) ?? "", /c1-archon stopped; 192\.168\.1\.55:4143 and 192\.168\.1\.55:4144 are closed/);
});

test("remote restart recreates only c1-archon on the current release, stopping any leftover stand-in, and waits for health", async () => {
  const host = new FakeHost();
  host.app = { kind: "release", release: r(2) };
  host.releases = [r(1), r(2)];
  host.standin = "active";
  await remote(["restart"], host);
  assert.deepEqual(host.calls, ["remoteNode", "lock", "inspect", "stop c1-archon", "stop c1-oauth-standin", "start c1-archon", "healthy", "unlock"]);
  assert.equal(host.standin, "inactive");
  assert.match(host.printed.at(-1) ?? "", new RegExp(`^remote: c1-archon restarted on release ${r(2)}; healthy at https://192\\.168\\.1\\.55:4143$`));

  const none = new FakeHost();
  const error = await failure(remote(["restart"], none));
  assert.match(error.message, /no deployed release/);
  assert.ok(!none.calls.some((c) => c.startsWith("start")));
  assert.equal(none.lockOwner, null);

  const sick = new FakeHost();
  sick.app = { kind: "release", release: r(2) };
  sick.healthyAfterStart = false;
  const unhealthy = await failure(remote(["restart"], sick));
  assert.match(unhealthy.message, /did not return 200 within 30 s/);
  assert.ok(sick.calls.includes("journal 20 c1-archon"));
});

test("remote status reports the units, the release, pinned health and the closed retired ports; fails when c1-archon is down or the stand-in lingers", async () => {
  const host = new FakeHost();
  host.app = { kind: "release", release: r(2) };
  host.releases = [r(1), r(2)];
  host.unit = "active";
  await remote(["status"], host);
  const text = host.printed.join("\n");
  assert.match(text, /c1-oauth-standin inactive\/dead/);
  assert.match(text, /c1-archon active\/running/);
  assert.match(text, new RegExp(`release ${r(2)}`));
  assert.match(text, /https:\/\/192\.168\.1\.55:4143\/healthz 200 ok \(deployed certificate\)/);
  assert.match(text, /192\.168\.1\.55:4110 closed/);
  assert.match(text, /192\.168\.1\.55:4144 closed/);
  assert.match(text, /remote: dev containers running: none/);

  const busy = new FakeHost();
  busy.app = { kind: "release", release: r(2) };
  busy.unit = "active";
  busy.runningDev = ["c1-dc-abcdef01-1734567890123", "c1-dcx-abcdef01-1", "c1-dc-ABCDEF01-1", "c1-dc-abcdef01-1; rm -rf ~", "c2-dc-abcdef01-1", "c1-dc-12345678-verify"];
  await remote(["status"], busy);
  assert.ok(busy.calls.includes("devContainers"));
  assert.ok(busy.printed.includes("remote: dev containers running: c1-dc-12345678-verify, c1-dc-abcdef01-1734567890123"), busy.printed.join("\n"));

  const down = new FakeHost();
  down.app = { kind: "release", release: r(2) };
  const error = await failure(remote(["status"], down));
  assert.match(error.message, /^c1-archon is not running healthy/);

  const lingering = new FakeHost();
  lingering.app = { kind: "release", release: r(2) };
  lingering.unit = "active";
  lingering.standin = "active";
  assert.match((await failure(remote(["status"], lingering))).message, /^the withdrawn c1-oauth-standin is still running; run npm run remote -- restart to stop it$/);

  const legacy = new FakeHost();
  legacy.app = { kind: "release", release: r(2) };
  legacy.unit = "active";
  legacy.legacyOpen = true;
  assert.match((await failure(remote(["status"], legacy))).message, /192\.168\.1\.55:4110 still accepts connections/);
});

test("remote logs prints sanitized journal lines of c1-archon; unknown commands are refused", async () => {
  const host = new FakeHost();
  host.journalText = "a\ntoken=ghp_abcdefghijklmnopqrstuvwxyz0123\nb";
  await remote(["logs"], host);
  assert.deepEqual(host.calls, ["journal 50 c1-archon"]);
  assert.deepEqual(host.printed, ["remote: last 50 journal lines of c1-archon:", "a", "token=[redacted]", "b"]);
  await remote(["logs", "5"], host);
  assert.ok(host.calls.includes("journal 5 c1-archon"));
  await failure(remote(["logs", "nope"], host));
  const error = await failure(remote(["reboot"], host));
  assert.match(error.message, /status\|stop\|logs\|restart/);
});

test("package.json exposes deploy and remote as Windows scripts (C-07)", () => {
  const pkg: unknown = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const scripts = typeof pkg === "object" && pkg !== null && "scripts" in pkg ? pkg.scripts : undefined;
  assert.ok(typeof scripts === "object" && scripts !== null);
  assert.equal(Reflect.get(scripts, "deploy"), "node scripts/deploy.ts");
  assert.equal(Reflect.get(scripts, "remote"), "node scripts/remote.ts");
});

test("remote db up creates once, then reuses; stop keeps the volume; up starts the same container (C-07, A-16)", async () => {
  const host = new FakeHost();
  await remote(["db", "up"], host);
  assert.deepEqual(host.calls, ["lock", "dbUp", "dbStatus", "unlock"]);
  assert.ok(host.printed.includes("remote: db volume=created"));
  assert.ok(host.printed.includes("remote: db container=created"));
  assert.match(host.printed.at(-1) ?? "", /c1-pg ready at 127\.0\.0\.1:4132 only/);
  const text = host.printed.join("\n");
  assert.match(text, /image postgres:17-alpine@sha256:[0-9a-f]{64}/);
  assert.match(text, /published 127\.0\.0\.1:4132; memory\.max 1073741824; restart unless-stopped; ready yes/);
  assert.match(text, /password file ~\/arena\/c1\/data\/db-password mode 600/);

  host.printed = [];
  await remote(["db", "up"], host);
  assert.ok(host.printed.includes("remote: db volume=kept"));
  assert.ok(host.printed.includes("remote: db container=reused"));

  host.calls = [];
  await remote(["db", "stop"], host);
  assert.deepEqual(host.calls, ["lock", "dbStop", "unlock"]);
  assert.match(host.printed.at(-1) ?? "", /c1-pg exited; volume c1-pgdata kept/);
  const stopped = await failure(remote(["db", "status"], host));
  assert.match(stopped.message, /c1-pg is exited, expected running.*run npm run remote -- db up/);

  host.printed = [];
  await remote(["db", "up"], host);
  assert.ok(host.printed.includes("remote: db volume=kept"));
  assert.ok(host.printed.includes("remote: db container=started"));
  host.calls = [];
  await remote(["db", "status"], host);
  assert.deepEqual(host.calls, ["dbStatus"], "status takes no lock");
});

test("remote db refuses unsafe or ineffective settings with one line and releases the lock (A-13, A-16)", async () => {
  for (const [key, value, pattern] of [
    ["published", "0.0.0.0:4132", /published address is 0\.0\.0\.0:4132/],
    ["memory_max", "max", /effective memory\.max is max/],
    ["image", "postgres:17-alpine", /image is postgres:17-alpine, expected/],
    ["password_env", "yes", /POSTGRES_PASSWORD variable is yes/],
    ["password_file", "644", /password file mode is 644/],
    ["ready", "no", /pg_isready is no/],
  ] as const) {
    const host = new FakeHost();
    host.dbOverrides = { [key]: value };
    const error = await failure(remote(["db", "up"], host));
    assert.match(error.message, pattern);
    assert.doesNotMatch(error.message, /\n/);
    assert.equal(host.lockOwner, null);
  }
  assert.deepEqual(dbProblems({ state: "missing", volume: "missing" }), ["c1-pg is missing, expected running"]);
  const usage = await failure(remote(["db", "drop"], new FakeHost()));
  assert.match(usage.message, /db up\|db status\|db stop/);
});

/** The only Docker commands not naming c1-pg/c1-pgdata: read-only checks of the daemon, the pinned image and c1-dc-* names (A-13, A-28). */
const DEV_DOCKER_CALLS = [
  /^docker info --format '\{\{json \.SecurityOptions\}\}' 2>\/dev\/null $/,
  /^docker image inspect --format '\{\{\.Id\}\}' "\$DEVIMG" >\/dev\/null 2>$/,
  /^docker ps (-a )?--filter 'name=\^c1-dc-' --format '\{\{\.Names\}\}'$/,
  // Flow 4's verification container, named N="c1-dc-$SHORT-verify" (checked below).
  new RegExp(`^docker run --rm --pull never --name "\\$N" ${DEV_LIMITS.join(" ")} -v "\\$W:/workspace" -w /workspace -e HOME=/tmp "\\$IMAGE" sh -c 'npm test' 2>$`),
  /^docker rm -f "\$N" >\/dev\/null 2>$/,
];

test("db scripts name c1-pg or c1-pgdata in every Docker command, pin the image and never delete (A-13, A-16)", () => {
  const scripts = remoteScripts();
  for (const name of ["dbUp", "dbStatus", "dbStop", "testPg"]) assert.ok(name in scripts, name);
  for (const [name, text] of Object.entries(scripts)) {
    for (const line of text.replace(/\\\n/g, " ").replaceAll("/run/user/$UID/docker.sock", "SOCKET").replaceAll("ARCHON_DEVCONTAINER=docker ", "ARCHON_DEVCONTAINER=RUNNER ").split("\n")) {
      for (const call of line.matchAll(/\bdocker\b[^;|&)]*/g)) {
        if (DEV_DOCKER_CALLS.some((allowed) => allowed.test(call[0]))) continue;
        assert.match(call[0], /\bc1-pg(data)?\b/, `${name}: ${call[0]}`);
        assert.doesNotMatch(call[0], /\bdocker\s+(rm|rmi|kill|prune|system|image|volume\s+rm|container\s+rm)\b|--rm\b/, `${name}: ${call[0]}`);
      }
      // A missing object still prints an empty line for -f, so `inspect -f … || echo missing` is never "missing".
      assert.doesNotMatch(line, /inspect -f[^|]*\|\| echo/, `${name}: check existence before reading a field`);
    }
  }
  const up = scripts.dbUp ?? "";
  assert.match(up, /docker run -d --name c1-pg --memory 1g --restart unless-stopped -p 127\.0\.0\.1:4132:5432 /);
  assert.match(up, /-v c1-pgdata:\/var\/lib\/postgresql\/data /);
  assert.match(up, /-v "\$PW:\/run\/secrets\/db-password:ro"/);
  assert.match(up, /-e POSTGRES_PASSWORD_FILE=\/run\/secrets\/db-password /);
  assert.doesNotMatch(up, /-e POSTGRES_PASSWORD=|--env[ =]POSTGRES_PASSWORD=/);
  assert.match(up, /-e POSTGRES_USER=archon -e POSTGRES_DB=archon /);
  assert.ok(up.includes(`IMAGE='${DB_IMAGE}'`));
  assert.match(up, /^PW="\$A\/data\/db-password"$/m);
  assert.match(up, /chmod 600 /);
  assert.match(up, /pg_isready -q -h 127\.0\.0\.1 -U archon -d archon/);
  assert.match(up, /SECONDS \+ 60/);
  assert.match(up, /createdb -U archon c1_test/);
  assert.match(up, /memory\.max/);
  assert.match(scripts.dbStop ?? "", /docker stop c1-pg/);
});

test("test:pg on the host runs in a unique arena candidate with the production install and the test database only (A-08, A-13)", () => {
  const text = testPgScript("/usr/local/bin/node");
  assert.match(text, /S=\$\(mktemp -d "\$A\/c1-pgtest-XXXXXX"\)/);
  assert.match(text, /trap 'rm -rf "\$S"' EXIT/);
  assert.match(text, /npm" ci --omit=dev/);
  assert.match(text, /npm" run test:pg/);
  assert.match(text, /TMPDIR="\$S\/tmp"/);
  assert.ok(text.includes(`ARCHON_TEST_DATABASE_URL='${DB_TEST_URL}'`));
  assert.match(text, /ARCHON_DATABASE_PASSWORD_FILE="\$A\/data\/db-password"/);
  assert.ok(!text.includes(DB_SERVICE_URL), "never the service database");
  assert.throws(() => testPgScript("node; rm -rf ~"), /unsafe/);
});

test("CI runs test:pg against the same pinned image, published on loopback only, with step-scoped settings", () => {
  const ci = readFileSync(resolve(root, ".github/workflows/ci.yml"), "utf8").replace(/\r/g, "");
  assert.ok(ci.includes(`image: ${DB_IMAGE}`), "the same digest as the host");
  assert.match(ci, /- "127\.0\.0\.1:4132:5432"/);
  assert.match(ci, /node-version: "24"/);
  assert.match(ci, /run: npm ci\n/);
  assert.match(ci, /run: npm test\n/);
  const pgStep = /- name: PostgreSQL tests\n([\s\S]*?)(\n      - name:|$)/.exec(ci)?.[1] ?? "";
  assert.match(pgStep, /npm run test:pg/);
  assert.ok(pgStep.includes(`ARCHON_TEST_DATABASE_URL: ${DB_TEST_URL}`));
  assert.match(pgStep, /ARCHON_DATABASE_PASSWORD_FILE:/);
  assert.equal(ci.match(/ARCHON_TEST_DATABASE_URL/g)?.length, 1, "test settings only in the PostgreSQL step");
  assert.doesNotMatch(ci, /ARCHON_DATABASE_URL|0\.0\.0\.0/);
});