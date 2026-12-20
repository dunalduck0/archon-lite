// C-11 OAuth stand-in: `npm run standin` on Windows (127.0.0.1:4101) and, from M-13, the
// `c1-oauth-standin` unit on Ubuntu. It runs the fake GitHub in token-file mode: an authorize
// page with one Authorize (stand-in) button and a token endpoint that check the client, the
// client secret, the redirect URI and PKCE, return `state` unchanged and hand out the real token
// in the token file. It serves no GET /user, so Archon-Lite asks the real GitHub API who signed
// in. Plain HTTP, bound to one IPv4 address (never 0.0.0.0) and a port in 4100–4199. It never
// prints or logs the token or the client secret.
//
// Settings, from arguments or else the environment:
//   --host / STANDIN_HOST                              default 127.0.0.1
//   --port / STANDIN_PORT                              default 4101
//   --client-id / STANDIN_CLIENT_ID                    default archon-lite-standin
//   --client-secret-file / STANDIN_CLIENT_SECRET_FILE  default <data>/github-client-secret
//   --redirect-uri / STANDIN_REDIRECT_URI              default http://127.0.0.1:4100/auth/github/callback
//   --token-file / STANDIN_TOKEN_FILE                  default <data>/standin-token
//   --data-dir / ARCHON_DATA_DIR                       default ./data
//   --setup   first write the token file from `gh auth token` and create a missing client
//             secret file (both 0600, replaced atomically): the Windows `npm run standin`.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { readTokenFile, startFakeGitHub } from "../support/fake-github.ts";
import type { FakeGitHub } from "../support/fake-github.ts";

export const DEFAULT_STANDIN_PORT = 4101;
export const DEFAULT_STANDIN_CLIENT_ID = "archon-lite-standin";
export const DEFAULT_REDIRECT_URI = "http://127.0.0.1:4100/auth/github/callback";

export interface StandinSettings {
  host: string;
  port: number;
  clientId: string;
  clientSecretFile: string;
  redirectUri: string;
  tokenFile: string;
  setup: boolean;
}

export interface StandinIo {
  argv: string[];
  env: Record<string, string | undefined>;
  print(line: string): void;
  fail(line: string): void;
  /** The token `gh auth token` prints, or undefined; never printed. */
  ghToken(): Promise<string | undefined>;
  onStop(handler: () => void): void;
  exit(code: number): void;
}

export class StandinProblem extends Error {}

const PORT_MIN = 4100;
const PORT_MAX = 4199;
/** On the Fetch standard's bad-port list (sieve): browsers would not open the authorize page there. */
const FETCH_BAD_PORT = 4190;

/** The settings from arguments, else the environment, else the defaults. Throws a StandinProblem naming the setting. */
export function standinSettings(argv: string[], env: Record<string, string | undefined>): StandinSettings {
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        host: { type: "string" },
        port: { type: "string" },
        "client-id": { type: "string" },
        "client-secret-file": { type: "string" },
        "redirect-uri": { type: "string" },
        "token-file": { type: "string" },
        "data-dir": { type: "string" },
        setup: { type: "boolean" },
      },
    }));
  } catch {
    throw new StandinProblem("oauth-standin: unknown argument. Use --host, --port, --client-id, --client-secret-file, --redirect-uri, --token-file, --data-dir or --setup.");
  }
  const pick = (name: string, variable: string): string | undefined => {
    const value = values[name];
    if (typeof value === "string") return value;
    return env[variable] || undefined;
  };
  const host = pick("host", "STANDIN_HOST") ?? "127.0.0.1";
  if (!isIPv4(host) || host === "0.0.0.0") throw new StandinProblem("oauth-standin: STANDIN_HOST (--host) must be an IPv4 address of this machine other than 0.0.0.0.");
  const portText = pick("port", "STANDIN_PORT") ?? String(DEFAULT_STANDIN_PORT);
  const port = /^\d{4}$/.test(portText) ? Number(portText) : NaN;
  if (!(port >= PORT_MIN && port <= PORT_MAX)) throw new StandinProblem(`oauth-standin: STANDIN_PORT (--port) must be a port from ${PORT_MIN} to ${PORT_MAX}.`);
  if (port === FETCH_BAD_PORT) throw new StandinProblem(`oauth-standin: STANDIN_PORT (--port) ${FETCH_BAD_PORT} is one browsers and fetch() refuse; choose another.`);
  const clientId = pick("client-id", "STANDIN_CLIENT_ID") ?? DEFAULT_STANDIN_CLIENT_ID;
  if (!/^[\x21-\x7e]{1,256}$/.test(clientId)) throw new StandinProblem("oauth-standin: STANDIN_CLIENT_ID (--client-id) must be printable ASCII without spaces.");
  const redirectUri = pick("redirect-uri", "STANDIN_REDIRECT_URI") ?? DEFAULT_REDIRECT_URI;
  let redirect: URL | undefined;
  try {
    redirect = new URL(redirectUri);
  } catch {
    redirect = undefined;
  }
  const callback = redirect !== undefined && (redirect.protocol === "http:" || redirect.protocol === "https:") && redirect.pathname === "/auth/github/callback";
  if (!callback || redirect?.username || redirect?.password || redirectUri.includes("?") || redirectUri.includes("#")) {
    throw new StandinProblem("oauth-standin: STANDIN_REDIRECT_URI (--redirect-uri) must be Archon-Lite's http(s)://<host>:<port>/auth/github/callback.");
  }
  const dataDir = resolve(pick("data-dir", "ARCHON_DATA_DIR") ?? "data");
  return {
    host,
    port,
    clientId,
    clientSecretFile: resolve(pick("client-secret-file", "STANDIN_CLIENT_SECRET_FILE") ?? join(dataDir, "github-client-secret")),
    redirectUri,
    tokenFile: resolve(pick("token-file", "STANDIN_TOKEN_FILE") ?? join(dataDir, "standin-token")),
    setup: values.setup === true,
  };
}

