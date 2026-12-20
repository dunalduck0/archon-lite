// C-11 OAuth stand-in (`npm run standin`, later the `c1-oauth-standin` unit): its settings from
// arguments and the environment, --setup's 0600 files from a scripted `gh auth token`, the
// token-file mode of the fake GitHub (client, secret, redirect and PKCE checks; no GET /user),
// and a whole sign-in and chat of a real runCli server through it, with GET /user answered by a
// separate fake GitHub API. Offline: the token is fake and nothing reaches GitHub.
import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { runCli } from "../../src/main.ts";
import { fakeIo, freePort, occupiedPort, stopCli } from "../support/cli.ts";
import { startFakeGitHub } from "../support/fake-github.ts";
import { testDataDir } from "../support/isolation.ts";
import { assertPortReleased, onFreePort, request } from "../support/server-fixture.ts";
import { OWNER, STRANGER, sessionCookieHeader, signInFlow } from "../support/sign-in.ts";
import { waitFor } from "../support/wait.ts";
import { DEFAULT_REDIRECT_URI, StandinProblem, runStandin, standinSettings } from "../standin/oauth-standin.ts";
import type { StandinIo } from "../standin/oauth-standin.ts";

const STANDIN_TOKEN = "gho_standin_fake_token_0000000001";
const RENEWED_TOKEN = "gho_standin_fake_token_0000000002";

interface FakeStandinIo extends StandinIo {
  printed: string[];
  failed: string[];
  exits: number[];
  stop?: () => void;
}

function standinIo(argv: string[], env: Record<string, string | undefined> = {}, token: string | null = STANDIN_TOKEN): FakeStandinIo {
  const io: FakeStandinIo = {
    argv,
    env,
    printed: [],
    failed: [],
    exits: [],
    print: (line) => io.printed.push(line),
    fail: (line) => io.failed.push(line),
    ghToken: async () => token ?? undefined,
    onStop(handler) {
      io.stop = handler;
    },
    exit: (code) => io.exits.push(code),
  };
  return io;
}

async function stopStandin(io: FakeStandinIo): Promise<void> {
  if (!io.stop || io.exits.length > 0) return;
  io.stop();
  await waitFor(() => io.exits.length > 0, "the stand-in to stop");
}

/** Starts the stand-in with --setup in a disposable data folder on a free port. */
async function setUpStandin(t: TestContext, extra: string[] = [], avoid?: number): Promise<{ io: FakeStandinIo; port: number; dataDir: string }> {
  const data = await testDataDir();
  t.after(() => data.remove());
  const { port, value: io } = await onFreePort(async (p) => {
    if (p === avoid) throw Object.assign(new Error("reserved"), { code: "EADDRINUSE" });
    const io = standinIo(["--setup", "--port", String(p), "--data-dir", data.dir, ...extra]);
    await runStandin(io);
    if (io.exits.length > 0) throw Object.assign(new Error(io.failed.join(" ")), { code: /in use/.test(io.failed.join(" ")) ? "EADDRINUSE" : "EOTHER" });
    return io;
  });
  t.after(() => stopStandin(io));
  return { io, port, dataDir: data.dir };
}

