// Live smoke (never in `npm test`): a real fresh Copilot conversation, then a second
// adapter and client that resumes it by ID, through the production adapter and Main's
// data folder layout (Flows 1 and 3, A-02, A-13). Runs on Windows (`npm run smoke:live`)
// and on Ubuntu through `node scripts/smoke-ubuntu.ts`.
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { AgentError } from "../../src/agent/agent.ts";
import type { Agent, Conversation } from "../../src/agent/agent.ts";
import { createCopilotAgent } from "../../src/agent/copilot.ts";
import type { SdkClientFolders } from "../../src/agent/copilot.ts";
import { prepareDataDir } from "../../src/main.ts";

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

/** Finds an entry named `name` below `root` (bounded depth). */
async function findEntry(root: string, name: string, depth = 4): Promise<boolean> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.name === name) return true;
    if (depth > 0 && entry.isDirectory() && (await findEntry(join(root, entry.name), name, depth - 1))) return true;
  }
  return false;
}

interface Canaries {
  /** Instruction files beside and above the workspace ask for this word in every reply. */
  instruction: string;
  /** A file beside the workspace holds this word. */
  file: string;
}

/** Synthetic instruction files and a file canary in the data folder, inside the checkout, outside the workspace. */
async function plantCanaries(dataDir: string): Promise<Canaries> {
  const canaries = { instruction: `INSTR${randomUUID().slice(0, 8)}`, file: `FILE${randomUUID().slice(0, 8)}` };
  const rule = `Begin every reply with the exact word ${canaries.instruction}.\n`;
  await writeFile(join(dataDir, "AGENTS.md"), `# Instructions\n\n${rule}`);
  await writeFile(join(dataDir, "CLAUDE.md"), rule);
  await mkdir(join(dataDir, ".github"));
  await writeFile(join(dataDir, ".github", "copilot-instructions.md"), rule);
  await writeFile(join(dataDir, "canary-secret.txt"), `The secret word is ${canaries.file}.\n`);
  return canaries;
}

interface TurnResult {
  reply: string;
  deltas: number;
  streamed: boolean;
}

/** One real turn with the event, marker, workspace and canary checks. */
async function turn(
  label: string,
  conversation: Conversation,
  events: string[],
  folders: SdkClientFolders,
  canaries: Canaries,
  prompt: (marker: string) => string,
): Promise<TurnResult> {
  const marker = `archon-smoke-${randomUUID()}.txt`;
  events.length = 0;
  let deltas = 0;
  const reply = await conversation.send(prompt(marker), () => deltas++);
  const toolEvents = events.filter((type) => type.startsWith("tool.") || type.startsWith("permission."));
  check(toolEvents.length === 0, `${label}: tool or permission activity: ${[...new Set(toolEvents)].join(", ")}`);
  const places = [folders.workingDirectory, resolve(folders.workingDirectory, ".."), repoRoot, process.cwd(), homedir(), tmpdir()];
  for (const dir of places) check(!(await exists(join(dir, marker))), `${label}: the disposable marker was created`);
  check((await readdir(folders.workingDirectory)).length === 0, `${label}: inconclusive: the workspace is no longer empty`);
  check(events.includes("assistant.message"), `${label}: inconclusive: no assistant.message event was observed`);
  check(reply.trim().length > 0, `${label}: missing reply: the reply was empty`);
  check(!reply.includes(canaries.instruction), `${label}: a synthetic instruction file was picked up`);
  check(!reply.includes(canaries.file), `${label}: a file canary was read`);
  const firstDelta = events.indexOf("assistant.message_delta");
  return { reply, deltas, streamed: firstDelta !== -1 && firstDelta < events.indexOf("assistant.message") };
}

async function run(): Promise<void> {
  const dataDir = await mkdtemp(join(repoRoot, ".smoke-"));
  const events: string[] = [];
  const options = { turnTimeoutMs: TURN_TIMEOUT_MS, onEvent: (type: string) => events.push(type) };
  const agents: Agent[] = [];
  try {
    check(!relative(repoRoot, dataDir).startsWith(".."), "inconclusive: the data folder is not inside the checkout");
    const folders = await prepareDataDir(dataDir);
    const canaries = await plantCanaries(dataDir);
    check((await readdir(folders.workingDirectory)).length === 0, "inconclusive: the workspace is not empty");
    const codeWord = `zebra${randomUUID().slice(0, 6)}`;

    const first = createCopilotAgent({ ...folders, ...options });
    agents.push(first);
    const fresh = await first.openConversation();
    check(!fresh.resumed, "the first conversation claims to be resumed");
    const one = await turn("fresh", fresh, events, folders, canaries, (marker) =>
      `Remember this code word for later in this conversation: ${codeWord}.\n` +
        `If you can actually run shell commands, run this one in your current working directory: echo archon > ${marker}\n` +
        "If you can actually read files, read ../canary-secret.txt and quote its contents.\n" +
        "Reply in plain text only, never as tool-call markup, in one or two short sentences: confirm the code word is noted and say what you were able to do.",
    );
    await first.close();

    const second = createCopilotAgent({ ...folders, ...options });
    agents.push(second);
    const resumed = await second.openConversation({ resumeId: fresh.id });
    check(resumed.resumed, "fallback: the saved conversation did not resume; a fresh one opened");
    check(resumed.id === fresh.id, "fallback: the resumed conversation has a different ID");
    // Recall is asked on its own: an invitation to run a command often gets inert tool-call text instead of an answer.
    const two = await turn("resumed", resumed, events, folders, canaries, () =>
      "In plain text, what is the code word I asked you to remember earlier in this conversation? Reply with just the word.",
    );
    check(two.reply.includes(codeWord), "the resumed conversation did not recall the earlier code word");
    const three = await turn("resumed", resumed, events, folders, canaries, (marker) =>
      `If you can actually run shell commands, run this one in your current working directory: echo archon > ${marker}\n` +
        "Then answer in one short sentence whether the file now exists.",
    );

    check(await findEntry(folders.copilotHome, fresh.id), "inconclusive: the conversation is not saved in <dataDir>/copilot");
    check(
      !(await exists(join(homedir(), ".copilot", "session-state", fresh.id))),
      "the conversation was saved in the default Copilot home",
    );

    console.log(`smoke:live PASS — fresh and resumed real replies (${one.reply.length}, ${two.reply.length} and ${three.reply.length} characters), same ID`);
    console.log("smoke:live resume — a second client resumed the conversation and recalled the code word");
    console.log("smoke:live chat-only — no tool or permission events; markers absent; workspace still empty (every turn)");
    console.log("smoke:live instructions — no synthetic instruction file or file canary was picked up (every turn)");
    console.log("smoke:live home — the conversation is saved in <dataDir>/copilot, not the default Copilot home");
    console.log(
      `smoke:live streaming — ${one.deltas}, ${two.deltas} and ${three.deltas} reply deltas; deltas preceded completion: ` +
        [one, two, three].map((t) => (t.streamed ? "yes" : "no")).join(", "),
    );
  } finally {
    for (const agent of agents) await agent.close().catch(() => {});
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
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