/** Replaces `path` with `text` through a new 0600 file beside it. */
async function writePrivate(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${randomBytes(6).toString("hex")}`;
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** A Node error code such as ENOENT, or "error"; never the message. */
function code(error: unknown): string {
  const value = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "error";
  return /^[A-Z0-9_]{1,32}$/.test(value) ? value : "error";
}

/** --setup: the token file from `gh auth token` (every time) and the client secret file (once). */
async function setUp(settings: StandinSettings, io: StandinIo): Promise<void> {
  const token = await io.ghToken();
  if (token === undefined) throw new StandinProblem("oauth-standin: `gh auth token` gave no token. Run `gh auth login` first.");
  try {
    await writePrivate(settings.tokenFile, `${token}\n`);
  } catch (error) {
    throw new StandinProblem(`oauth-standin: could not write the token file ${settings.tokenFile} (${code(error)}).`);
  }
  try {
    await readFile(settings.clientSecretFile);
    return;
  } catch (error) {
    if (code(error) !== "ENOENT") throw new StandinProblem(`oauth-standin: could not read the client secret file ${settings.clientSecretFile} (${code(error)}).`);
  }
  try {
    await writePrivate(settings.clientSecretFile, `${randomBytes(32).toString("base64url")}\n`);
  } catch (error) {
    throw new StandinProblem(`oauth-standin: could not write the client secret file ${settings.clientSecretFile} (${code(error)}).`);
  }
}

/** The client secret: one line in its file. */
async function clientSecretOf(file: string): Promise<string> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    throw new StandinProblem(`oauth-standin: could not read the client secret file ${file} (${code(error)}).`);
  }
  const secret = text.replace(/\r?\n$/, "");
  if (secret === "" || /[\r\n]/.test(secret)) throw new StandinProblem(`oauth-standin: the client secret file ${file} must hold one line.`);
  return secret;
}

function listenProblem(error: unknown, host: string, port: number): string {
  const why = code(error) === "EADDRINUSE" ? "is already in use" : code(error) === "EADDRNOTAVAIL" ? "is not an address of this machine" : `could not be used (${code(error)})`;
  return `oauth-standin: ${host}:${port} ${why}.`;
}

/** Runs the stand-in until stopped; a problem is one line and exit code 1. */
export async function runStandin(io: StandinIo): Promise<void> {
  let settings: StandinSettings;
  let clientSecret: string;
  try {
    settings = standinSettings(io.argv, io.env);
    if (settings.setup) await setUp(settings, io);
    if ((await readTokenFile(settings.tokenFile)) === undefined) {
      throw new StandinProblem(`oauth-standin: the token file ${settings.tokenFile} is missing or does not hold one token line. Write it from \`gh auth token\` (or run with --setup).`);
    }
    clientSecret = await clientSecretOf(settings.clientSecretFile);
  } catch (error) {
    io.fail(error instanceof StandinProblem ? error.message : "oauth-standin: could not prepare the settings.");
    return io.exit(1);
  }
  let standin: FakeGitHub;
  try {
    standin = await startFakeGitHub({
      host: settings.host,
      port: settings.port,
      clientId: settings.clientId,
      clientSecret,
      redirectUri: settings.redirectUri,
      tokenFile: settings.tokenFile,
    });
  } catch (error) {
    io.fail(listenProblem(error, settings.host, settings.port));
    return io.exit(1);
  }
  io.print(`OAuth stand-in at ${standin.url} for ${settings.redirectUri} (Ctrl+C to stop)`);
  if (settings.setup) {
    io.print("For npm start in another terminal, set:");
    io.print(`  ARCHON_GITHUB_CLIENT_ID=${settings.clientId}`);
    io.print(`  ARCHON_GITHUB_CLIENT_SECRET_FILE=${settings.clientSecretFile}`);
    io.print(`  ARCHON_GITHUB_OAUTH_URL=${standin.url}`);
    io.print("  ARCHON_OWNER_GITHUB_ID=<the number `gh api user --jq .id` prints>");
  }
  io.onStop(() => {
    standin.close().then(
      () => io.exit(0),
      () => io.exit(1),
    );
  });
}

/** `gh auth token`, in memory only; its output is never printed. */
function ghToken(): Promise<string | undefined> {
  return new Promise((done) => {
    execFile("gh", ["auth", "token"], { timeout: 30_000, windowsHide: true }, (error, stdout) => {
      const token = String(stdout).trim();
      done(!error && /^[\x21-\x7e]{1,4096}$/.test(token) ? token : undefined);
    });
  });
}

if (import.meta.main) {
  await runStandin({
    argv: process.argv.slice(2),
    env: process.env,
    print: (line) => console.log(line),
    fail: (line) => console.error(line),
    ghToken,
    onStop(handler) {
      process.once("SIGINT", handler);
      process.once("SIGTERM", handler);
    },
    exit(exitCode) {
      process.exitCode = exitCode;
      setTimeout(() => process.exit(exitCode), 3000).unref();
    },
  });
}
