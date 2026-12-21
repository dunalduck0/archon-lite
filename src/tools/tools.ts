// C-13 Agent tools: `ask_author` for every session and the eight custom tools a repository
// session's agent may also call, with their arguments, caps and checks. Each call asks the
// execution's context first and runs only in that context's worktree (through Workspaces, A-26)
// or dev container (C-14); the model never names the author, repository or worktree. Calls in one
// session run one at a time; after `ask_author` every call in that execution only says to stop.
import { lstat, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { TOOL_FAILED, errorTypeName } from "../agent/agent.ts";
import type { AgentTool } from "../agent/agent.ts";
import type { DevContainer } from "../devcontainer/devcontainer.ts";
import type { Workspaces } from "../workspaces/workspaces.ts";

export const TOOL_REFUSED = "Tool refused.";
export const PATH_REFUSED = "Path refused.";
export const CONTAINER_UNAVAILABLE = "Dev container unavailable.";
export const CONTAINER_FAILED = "Dev container failed to start.";

/** The most text the model gets from one call; longer results keep their head and tail. */
export const RESULT_LIMIT = 32 * 1024;
export const LIST_LIMIT = 1000;
export const READ_LIMIT = 256 * 1024;
export const WRITE_LIMIT = 1024 * 1024;
export const DIFF_LIMIT = 32 * 1024;
export const MAX_TIMEOUT_SECONDS = 600;
/** Marks where the middle of a long result was left out. */
export const CUT_MARKER = "\n[… output truncated …]\n";
const SUMMARY_LIMIT = 80;
const COMMAND_LIMIT = 16 * 1024;
const MESSAGE_LIMIT = 4096;
const SAFE_CODE = /^[A-Za-z0-9_-]{1,32}$/;

export type ToolCallStatus = "ok" | "failed" | "refused";

/** The result of `ask_author`: the question reached the author. */
export const ASK_SENT = "Your question was sent to the author. End your reply now; their answer will come as the next message.";
/** Every call in an execution after its `ask_author`, a second one included. */
export const ASK_WAITING = "Waiting for the author's answer. End your reply now.";
/** The most of a question that reaches the author. */
export const QUESTION_BYTES = 4096;

/** What Sessions hands an execution's tools; undefined outside a turn or once its epoch has moved on. */
export interface ToolContext {
  /** The session's author. */
  authorId: number;
  /** Whose run this turn is; a call is refused unless it is the author's. */
  runAuthorId: number;
  /** The author's login, for commits; repository sessions only. */
  login?: string;
  /** The session's working copy; chat-only sessions have none and get only `ask_author`. */
  worktree?: string;
  /** The execution's abort signal: once aborted, calls are refused and run_command's container is killed. */
  signal?: AbortSignal;
  /** Records the execution's question; false once the execution can no longer ask (stopped or superseded). */
  ask(question: string): Promise<boolean>;
}

/** A repository turn's context: what the file, command and git tools run in. */
type RepositoryContext = ToolContext & { login: string; worktree: string };

/** A call's start and finish, for the transcript. */
export type ToolReport =
  | { phase: "started"; name: string; summary: string }
  | { phase: "finished"; name: string; summary: string; status: ToolCallStatus; output: string };

export interface Tools {
  /** The tools for one session's conversation, in C-04's shape. */
  forSession(sessionId: string, context: () => ToolContext | undefined, report: (event: ToolReport) => void): AgentTool[];
}

export interface ToolsOptions {
  workspaces: Workspaces;
  container: DevContainer;
  log?: (line: string) => void;
}

interface Outcome {
  status: ToolCallStatus;
  text: string;
}

const ok = (text: string): Outcome => ({ status: "ok", text });
const failed = (text: string): Outcome => ({ status: "failed", text });
const refused = (text: string): Outcome => ({ status: "refused", text });

/** Bad arguments from the model; the message is fixed text of ours. */
class BadArguments extends Error {}

function record(args: unknown): Record<string, unknown> {
  return typeof args === "object" && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
}

interface TextRule {
  nonEmpty?: boolean;
  limit?: number;
}

function required(args: unknown, key: string, rule: TextRule = {}): string {
  const value = record(args)[key];
  if (typeof value !== "string") throw new BadArguments(`${key} must be a string.`);
  if (rule.nonEmpty && value.trim() === "") throw new BadArguments(`${key} must not be empty.`);
  if (rule.limit !== undefined && value.length > rule.limit) throw new BadArguments(`${key} is longer than ${rule.limit} characters.`);
  return value;
}

/** Text cut to `limit` bytes, keeping its head and tail around a marker. */
export function cutResult(value: string, limit = RESULT_LIMIT): string {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length <= limit) return value;
  const half = Math.floor((limit - Buffer.byteLength(CUT_MARKER)) / 2);
  return `${bytes.subarray(0, half).toString("utf8")}${CUT_MARKER}${bytes.subarray(bytes.length - half).toString("utf8")}`;
}