test("stand-in settings: defaults, arguments over the environment, and one line naming a bad setting", () => {
  const defaults = standinSettings([], {});
  assert.deepEqual(defaults, {
    host: "127.0.0.1",
    port: 4101,
    clientId: "archon-lite-standin",
    clientSecretFile: resolve("data", "github-client-secret"),
    redirectUri: DEFAULT_REDIRECT_URI,
    tokenFile: resolve("data", "standin-token"),
    setup: false,
  });
  assert.equal(DEFAULT_REDIRECT_URI, "http://127.0.0.1:4100/auth/github/callback");
  // Ubuntu (M-13): all from the environment.
  const ubuntu = standinSettings([], {
    STANDIN_HOST: "192.168.1.55",
    STANDIN_PORT: "4144",
    STANDIN_CLIENT_ID: "c1-client",
    STANDIN_CLIENT_SECRET_FILE: "/home/x/arena/c1/data/github-client-secret",
    STANDIN_REDIRECT_URI: "https://192.168.1.55:4143/auth/github/callback",
    STANDIN_TOKEN_FILE: "/home/x/arena/c1/data/standin-token",
  });
  assert.deepEqual(
    [ubuntu.host, ubuntu.port, ubuntu.clientId, ubuntu.redirectUri, ubuntu.tokenFile, ubuntu.clientSecretFile],
    ["192.168.1.55", 4144, "c1-client", "https://192.168.1.55:4143/auth/github/callback", resolve("/home/x/arena/c1/data/standin-token"), resolve("/home/x/arena/c1/data/github-client-secret")],
  );
  const argued = standinSettings(["--host", "127.0.0.2", "--port", "4150", "--data-dir", "elsewhere", "--setup"], { STANDIN_HOST: "192.168.1.55", ARCHON_DATA_DIR: "ignored" });
  assert.deepEqual([argued.host, argued.port, argued.tokenFile, argued.setup], ["127.0.0.2", 4150, resolve("elsewhere", "standin-token"), true]);
  assert.equal(standinSettings([], { ARCHON_DATA_DIR: "d" }).clientSecretFile, resolve("d", "github-client-secret"));

  const refusals: Array<[string[], RegExp]> = [
    [["--host", "0.0.0.0"], /STANDIN_HOST \(--host\)/],
    [["--host", "localhost"], /STANDIN_HOST \(--host\)/],
    [["--port", "4200"], /STANDIN_PORT \(--port\) must be a port from 4100 to 4199/],
    [["--port", "80"], /STANDIN_PORT/],
    [["--port", "4190"], /STANDIN_PORT \(--port\) 4190 is one browsers and fetch\(\) refuse/],
    [["--client-id", "has space"], /STANDIN_CLIENT_ID/],
    [["--redirect-uri", "http://127.0.0.1:4100/elsewhere"], /STANDIN_REDIRECT_URI/],
    [["--redirect-uri", "ftp://127.0.0.1:4100/auth/github/callback"], /STANDIN_REDIRECT_URI/],
    [["--redirect-uri", "http://127.0.0.1:4100/auth/github/callback?x=1"], /STANDIN_REDIRECT_URI/],
    [["--nope"], /unknown argument/],
  ];
  for (const [argv, message] of refusals) {
    assert.throws(() => standinSettings(argv, {}), (error: unknown) => error instanceof StandinProblem && message.test(error.message), argv.join(" "));
  }
});

test("port 4190 is on fetch()'s bad-port list, so neither test servers nor the stand-in use it", async () => {
  await assert.rejects(fetch("http://127.0.0.1:4190/"), (error: unknown) => error instanceof TypeError && /bad port/.test(String((error as { cause?: unknown }).cause)));
  const tried: number[] = [];
  await assert.rejects(
    onFreePort(async (port) => {
      tried.push(port);
      throw Object.assign(new Error("busy"), { code: "EADDRINUSE" });
    }),
    /no free port/,
  );
  assert.equal(tried.length, 100 - 10 - 1, "4100–4199 without 4110–4119 and 4190");
  assert.ok(!tried.includes(4190));
});

