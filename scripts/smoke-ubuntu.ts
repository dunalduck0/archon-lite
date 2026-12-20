// Runs the live smoke (test/live/smoke.ts) on the Ubuntu host over SSH (M-03/M-06/M-13, A-13).
// The smoke runs a per-user SDK client on the host's `gh auth token` token, held in memory only
// (A-21), in its own data folder with disposable GitHub IDs: never the service's users or homes.
// Default: stages only the smoke inputs in a unique ~/arena/c1/c1-smoke-* folder, reuses the
// app's dependencies after checking the SDK version, runs the smoke with the SSH-discovered
// absolute Node, and always removes the staging folder.
// `--deployed`: runs `npm run smoke:live` in the deployed ~/arena/c1/app with the service's
// temp and cache settings (the smoke keeps its own data folder, never the service's).
// Independent of src/ (C-07): node: built-ins and scripts/ only.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { ARENA, bashCommand, Failure, QUICK_TIMEOUT_MS, remoteNode, ssh, SSH_HOST } from "./ubuntu.ts";

const APP_MODULES = `$HOME/${ARENA}/app/node_modules`;
const SDK = "@github/copilot-sdk";
const SMOKE_TIMEOUT_MS = 20 * 60 * 1000;

const repoRoot = resolve(import.meta.dirname, "..");

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value ? Reflect.get(value, key) : undefined;
}

/** The SDK version installed in the app on the host must match this checkout's. */
async function checkSdkVersion(): Promise<string> {
  const local: unknown = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  const wanted = field(field(local, "dependencies"), SDK);
  const found = await ssh(`cat "${APP_MODULES}/${SDK}/package.json"`, { timeoutMs: QUICK_TIMEOUT_MS });
  let version: unknown;
  try {
    version = field(JSON.parse(found.stdout), "version");
  } catch {
    version = undefined;
  }
  if (found.code !== 0 || typeof version !== "string") throw new Failure("the app's SDK was not found on the host");
  if (version !== wanted) throw new Failure(`the app's SDK is ${version}, this checkout needs ${String(wanted)}`);
  return version;
}

/** package.json, src/, the smoke and its in-memory store, as repository-relative paths with base64 contents. */
function payload(): string {
  const files: Record<string, string> = {};
  const add = (full: string) => {
    files[relative(repoRoot, full).split(sep).join("/")] = readFileSync(full).toString("base64");
  };
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) add(full);
    }
  };
  add(join(repoRoot, "package.json"));
  walk(join(repoRoot, "src"));
  add(join(repoRoot, "test", "live", "smoke.ts"));
  // The smoke's bad-token turn runs through Sessions on the test store (v0.4).
  add(join(repoRoot, "test", "support", "memory-store.ts"));
  add(join(repoRoot, "test", "support", "hostile.ts"));
  return JSON.stringify(files);
}

/** Writes the payload from stdin under the staging folder (argv[1]); refuses unexpected paths. */
const UNPACK = [
  'const fs = require("node:fs"), path = require("node:path");',
  'const root = process.argv[1]; let input = "";',
  'process.stdin.on("data", (c) => (input += c)).on("end", () => {',
  "  for (const [rel, data] of Object.entries(JSON.parse(input))) {",
  '    if (!/^[A-Za-z0-9._-]+(\\/[A-Za-z0-9._-]+)*$/.test(rel) || rel.split("/").includes("..")) throw new Error("bad path");',
  "    const file = path.join(root, rel);",
  "    fs.mkdirSync(path.dirname(file), { recursive: true });",
  '    fs.writeFileSync(file, Buffer.from(data, "base64"));',
  "  }",
  "});",
].join("\n");

/** The staged run: unique arena folder, temp and user cache inside it, unconditional cleanup. */
function remoteScript(node: string): string {
  return `
set -u
umask 077
NODE=${node}
mkdir -p "$HOME/arena/c1" || exit 70
S=$(mktemp -d "$HOME/arena/c1/c1-smoke-XXXXXX") || exit 70
trap 'rm -rf "$S"' EXIT
trap 'exit 130' HUP INT TERM
mkdir "$S/tmp" "$S/xdg-cache"
"$NODE" -e '${UNPACK}' "$S" || exit 71
ln -s "${APP_MODULES}" "$S/node_modules" || exit 72
touch "$S/stamp"
cd "$S" || exit 73
echo "smoke-ubuntu: staged in $S with Node $("$NODE" --version)"
TMPDIR="$S/tmp" XDG_CACHE_HOME="$S/xdg-cache" timeout 900 "$NODE" test/live/smoke.ts
code=$?
echo "smoke-ubuntu: user cache entries during the run: $(cd "$S/xdg-cache" && find . -mindepth 1 -maxdepth 2 | sort | tr '\\n' ' ')"
outside=$(find "$HOME" -xdev -path "$HOME/arena" -prune -o -newer "$S/stamp" -print 2>/dev/null | head -20 | tr '\\n' ' ')
echo "smoke-ubuntu: home entries changed outside the arena during the run (shared account, not attributed): \${outside:-none}"
exit $code
`.replace(/\r/g, "");
}

/** `--deployed`: the smoke in the deployed app with the service's temp, cache and npm settings. */
function deployedScript(node: string): string {
  return `
set -u
umask 077
NODE=${node}
A="$HOME/${ARENA}"
cd "$A/app" || exit 73
mkdir -p "$A/tmp" "$A/cache" "$A/npm-cache" || exit 70
echo "smoke-ubuntu: deployed release $(readlink "$A/app") with Node $("$NODE" --version)"
PATH="\${NODE%/*}:$PATH" TMPDIR="$A/tmp" XDG_CACHE_HOME="$A/cache" npm_config_cache="$A/npm-cache" \\
  npm_config_update_notifier=false timeout 900 "\${NODE%/*}/npm" run smoke:live
code=$?
left=$(ls -d "$A/app"/.smoke-* 2>/dev/null | wc -l)
echo "smoke-ubuntu: smoke data folders left in the release: $left"
if [ "$left" != 0 ]; then exit 74; fi
exit $code
`.replace(/\r/g, "");
}

async function run(deployed: boolean): Promise<void> {
  const node = await remoteNode();
  const sdk = await checkSdkVersion();
  console.log(`smoke-ubuntu: ${SSH_HOST} Node ${node}, app SDK ${sdk}${deployed ? ", deployed app" : ""}`);
  const result = await ssh(bashCommand(deployed ? deployedScript(node) : remoteScript(node)), {
    input: deployed ? "" : payload(),
    stream: true,
    timeoutMs: SMOKE_TIMEOUT_MS,
  });
  const left = await ssh(`ls -d "$HOME"/${ARENA}/c1-smoke-* 2>/dev/null | wc -l`, { timeoutMs: QUICK_TIMEOUT_MS });
  if (left.stdout.trim() !== "0") throw new Failure(`a staging folder was left in ~/${ARENA}`);
  if (result.code !== 0) throw new Failure(`the smoke failed on ${SSH_HOST} (exit ${String(result.code)})`);
}

const deployed = process.argv.includes("--deployed");
try {
  await run(deployed);
  console.log(`smoke-ubuntu PASS — ${deployed ? "deployed app, smoke data removed" : "staging removed"}`);
} catch (error) {
  const reason = error instanceof Failure ? error.message : `unexpected ${error instanceof Error ? error.name : typeof error}`;
  console.error(`smoke-ubuntu FAIL — ${reason}`);
  process.exitCode = 1;
}