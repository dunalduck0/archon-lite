// Child process for the abrupt-termination check (Flow 3): the real server and adapter over
// a scripted SDK in a test data folder, saving partial replies every 300 ms. The prompt
// "crash" streams "first " and "second", then never finishes; the parent kills this process.
// Usage: node test/support/crash-server.ts <data folder>   (prints the URL when ready)
import { mkdir } from "node:fs/promises";
import { createCopilotAgent } from "../../src/agent/copilot.ts";
import { agentFolders, startServer } from "../../src/main.ts";
import { assertTestFolder } from "./isolation.ts";
import { createScriptedSdk, sdkScript } from "./scripted-sdk.ts";
import { onFreePort } from "./server-fixture.ts";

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
const { value: server } = await onFreePort((port) => startServer({ port, agent, dataDir, log: (line) => console.error(line), checkpointMs: CRASH_CHECKPOINT_MS }));
process.stdout.write(`${server.url}\n`);
// Keep running until killed (the never-settling turn holds no timer of its own).
setInterval(() => {}, 60_000);