test("--setup writes the token from gh and a client secret (0600), serves the authorize page and token endpoint only, and never prints either", async (t) => {
  const { io, port, dataDir } = await setUpStandin(t);
  const tokenFile = join(dataDir, "standin-token");
  const secretFile = join(dataDir, "github-client-secret");
  assert.equal(await readFile(tokenFile, "utf8"), `${STANDIN_TOKEN}\n`);
  const secret = (await readFile(secretFile, "utf8")).trim();
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
  if (process.platform !== "win32") {
    assert.equal((await stat(tokenFile)).mode & 0o777, 0o600);
    assert.equal((await stat(secretFile)).mode & 0o777, 0o600);
  }
  assert.deepEqual(io.printed, [
    `OAuth stand-in at http://127.0.0.1:${port} for ${DEFAULT_REDIRECT_URI} (Ctrl+C to stop)`,
    "For npm start in another terminal, set:",
    "  ARCHON_GITHUB_CLIENT_ID=archon-lite-standin",
    `  ARCHON_GITHUB_CLIENT_SECRET_FILE=${secretFile}`,
    `  ARCHON_GITHUB_OAUTH_URL=http://127.0.0.1:${port}`,
    "  ARCHON_OWNER_GITHUB_ID=<the number `gh api user --jq .id` prints>",
  ]);
  assert.deepEqual(io.failed, []);
  const everything = io.printed.join("\n");
  assert.ok(!everything.includes(STANDIN_TOKEN) && !everything.includes(secret), "neither the token nor the secret is printed");

  const authorize = await request(port, {
    path: `/login/oauth/authorize?client_id=archon-lite-standin&redirect_uri=${encodeURIComponent(DEFAULT_REDIRECT_URI)}&state=s1&code_challenge=c&code_challenge_method=S256`,
  });
  assert.equal(authorize.status, 200);
  assert.match(authorize.body, /<button type="submit">Authorize \(stand-in\)<\/button>/);
  const wrongClient = await request(port, { path: `/login/oauth/authorize?client_id=other&redirect_uri=${encodeURIComponent(DEFAULT_REDIRECT_URI)}&code_challenge=c&code_challenge_method=S256` });
  assert.equal(wrongClient.status, 400);
  const wrongRedirect = await request(port, { path: "/login/oauth/authorize?client_id=archon-lite-standin&redirect_uri=http%3A%2F%2Fevil.example%2Fauth%2Fgithub%2Fcallback&code_challenge=c&code_challenge_method=S256" });
  assert.equal(wrongRedirect.status, 400);
  assert.equal((await request(port, { path: "/user", headers: { Authorization: `Bearer ${STANDIN_TOKEN}` } })).status, 404, "no GET /user");

  // A second --setup refreshes the token and keeps the client secret.
  await stopStandin(io);
  await assertPortReleased(port);
  const again = standinIo(["--setup", "--port", String(port), "--data-dir", dataDir], {}, RENEWED_TOKEN);
  await runStandin(again);
  t.after(() => stopStandin(again));
  assert.deepEqual(again.failed, []);
  assert.equal(await readFile(tokenFile, "utf8"), `${RENEWED_TOKEN}\n`);
  assert.equal((await readFile(secretFile, "utf8")).trim(), secret);
  await stopStandin(again);
  await assertPortReleased(port);
});

test("the stand-in refuses to start without a token or on a wildcard or busy address, in one line without a secret", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const tokenFile = join(data.dir, "standin-token");
  const secretFile = join(data.dir, "github-client-secret");
  await writeFile(secretFile, "client-secret-value\n");
  const base = ["--port", String(port), "--data-dir", data.dir];

  const noToken = standinIo(base);
  t.after(() => stopStandin(noToken));
  await runStandin(noToken);
  assert.deepEqual(noToken.exits, [1]);
  assert.deepEqual(noToken.failed, [`oauth-standin: the token file ${tokenFile} is missing or does not hold one token line. Write it from \`gh auth token\` (or run with --setup).`]);

  const noGh = standinIo(["--setup", ...base], {}, null);
  t.after(() => stopStandin(noGh));
  await runStandin(noGh);
  assert.deepEqual(noGh.failed, ["oauth-standin: `gh auth token` gave no token. Run `gh auth login` first."]);

  await writeFile(tokenFile, "two\nlines\n");
  const badToken = standinIo(base);
  t.after(() => stopStandin(badToken));
  await runStandin(badToken);
  assert.deepEqual(badToken.exits, [1]);

  await writeFile(tokenFile, `${STANDIN_TOKEN}\n`);
  const wildcard = standinIo([...base, "--host", "0.0.0.0"]);
  t.after(() => stopStandin(wildcard));
  await runStandin(wildcard);
  assert.deepEqual(wildcard.failed, ["oauth-standin: STANDIN_HOST (--host) must be an IPv4 address of this machine other than 0.0.0.0."]);

  const busy = await occupiedPort();
  try {
    const taken = standinIo(["--port", String(busy.port), "--data-dir", data.dir]);
    await runStandin(taken);
    assert.deepEqual(taken.failed, [`oauth-standin: 127.0.0.1:${busy.port} is already in use.`]);
    assert.deepEqual(taken.exits, [1]);
  } finally {
    await busy.release();
  }
  for (const io of [noToken, noGh, badToken, wildcard]) {
    const all = io.failed.join("\n");
    assert.ok(!all.includes(STANDIN_TOKEN) && !all.includes("client-secret-value"));
  }
  await assertPortReleased(port);
});

