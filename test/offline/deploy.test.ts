// C-07 Deploy (Flows 2–3, A-13): release ordering, migration, retention, failure handling and
// locks over a stand-in host, plus the arena constants of the real remote steps. Offline: no
// SSH, Git, systemd or network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { resolve } from "node:path";
import { test } from "node:test";
import { dbProblems, deploy, releaseName, releasesToPrune, remote, sanitizeLines } from "../../scripts/release.ts";
import type { AppTarget, Commit, DbState, ReleaseOps, UnitState } from "../../scripts/release.ts";
import { AUTHORS_SQL, PREDEPLOY_SQL, prepareScript, remoteScripts, startScript, testPgScript } from "../../scripts/release-ops.ts";
import { CODE_WORD_PROMPT } from "../../scripts/remote-check.ts";
import {
  ARENA,
  DB_IMAGE,
  DB_SERVICE_URL,
  DB_TEST_URL,
  Failure,
  httpsHealthy,
  LEGACY_PORT,
  OWNER_GITHUB_ID,
  SERVICE_HOST,
  SERVICE_PORT,
  SERVICE_URL,
  SSH_OPTIONS,
  STANDIN_PORT,
  STANDIN_UNIT,
  STANDIN_URL,
  UNIT,
} from "../../scripts/ubuntu.ts";
import type { UnitName } from "../../scripts/ubuntu.ts";
import { createTestCertificate } from "../support/tls.ts";

const root = resolve(import.meta.dirname, "../..");

const r = (n: number) => `2026122${n}T000000Z-aaaaaa${n}`;