/** Text, or undefined for binary content (a NUL byte or invalid UTF-8). */
function decode(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function codeOf(error: unknown): string | undefined {
  const code: unknown = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" && SAFE_CODE.test(code) ? code : undefined;
}

const missing = (error: unknown) => codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR";
const segmentsOf = (path: string) => path.split(/[\\/]/).filter((segment) => segment !== "" && segment !== ".");
const samePath = (a: string, b: string) => (sep === "\\" ? a.toLowerCase() === b.toLowerCase() : a === b);

const SUMMARY_FIELD: Readonly<Record<string, string>> = {
  list_files: "path",
  read_file: "path",
  write_file: "path",
  edit_file: "path",
  run_command: "command",
  git_commit: "message",
};

/** One line of at most SUMMARY_LIMIT characters naming what a call works on. */
export function summarize(name: string, args: unknown): string {
  const key = SUMMARY_FIELD[name];
  const value = key === undefined ? undefined : record(args)[key];
  if (typeof value !== "string") return name === "list_files" ? "." : "";
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > SUMMARY_LIMIT ? `${line.slice(0, SUMMARY_LIMIT - 1)}…` : line;
}

const PATH = { type: "string", description: "A path relative to the repository root, without `..`." };

interface Definition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  run(context: RepositoryContext, args: unknown, sessionId: string): Promise<Outcome>;
}

/** Text cut to at most `limit` UTF-8 bytes without splitting a character. */
function cutBytes(value: string, limit: number): string {
  if (Buffer.byteLength(value, "utf8") <= limit) return value;
  let cut = "";
  let size = 0;
  for (const char of value) {
    size += Buffer.byteLength(char, "utf8");
    if (size > limit) break;
    cut += char;
  }
  return cut;
}

const ASK_PARAMETERS = {
  type: "object",
  properties: { question: { type: "string", description: "One clear question for the author, with the context they need to answer it." } },
  required: ["question"],
  additionalProperties: false,
};