test("Flow 1 through the stand-in: the app signs the owner in with the token file's token, asks GET /user of the API, and chats on that token", async (t) => {
  const appPort = await freePort();
  const redirect = `http://127.0.0.1:${appPort}/auth/github/callback`;
  const { io: standin, port: standinPort, dataDir } = await setUpStandin(t, ["--redirect-uri", redirect], appPort);
  // GitHub's API: it knows the stand-in's token as the owner's (the stand-in serves no /user).
  const api = await onFreePort((port) =>
    startFakeGitHub({ port, clientId: "unused", clientSecret: "unused", redirectUri: "http://127.0.0.1/unused", users: [{ ...OWNER, token: STANDIN_TOKEN }, STRANGER] }),
  );
  t.after(() => api.value.close());
  const appData = await testDataDir();
  t.after(() => appData.remove());
  const logs: string[] = [];
  const app = fakeIo({
    ARCHON_PORT: String(appPort),
    ARCHON_DATA_DIR: appData.dir,
    ARCHON_GITHUB_CLIENT_ID: "archon-lite-standin",
    ARCHON_GITHUB_CLIENT_SECRET_FILE: join(dataDir, "github-client-secret"),
    ARCHON_GITHUB_OAUTH_URL: `http://127.0.0.1:${standinPort}`,
    ARCHON_GITHUB_API_URL: api.value.url,
  });
  t.after(() => stopCli(app));
  await runCli(app);
  assert.deepEqual(app.failed, []);
  const standinGitHub = { port: standinPort, url: `http://127.0.0.1:${standinPort}` };
  const signIn = await signInFlow(appPort, { ...api.value, ...standinGitHub }, {});
  assert.equal(signIn.callback.status, 303, "the owner is admitted");
  assert.ok(signIn.cookie);
  assert.deepEqual(api.value.requests, [{ method: "GET", path: "/user" }], "the API is asked who signed in, and nothing is written");
  const Cookie = sessionCookieHeader(signIn.cookie);

  const created = await request(appPort, { path: "/sessions", form: { prompt: "hello" }, headers: { Cookie } });
  assert.equal(created.status, 303);
  const sdk = app.agents[0]?.sdk;
  await waitFor(() => (sdk?.sent.length ?? 0) === 1, "the first turn");
  assert.equal(sdk?.clients.length, 1);
  assert.equal(sdk?.clients[0]?.gitHubToken, STANDIN_TOKEN, "the turn runs on the token the stand-in handed out");
  assert.equal(sdk?.clients[0]?.copilotHome, join(appData.dir, "copilot", "users", String(OWNER.id)));

  // A stranger's token (here: a wrong client secret) gets nothing from the token endpoint.
  const refused = await request(standinPort, { path: "/login/oauth/access_token", form: { client_id: "archon-lite-standin", client_secret: "wrong", code: "x" } });
  assert.equal(refused.status, 401);
  for (const line of [...app.printed, ...app.failed, ...standin.printed, ...standin.failed]) assert.ok(!line.includes(STANDIN_TOKEN));
  await stopCli(app);
  await stopStandin(standin);
  await assertPortReleased(appPort);
  await assertPortReleased(standinPort);
});
