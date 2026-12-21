import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const control = path.resolve(process.argv[2] ?? "");
const arena = path.resolve(process.env.HOME!, "arena/c3");
const root = path.resolve(process.env.C3_CAPTURE_ROOT ?? path.join(arena, "live"));
if (!root.startsWith(arena + path.sep)) throw new Error("Capture root must remain under ~/arena/c3/.");
if (path.dirname(control) !== root || !path.basename(control).startsWith("c3-capture-")) {
  throw new Error("Capture control must be a named c3 file under ~/arena/c3/live.");
}
let server: ChildProcess | undefined;
let generation = 0;
let busy = false;
let lastRequest = "";
const log = fs.openSync(path.join(root, "c3-capture-server.log"), "a", 0o600);
function launch() {
  server = spawn(process.execPath, ["src/index.ts"], {
    stdio: ["ignore", log, log],
    env: { ...process.env },
  });
  generation += 1;
  fs.writeFileSync(control + ".status", JSON.stringify({ generation, pid: server.pid, startedAt: new Date().toISOString() }));
  server.on("exit", (code, signal) => console.log(JSON.stringify({ serverExit: code, signal, generation })));
}
async function stop(signal: NodeJS.Signals) {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const child = server;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill(signal);
  await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 10_000))]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}
launch();
const timer = setInterval(async () => {
  if (busy || !fs.existsSync(control)) return;
  const request = fs.readFileSync(control, "utf8");
  if (request === lastRequest) return;
  lastRequest = request;
  const command: unknown = JSON.parse(request);
  if (typeof command !== "object" || command === null || !("action" in command) || command.action !== "restart") {
    throw new Error("Unsupported capture control request.");
  }
  busy = true;
  try { await stop("SIGKILL"); launch(); } finally { busy = false; }
}, 250);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    clearInterval(timer);
    void stop("SIGTERM").then(() => { fs.closeSync(log); process.exit(0); });
  });
}