export function createTools(options: ToolsOptions): Tools {
  const { workspaces, container } = options;
  const log = options.log ?? (() => {});
  /** Each session's last queued call; calls in one session run one at a time. */
  const queues = new Map<string, Promise<unknown>>();

  function serial<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const next = (queues.get(sessionId) ?? Promise.resolve()).then(task);
    const tail = next.catch(() => {});
    queues.set(sessionId, tail);
    void tail.then(() => {
      if (queues.get(sessionId) === tail) queues.delete(sessionId);
    });
    return next;
  }

  /** The location of `path` for writing: inside the worktree, not the root and never through a link. */
  async function writable(worktree: string, path: string): Promise<string | undefined> {
    const segments = segmentsOf(path);
    if (segments.length === 0) return undefined;
    const target = await workspaces.resolve(worktree, path);
    const root = await workspaces.resolve(worktree, ".");
    if (target === "refused" || root === "refused") return undefined;
    return samePath(join(root, ...segments), target) ? target : undefined;
  }

  /** A file's content as text, or the outcome that stops the call. */
  async function readText(target: string, limit: number, tool: string): Promise<string | Outcome> {
    let info;
    try {
      info = await stat(target);
    } catch (error) {
      if (missing(error)) return failed("File not found.");
      throw error;
    }
    if (!info.isFile()) return failed("Not a file.");
    if (info.size > limit) return failed(`File too large: ${info.size} bytes; ${tool} takes files up to ${limit} bytes.`);
    return decode(await readFile(target)) ?? refused("Binary file refused.");
  }

  const definitions: Definition[] = [
    {
      name: "list_files",
      description: `Lists files and folders under a path of the repository (folders end in /), skipping .git, up to ${LIST_LIMIT} entries.`,
      parameters: { type: "object", properties: { path: { ...PATH, description: "The folder to list; default the repository root." } }, additionalProperties: false },
      async run(context, args) {
        const path = record(args).path === undefined ? "." : required(args, "path");
        const start = await workspaces.resolve(context.worktree, path);
        const root = await workspaces.resolve(context.worktree, ".");
        if (start === "refused" || root === "refused") return refused(PATH_REFUSED);
        try {
          if (!(await stat(start)).isDirectory()) return failed("Not a folder.");
        } catch (error) {
          if (missing(error)) return failed("Folder not found.");
          throw error;
        }
        const entries: string[] = [];
        let more = false;
        const walk = async (folder: string): Promise<void> => {
          const children = (await readdir(folder, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
          for (const child of children) {
            if (child.name.toLowerCase() === ".git") continue;
            if (entries.length >= LIST_LIMIT) {
              more = true;
              return;
            }
            const full = join(folder, child.name);
            const shown = relative(root, full).split(sep).join("/");
            // Links are listed, never followed.
            entries.push(child.isDirectory() ? `${shown}/` : shown);
            if (child.isDirectory()) await walk(full);
            if (more) return;
          }
        };
        await walk(start);
        if (entries.length === 0) return ok("(no files)");
        return ok(more ? `${entries.join("\n")}\n[… listing stopped at ${LIST_LIMIT} entries …]` : entries.join("\n"));
      },
    },
    {
      name: "read_file",
      description: `Reads a text file of the repository, up to ${READ_LIMIT} bytes; binary files are refused.`,
      parameters: { type: "object", properties: { path: PATH }, required: ["path"], additionalProperties: false },
      async run(context, args) {
        const target = await workspaces.resolve(context.worktree, required(args, "path", { nonEmpty: true }));
        if (target === "refused") return refused(PATH_REFUSED);
        const content = await readText(target, READ_LIMIT, "read_file");
        return typeof content === "string" ? ok(content) : content;
      },
    },
    {
      name: "write_file",
      description: `Creates or replaces a text file of the repository with the given content (up to ${WRITE_LIMIT} bytes), creating folders as needed.`,
      parameters: {
        type: "object",
        properties: { path: PATH, content: { type: "string", description: "The whole new content of the file." } },
        required: ["path", "content"],
        additionalProperties: false,
      },
      async run(context, args) {
        const path = required(args, "path", { nonEmpty: true });
        const content = required(args, "content");
        const size = Buffer.byteLength(content, "utf8");
        if (size > WRITE_LIMIT) return failed(`Content too large: ${size} bytes; write_file takes up to ${WRITE_LIMIT} bytes.`);
        const target = await writable(context.worktree, path);
        if (target === undefined) return refused(PATH_REFUSED);
        const existing = await lstat(target).catch(() => undefined);
        if (existing && !existing.isFile()) return failed("Not a file.");
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content, "utf8");
        return ok(`Wrote ${size} bytes to ${path}.`);
      },
    },
    {
      name: "edit_file",
      description: "Replaces the one exact occurrence of oldText with newText in a text file of the repository.",
      parameters: {
        type: "object",
        properties: {
          path: PATH,
          oldText: { type: "string", description: "Text that occurs exactly once in the file." },
          newText: { type: "string", description: "Its replacement." },
        },
        required: ["path", "oldText", "newText"],
        additionalProperties: false,
      },
      async run(context, args) {
        const path = required(args, "path", { nonEmpty: true });
        const oldText = required(args, "oldText");
        const newText = required(args, "newText");
        if (oldText === "") throw new BadArguments("oldText must not be empty.");
        const target = await writable(context.worktree, path);
        if (target === undefined) return refused(PATH_REFUSED);
        const content = await readText(target, WRITE_LIMIT, "edit_file");
        if (typeof content !== "string") return content;
        const at = content.indexOf(oldText);
        if (at < 0) return failed("oldText was not found in the file.");
        const matches = content.split(oldText).length - 1;
        if (matches > 1) return failed(`oldText occurs ${matches} times; give text that occurs exactly once.`);
        const edited = content.slice(0, at) + newText + content.slice(at + oldText.length);
        const size = Buffer.byteLength(edited, "utf8");
        if (size > WRITE_LIMIT) return failed(`The edited file would be ${size} bytes; edit_file keeps files up to ${WRITE_LIMIT} bytes.`);
        await writeFile(target, edited, "utf8");
        return ok(`Edited ${path}.`);
      },
    },
    {
      name: "run_command",
      description: `Runs a shell command (sh -c) in the repository root inside an isolated dev container without network, returning its exit code and output. timeoutSeconds is 1 to ${MAX_TIMEOUT_SECONDS} (default ${MAX_TIMEOUT_SECONDS}).`,
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "The command line." },
          timeoutSeconds: { type: "integer", minimum: 1, maximum: MAX_TIMEOUT_SECONDS },
        },
        required: ["command"],
        additionalProperties: false,
      },
      async run(context, args, sessionId) {
        const command = required(args, "command", { nonEmpty: true, limit: COMMAND_LIMIT });
        const seconds = record(args).timeoutSeconds ?? MAX_TIMEOUT_SECONDS;
        if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1 || seconds > MAX_TIMEOUT_SECONDS) {
          throw new BadArguments(`timeoutSeconds must be a whole number from 1 to ${MAX_TIMEOUT_SECONDS}.`);
        }
        const result = await container.run({ sessionId, worktree: context.worktree, command, timeoutMs: seconds * 1000, outputCap: RESULT_LIMIT }, context.signal);
        if (result === "unavailable") return failed(CONTAINER_UNAVAILABLE);
        if (result === "failed-to-start") return failed(CONTAINER_FAILED);
        if (result === "timed-out") return failed(`Command timed out after ${seconds} seconds.`);
        if (result === "cancelled") return refused(TOOL_REFUSED);
        const outcome = `Exit code ${result.exitCode}\n${result.output}`;
        return result.exitCode === 0 ? ok(outcome) : failed(outcome);
      },
    },
    {
      name: "git_status",
      description: "Shows the repository's branch and changed files (git status --short --branch).",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async run(context) {
        return ok(await workspaces.status(context.worktree));
      },
    },
    {
      name: "git_diff",
      description: `Shows every uncommitted change against the last commit, up to ${DIFF_LIMIT} bytes.`,
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async run(context) {
        let diff: string;
        try {
          diff = await workspaces.diff(context.worktree);
        } catch (error) {
          if (codeOf(error) === "too-large") return failed("The diff is too large to show.");
          throw error;
        }
        return ok(diff === "" ? "No changes." : cutResult(diff, DIFF_LIMIT));
      },
    },
    {
      name: "git_commit",
      description: "Commits every change in the repository locally on this session's branch, as the session's author. Nothing is pushed.",
      parameters: {
        type: "object",
        properties: { message: { type: "string", description: "The commit message." } },
        required: ["message"],
        additionalProperties: false,
      },
      async run(context, args) {
        const message = required(args, "message", { nonEmpty: true, limit: MESSAGE_LIMIT });
        const sha = await workspaces.commit(context.worktree, message, { githubId: context.authorId, login: context.login });
        return ok(sha === "nothing-to-commit" ? "Nothing to commit." : `Committed ${sha}.`);
      },
    },
  ];

  return {
    forSession(sessionId, context, report) {
      const tell = (event: ToolReport) => {
        try {
          report(event);
        } catch {
          // The transcript is the caller's; a failing report never changes the result.
        }
      };
      /** Whether this execution has asked; every later call only tells the model to end its reply. */
      let asked = false;
      const repository = definitions.map((definition) => ({
        name: definition.name,
        description: definition.description,
        parameters: definition.parameters,
        run: (args: unknown) =>
          serial(sessionId, async () => {
            // Asked once this call's turn comes: a call queued behind another may outlive its turn or execution.
            const current = context();
            if (current === undefined || current.signal?.aborted) return TOOL_REFUSED;
            if (asked) return ASK_WAITING;
            const summary = summarize(definition.name, args);
            tell({ phase: "started", name: definition.name, summary });
            let outcome: Outcome;
            if (current.runAuthorId !== current.authorId || current.worktree === undefined || current.login === undefined) {
              outcome = refused(TOOL_REFUSED);
            } else {
              try {
                outcome = await definition.run({ ...current, worktree: current.worktree, login: current.login }, args, sessionId);
              } catch (error) {
                if (error instanceof BadArguments) {
                  outcome = failed(`Invalid arguments: ${error.message}`);
                } else {
                  const code = codeOf(error);
                  log(`tool ${definition.name} failed: ${errorTypeName(error)}${code === undefined ? "" : ` ${code}`}`);
                  outcome = failed(TOOL_FAILED);
                }
              }
            }
            // A cancelled execution hears nothing more of its calls: no finished report, only the refusal.
            if (current.signal?.aborted) return TOOL_REFUSED;
            const output = cutResult(outcome.text);
            tell({ phase: "finished", name: definition.name, summary, status: outcome.status, output });
            return output;
          }),
      }));
      const askAuthor: AgentTool = {
        name: "ask_author",
        description:
          "Asks the session's author one question when you cannot continue safely without their answer. After calling it, end your reply; their answer comes as the next message.",
        parameters: ASK_PARAMETERS,
        run: (args: unknown) =>
          serial(sessionId, async () => {
            const current = context();
            if (current === undefined || current.signal?.aborted) return TOOL_REFUSED;
            if (asked) return ASK_WAITING;
            if (current.runAuthorId !== current.authorId) return TOOL_REFUSED;
            let question: string;
            try {
              question = required(args, "question", { nonEmpty: true });
            } catch (error) {
              if (error instanceof BadArguments) return `Invalid arguments: ${error.message}`;
              throw error;
            }
            // Not a tool entry: the question becomes its own entry through `ask`; only a recorded one counts.
            if (!(await current.ask(cutBytes(question, QUESTION_BYTES)))) return TOOL_REFUSED;
            asked = true;
            return ASK_SENT;
          }),
      };
      return context()?.worktree === undefined ? [askAuthor] : [...repository, askAuthor];
    },
  };
}
