// Child process for the abrupt-termination check (Flow 3): the real server and adapter over
// a scripted SDK in a test data folder, saving partial replies every 300 ms, with the owner
// signed in through its own fake GitHub. The prompt "crash" streams "first " and "second", then
// never finishes; the parent kills this process.
// Usage: node test/support/crash-server.ts <data folder>   (prints "<URL> <session cookie>" when ready)
import { mkdir } from "node:fs/promises";
import { createCopilotAgent } from "../../src/agent/copilot.ts";
import { agentFolders } from "../../src/main.ts";
import { assertTestFolder } from "./isolation.ts";
import { createScriptedSdk, sdkScript } from "./scripted-sdk.ts";
import { onFreePort } from "./server-fixture.ts";
import { signInFlow, startGitHub, startTestServer } from "./sign-in.ts";

const CRASH_CHECKPOINT_MS = 300;

const dataDir = process.argv[2] ?? "";
assertTestFolder(dataDir);
const folders = agentFolders(dataDir);
await mkdir(folders.copilotHome, { recursive: true });
await mkdir(folders.workingDirectory, { recursive: true });
const never = new Promise<void>(() => {});
const sdk = createScriptedSdk(
  sdkScript({ reply: (prompt) => (prompt === "crash" ? { deltas: ["first ", "second"], delayMs: 50, hold: never } : { deltas: [`Reply to: ${prompt}`] }) }),
);
const agent = createCopilotAgent({ ...folders, createClient: sdk.createClient });
const github = await startGitHub();
const { port, value: server } = await onFreePort((p) =>
  startTestServer({ port: p, agent, dataDir, github, log: (line) => console.error(line), checkpointMs: CRASH_CHECKPOINT_MS }),
);
const { cookie } = await signInFlow(port, github);
process.stdout.write(`${server.url} ${cookie ?? "none"}\n`);
// Keep running until killed (the never-settling turn holds no timer of its own).
setInterval(() => {}, 60_000);