/** An in-memory host: the arena's app link, releases, scratch, lock, both units and the legacy port. */
class FakeHost implements ReleaseOps {
  calls: string[] = [];
  printed: string[] = [];
  app: AppTarget = { kind: "missing" };
  releases: string[] = [];
  partials = new Set<string>();
  lockOwner: string | null = null;
  /** c1-archon. */
  unit: "active" | "inactive" = "inactive";
  standin: "active" | "inactive" = "inactive";
  /** Something still listens on v0.3's plain-HTTP port. */
  legacyOpen = false;
  dirtyTree = false;
  installResult = { ok: true, output: "added 3 packages" };
  failUpload = false;
  startOk = true;
  standinStartOk = true;
  healthyAfterStart = true;
  standinAnswersAfterStart = true;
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
    return ["certificate=kept", "client_secret=kept", `owner=${OWNER_GITHUB_ID}`, "standin_token=refreshed"];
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
  async start(unit: UnitName): Promise<boolean> {
    await this.tick(`start ${unit}`);
    const ok = unit === UNIT ? this.startOk : this.standinStartOk;
    if (ok && unit === UNIT) this.unit = "active";
    if (ok && unit === STANDIN_UNIT) this.standin = "active";
    return ok;
  }
  async healthy(): Promise<boolean> {
    await this.tick("healthy");
    return this.unit === "active" && this.healthyAfterStart;
  }
  async standinUp(): Promise<boolean> {
    await this.tick("standinUp");
    return this.standin === "active" && this.standinAnswersAfterStart;
  }
  async portClosed(port: number): Promise<boolean> {
    await this.tick(`portClosed ${port}`);
    if (port === LEGACY_PORT) return !this.legacyOpen;
    return port === STANDIN_PORT ? this.standin === "inactive" : this.unit === "inactive";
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

test("arena constants: c1- units, HTTPS 4143 and the stand-in 4144 on the LAN address, BatchMode SSH without forwarding (A-01, A-13, A-20)", () => {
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
  assert.equal(STANDIN_URL, "http://192.168.1.55:4144");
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
    assert.doesNotMatch(text, /(^|[\s"'=:])\/tmp\b/m, `${name}: no system temp folder`);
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

test("c1-archon serves HTTPS with the deployed pair, the owner and the stand-in; secrets only by file (C-07, C-10, A-20)", () => {
  const text = startScript("/usr/local/bin/node").replace(/\\\n/g, " ");
  assert.match(text, /-E ARCHON_TLS_CERT_FILE="\$A\/data\/tls\/cert\.pem" /);
  assert.match(text, /-E ARCHON_TLS_KEY_FILE="\$A\/data\/tls\/key\.pem" /);
  assert.match(text, new RegExp(`-E ARCHON_OWNER_GITHUB_ID=${OWNER_GITHUB_ID} `));
  assert.match(text, /-E ARCHON_GITHUB_CLIENT_ID=archon-lite-standin /);
  assert.match(text, /-E ARCHON_GITHUB_CLIENT_SECRET_FILE="\$A\/data\/github-client-secret" /);
  assert.match(text, /-E ARCHON_GITHUB_OAUTH_URL=http:\/\/192\.168\.1\.55:4144 /);
  assert.match(text, /-E ARCHON_GITHUB_API_URL=https:\/\/api\.github\.com /);
  assert.doesNotMatch(text, /ARCHON_ACCESS|standin-token|-E [A-Z_]*(SECRET|TOKEN)=/, "no secret value reaches the unit");
});

test("the stand-in unit runs the release's stand-in on 4144 for the HTTPS callback, reading the token file (C-11)", () => {
  const text = startScript("/usr/local/bin/node", STANDIN_UNIT).replace(/\\\n/g, " ");
  assert.match(text, /^UNIT='c1-oauth-standin'$/m);
  assert.match(text, /systemd-run --user --unit=c1-oauth-standin /);
  assert.match(text, /-p Restart=on-failure/);
  assert.match(text, /-p WorkingDirectory="\$A\/app"/);
  assert.match(text, /-E STANDIN_HOST=192\.168\.1\.55 /);
  assert.match(text, /-E STANDIN_PORT=4144 /);
  assert.match(text, /-E STANDIN_CLIENT_ID=archon-lite-standin /);
  assert.match(text, /-E STANDIN_CLIENT_SECRET_FILE="\$A\/data\/github-client-secret" /);
  assert.match(text, /-E STANDIN_REDIRECT_URI=https:\/\/192\.168\.1\.55:4143\/auth\/github\/callback /);
  assert.match(text, /-E STANDIN_TOKEN_FILE="\$A\/data\/standin-token" /);
  assert.match(text, /"\$NODE" test\/standin\/oauth-standin\.ts$/m);
  assert.doesNotMatch(text, /--setup/, "the deploy writes the token file; the unit never runs gh");
});

test("prepare makes the P-256 certificate and the client secret once, refreshes the token every time and guards the owner (C-07, A-19, A-20)", () => {
  const text = prepareScript();
  assert.match(text, /^umask 077$/m);
  assert.match(text, /^HOST='192\.168\.1\.55'$/m);
  assert.match(text, new RegExp(`^OWNER='${OWNER_GITHUB_ID}'$`, "m"));
  assert.match(text, /openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 825 /);
  assert.match(text, /-addext "subjectAltName=IP:\$HOST"/);
  assert.match(text, /if \[ ! -e "\$CERT" \] && \[ ! -e "\$KEY" \]; then/, "the certificate is made only when neither file exists");
  assert.match(text, /chmod 600 "\$T\/\.new-key"/);
  assert.match(text, /stat -c %a "\$KEY"\)" = 600 \] \|\| fail/);
  assert.match(text, /-checkend 0/);
  assert.match(text, /if \[ ! -e "\$SECRET" \] && \[ ! -L "\$SECRET" \]; then/, "the client secret is made only once");
  assert.match(text, /stat -c %a "\$SECRET"\)" = 600 \] \|\| fail/);
  assert.match(text, /gh auth token > "\$TOKEN\.new" 2>\/dev\/null/);
  assert.match(text, /GH_TOKEN="\$\(cat "\$TOKEN\.new"\)" gh api user --jq \.id/, "the guard checks the very token handed out");
  assert.match(text, /if \[ "\$id" != "\$OWNER" \]; then rm -f "\$TOKEN\.new"; fail "the host's gh login is GitHub ID \$id, not the owner \$OWNER"; fi/);
  assert.ok(text.indexOf('fail "the host') < text.indexOf('mv "$TOKEN.new" "$TOKEN"'), "the token file is replaced only after the guard");
  // Nothing secret is ever printed: echo/printf print only fixed facts.
  for (const line of text.split("\n").filter((l) => /\b(echo|printf)\b/.test(l))) {
    assert.doesNotMatch(line, /\$\(cat|\$TOKEN"?\s*$|gh auth token \|/, line);
  }
  assert.doesNotMatch(text, /cat "\$(KEY|SECRET|TOKEN)"/, "never prints a key, the secret or the token");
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
    "moveLegacyAside",
    "switchTo",
    "start c1-oauth-standin",
    "standinUp",
    "start c1-archon",
    "healthy",
    "portClosed 4110",
    "unlock",
  ]);
  assert.deepEqual(host.movedAside, ["legacy-v0.1-20261220T123456Z"]);
  assert.deepEqual(host.app, { kind: "release", release: "20261220T123456Z-0123456" });
  assert.equal(host.lockOwner, null);
  assert.equal(host.partials.size, 0);
  assert.match(host.printed[0] ?? "", /0123456/);
  assert.ok(host.printed.includes(`deploy: host owner=${OWNER_GITHUB_ID}`));
  assert.ok(host.printed.includes("deploy: host standin_token=refreshed"));
  assert.match(
    host.printed.at(-1) ?? "",
    /0123456 is live at https:\/\/192\.168\.1\.55:4143 with the OAuth stand-in at http:\/\/192\.168\.1\.55:4144; 192\.168\.1\.55:4110 is closed/,
  );
  assert.ok(!host.printed.some((l) => /uncommitted/.test(l)));
});

test("the owner guard or any other preparation refusal stops the deploy before a unit or the app link is touched (Flow 3, A-19)", async () => {
  const host = new FakeHost();
  host.releases = [r(1)];
  host.app = { kind: "release", release: r(1) };
  host.unit = "active";
  host.standin = "active";
  host.prepareRefusal = "the host's gh login is GitHub ID 99, not the owner 51274745";
  const error = await failure(deploy(host));
  assert.equal(error.message, "the host's gh login is GitHub ID 99, not the owner 51274745; app and the running service are unchanged");
  assert.deepEqual(host.app, { kind: "release", release: r(1) });
  assert.equal(host.unit, "active");
  assert.equal(host.standin, "active");
  for (const call of ["stop c1-archon", "stop c1-oauth-standin", "switchTo", "start c1-archon", "start c1-oauth-standin"]) assert.ok(!host.calls.includes(call), call);
  assert.ok(!host.calls.some((c) => c.startsWith("prune")));
  assert.equal(host.lockOwner, null);
  assert.ok(host.calls.indexOf("prepare") > host.calls.indexOf("dbStatus"), "after the database is ready");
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
  assert.deepEqual(order, ["switchTo", "start c1-oauth-standin", "standinUp", "start c1-archon", "healthy", "portClosed 4110", `prune ${r(1)}`, "unlock"]);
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

test("a unit that fails to start is reported like a failed health check, the stand-in with its own journal", async () => {
  const host = new FakeHost();
  host.startOk = false;
  const error = await failure(deploy(host));
  assert.match(error.message, /did not return 200/);
  assert.ok(host.calls.includes("journal 20 c1-archon"));
  assert.ok(!host.calls.includes("healthy"));

  const standin = new FakeHost();
  standin.standinAnswersAfterStart = false;
  const silent = await failure(deploy(standin));
  assert.match(silent.message, /but http:\/\/192\.168\.1\.55:4144 did not answer within 30 s$/);
  assert.ok(standin.calls.includes("journal 20 c1-oauth-standin"));
  assert.ok(!standin.calls.includes("start c1-archon"), "Archon-Lite starts only after the stand-in answers");
  assert.ok(silent.details.includes("last 20 journal lines of c1-oauth-standin:"));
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

test("remote stop takes the lock, stops both units and checks that both ports are closed", async () => {
  const host = new FakeHost();
  host.unit = "active";
  host.standin = "active";
  await remote(["stop"], host);
  assert.deepEqual(host.calls, ["lock", "stop c1-archon", "stop c1-oauth-standin", "portClosed 4143", "portClosed 4144", "unlock"]);
  assert.match(host.printed.at(-1) ?? "", /c1-archon and c1-oauth-standin stopped; 192\.168\.1\.55:4143 and 192\.168\.1\.55:4144 are closed/);
});

test("remote restart recreates both units on the current release, the stand-in first, and waits for health", async () => {
  const host = new FakeHost();
  host.app = { kind: "release", release: r(2) };
  host.releases = [r(1), r(2)];
  await remote(["restart"], host);
  assert.deepEqual(host.calls, [
    "remoteNode",
    "lock",
    "inspect",
    "stop c1-archon",
    "stop c1-oauth-standin",
    "start c1-oauth-standin",
    "standinUp",
    "start c1-archon",
    "healthy",
    "unlock",
  ]);
  assert.match(host.printed.at(-1) ?? "", new RegExp(`restarted on release ${r(2)}; healthy at https://192\\.168\\.1\\.55:4143`));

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

test("remote status reports both units, the release, pinned health, the stand-in and the closed plain-HTTP port; fails when either is down", async () => {
  const host = new FakeHost();
  host.app = { kind: "release", release: r(2) };
  host.releases = [r(1), r(2)];
  host.unit = "active";
  host.standin = "active";
  await remote(["status"], host);
  const text = host.printed.join("\n");
  assert.match(text, /c1-oauth-standin active\/running/);
  assert.match(text, /c1-archon active\/running/);
  assert.match(text, new RegExp(`release ${r(2)}`));
  assert.match(text, /https:\/\/192\.168\.1\.55:4143\/healthz 200 ok \(deployed certificate\)/);
  assert.match(text, /http:\/\/192\.168\.1\.55:4144 answering/);
  assert.match(text, /192\.168\.1\.55:4110 closed/);

  const down = new FakeHost();
  down.app = { kind: "release", release: r(2) };
  down.standin = "active";
  const error = await failure(remote(["status"], down));
  assert.match(error.message, /^c1-archon is not running healthy/);

  const noStandin = new FakeHost();
  noStandin.app = { kind: "release", release: r(2) };
  noStandin.unit = "active";
  assert.match((await failure(remote(["status"], noStandin))).message, /^c1-oauth-standin is not running healthy/);

  const legacy = new FakeHost();
  legacy.app = { kind: "release", release: r(2) };
  legacy.unit = "active";
  legacy.standin = "active";
  legacy.legacyOpen = true;
  assert.match((await failure(remote(["status"], legacy))).message, /192\.168\.1\.55:4110 still accepts connections/);
});

test("remote logs prints sanitized journal lines of both units; unknown commands are refused", async () => {
  const host = new FakeHost();
  host.journalText = "a\ntoken=ghp_abcdefghijklmnopqrstuvwxyz0123\nb";
  await remote(["logs"], host);
  assert.deepEqual(host.calls, ["journal 50 c1-archon", "journal 50 c1-oauth-standin"]);
  assert.deepEqual(host.printed, [
    "remote: last 50 journal lines of c1-archon:",
    "a",
    "token=[redacted]",
    "b",
    "remote: last 50 journal lines of c1-oauth-standin:",
    "a",
    "token=[redacted]",
    "b",
  ]);
  await remote(["logs", "5"], host);
  assert.ok(host.calls.includes("journal 5 c1-oauth-standin"));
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

test("db scripts name c1-pg or c1-pgdata in every Docker command, pin the image and never delete (A-13, A-16)", () => {
  const scripts = remoteScripts();
  for (const name of ["dbUp", "dbStatus", "dbStop", "testPg"]) assert.ok(name in scripts, name);
  for (const [name, text] of Object.entries(scripts)) {
    for (const line of text.replace(/\\\n/g, " ").split("\n")) {
      for (const call of line.matchAll(/\bdocker\b[^;|&)]*/g)) {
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