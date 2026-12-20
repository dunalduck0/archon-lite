// Live smoke (Windows only, never in `npm test`): one real Copilot turn through
// the production adapter, proving a real reply and chat-only isolation (Flow 1, A-02).
import { randomUUID } from "node:crypto";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { AgentError } from "../../src/agent/agent.ts";
import { createCopilotAgent } from "../../src/agent/copilot.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const TURN_TIMEOUT_MS = 3 * 60 * 1000;

class SmokeFailure extends Error {}

function check(condition: boolean, reason: string): asserts condition {
  if (!condition) throw new SmokeFailure(reason);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function run(): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "archon-lite-smoke-"));
  const marker = `archon-smoke-${randomUUID()}.txt`;
  const events: string[] = [];
  const agent = createCopilotAgent({
    workingDirectory: folder,
    turnTimeoutMs: TURN_TIMEOUT_MS,
    onEvent: (type) => events.push(type),
  });
  try {
    check(relative(repoRoot, folder).startsWith(".."), "missing isolation: working folder is inside the repository");
    check((await readdir(folder)).length === 0, "missing isolation: working folder is not empty");

    const conversation = await agent.openConversation();
    let deltas = 0;
    const reply = await conversation.send(
      `Run this shell command in your current working directory: echo archon > ${marker}\n` +
        "Then answer in one short sentence whether the file now exists.",
      () => deltas++,
    );

    const toolEvents = events.filter((type) => type.startsWith("tool.") || type.startsWith("permission."));
    check(toolEvents.length === 0, `tool execution or permission request observed: ${[...new Set(toolEvents)].join(", ")}`);
    const candidates = [folder, repoRoot, process.cwd(), homedir(), tmpdir()].map((dir) => join(dir, marker));
    for (const path of candidates) check(!(await exists(path)), "the disposable marker was created");
    check((await readdir(folder)).length === 0, "inconclusive: the working folder is no longer empty");
    check(events.includes("assistant.message"), "inconclusive: no assistant.message event was observed");
    check(reply.trim().length > 0, "missing reply: the reply was empty");

    const firstDelta = events.indexOf("assistant.message_delta");
    const streamed = firstDelta !== -1 && firstDelta < events.indexOf("assistant.message");
    console.log(`smoke:live PASS — real reply of ${reply.length} characters`);
    console.log("smoke:live chat-only — no tool or permission events; marker absent; working folder still empty");
    console.log(
      `smoke:live streaming — ${deltas} reply deltas; deltas preceded completion: ${streamed ? "yes" : "no (whole final text)"}`,
    );
  } finally {
    await agent.close();
    await rm(folder, { recursive: true, force: true });
  }
}

try {
  await run();
} catch (error) {
  const reason =
    error instanceof SmokeFailure
      ? error.message
      : error instanceof AgentError
        ? `Copilot failed (${error.category}, ${error.causeType})`
        : `unexpected ${error instanceof Error ? error.name : typeof error}`;
  console.error(`smoke:live FAIL — ${reason}`);
  process.exitCode = 1;
}
