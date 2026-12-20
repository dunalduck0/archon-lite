import { CopilotAbortedError, CopilotSdkError } from "./errors.ts";

export interface AgentRunContext {
  readonly sessionId: string;
  readonly runId: string;
  readonly attemptId: number;
  readonly authorId: string;
  readonly authorLogin: string;
}

export interface AgentToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly handler: (args: Record<string, unknown>) => Promise<unknown>;
}

export type AgentToolProvider = (
  context: AgentRunContext,
) => readonly AgentToolDefinition[];

export interface RunPromptInput {
  userId: string;
  authorLogin?: string;
  credential?: string;
  sessionId: string;
  runId: string;
  attemptId?: number;
  sdkSessionId?: string;
  prompt: string;
  history: readonly ConversationMessage[];
  answer?: string;
  signal?: AbortSignal;
}

export interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export interface DeterministicRunStep {
  readonly chunks: readonly string[];
  readonly delayMs?: number;
  readonly failAfterChunks?: {
    readonly message: string;
  };
  readonly waitForQuestion?: {
    readonly prompt: string;
    readonly answeredChunks?: (answer: string, input: RunPromptInput) => readonly string[];
  };
  readonly blockAfterChunks?: {
    readonly reason: string;
  };
  readonly beforeChunk?: (index: number, input: RunPromptInput) => Promise<void> | void;
  readonly runWithTools?: (
    tools: readonly AgentToolDefinition[],
    input: RunPromptInput,
    onDelta: (delta: string) => void,
  ) => Promise<void>;
}

export type OfflineScript = (input: RunPromptInput) => DeterministicRunStep;

export const HOSTILE_MARKDOWN_FIXTURE = [
  "## Safety Check\n\n",
  'Raw script: <script>window.__xss = true;</script>\n',
  'Inline handler: <img src="x" onerror="window.__xss = true">\n',
  'Blocked JS link: [click me](javascript:alert(1))\n',
  'Blocked data link: [data link](data:text/html,<script>alert(1)</script>)\n',
  "Allowed links: [HTTPS](https://example.com/docs), ",
  "[HTTP](http://example.com/status), ",
  "[Email](mailto:team@example.com)\n",
].join("");

export const HOSTILE_MARKDOWN_CHUNKS: readonly string[] = [
  "## Safety Check\n\n",
  'Raw script: <script>window.__xss = true;</script>\n',
  'Inline handler: <img src="x" onerror="window.__xss = true">\n',
  'Blocked JS link: [click me](javascript:alert(1))\n',
  'Blocked data link: [data link](data:text/html,<script>alert(1)</script>)\n',
  "Allowed links: [HTTPS](https://example.com/docs), ",
  "[HTTP](http://example.com/status), ",
  "[Email](mailto:team@example.com)\n",
];

export const MID_RUN_FAILURE_FIXTURE: DeterministicRunStep = {
  chunks: [
    "Starting analysis...\n\n",
    "Partial result before upstream interruption.",
  ],
  delayMs: 5,
  failAfterChunks: {
    message: "Simulated mid-run adapter failure (token ghp_000000000000000000000000000000000000).",
  },
};

export function createDeterministicScript(
  steps: readonly DeterministicRunStep[],
): OfflineScript {
  let cursor = 0;
  return (input: RunPromptInput): DeterministicRunStep => {
    const step = steps[cursor];
    if (step !== undefined) {
      cursor += 1;
      return step;
    }
    return resolveDefaultOfflineStep(input);
  };
}

function extractQuotedParam(prompt: string, key: string): string | undefined {
  const re = new RegExp(`${key}\\s*=\\s*"([^"]+)"`, "i");
  const match = re.exec(prompt);
  return match?.[1]?.trim();
}

function findTool(
  tools: readonly AgentToolDefinition[],
  name: string,
): AgentToolDefinition {
  const tool = tools.find((t) => t.name === name);
  if (tool === undefined) {
    throw new CopilotSdkError(`Required agent tool "${name}" is not registered.`);
  }
  return tool;
}

function createToolWorkflowStep(): DeterministicRunStep {
  return {
    chunks: [],
    delayMs: 2,
    runWithTools: async (tools, input, onDelta) => {
      const searchTool = findTool(tools, "sessions.search");
      const readTool = findTool(tools, "sessions.read");
      const memoryWriteTool = findTool(tools, "memory.write");
      const memoryReadTool = findTool(tools, "memory.read");
      const memoryQueryTool = findTool(tools, "memory.query");
      const sessionsWriteTool = findTool(tools, "sessions.write");

      const query = extractQuotedParam(input.prompt, "query") ?? "decision";
      const customNote = extractQuotedParam(input.prompt, "note");
      const customTitle = extractQuotedParam(input.prompt, "title") ?? "Recorded Decision";

      // 1. Search earlier sessions for the decision
      const searchResult = (await searchTool.handler({ query, limit: 10 })) as {
        matches: Array<{
          sessionId: string;
          title: string;
          excerpt: string;
        }>;
      };
      const earlierMatch =
        searchResult.matches.find((m) => m.sessionId !== input.sessionId) ??
        searchResult.matches[0];

      let foundTitle = "No prior session matched";
      let foundExcerpt = "No earlier decision found.";
      let readTurnCount = 0;

      if (earlierMatch !== undefined) {
        // 2. Read the bounded turn slice from the matched session
        const slice = (await readTool.handler({
          sessionId: earlierMatch.sessionId,
          offset: 0,
          limit: 10,
        })) as {
          session: { id: string; title: string };
          turns: Array<{ content: string; role: string }>;
        };
        foundTitle = slice.session.title;
        readTurnCount = slice.turns.length;
        const matchingTurn =
          slice.turns.find((t) =>
            t.content.toLowerCase().includes(query.toLowerCase()),
          ) ?? slice.turns[0];
        foundExcerpt = matchingTurn?.content ?? earlierMatch.excerpt;
      }

      // 3. Record decision in shared Memory (with idempotent requestId)
      const memRequestId = `mem-${input.runId}`;
      const memContent = `Decision from "${foundTitle}": ${foundExcerpt}`;
      const writeResult = (await memoryWriteTool.handler({
        title: customTitle,
        content: memContent,
        requestId: memRequestId,
      })) as {
        entry: { id: string; title: string; content: string; authorId: string; authorLogin: string };
        deduplicated: boolean;
      };

      // 4. Read back the recorded memory entry
      const readBack = (await memoryReadTool.handler({
        id: writeResult.entry.id,
      })) as {
        entry: { id: string; title: string; content: string; authorId: string; authorLogin: string };
      };

      // 5. List author's memory entries WITHOUT a text search term
      const authorEntries = (await memoryQueryTool.handler({
        authorId: input.userId,
        limit: 10,
      })) as {
        entries: Array<{ id: string; authorId: string; title: string }>;
      };

      // 6. Append attributed agent note to current session AND retry with same requestId
      const noteRequestId = `note-${input.runId}`;
      const noteContent =
        customNote ??
        `Recorded decision from **${foundTitle}** in shared Memory (\`${readBack.entry.id}\`). Author memory entries: ${authorEntries.entries.length}.`;

      const firstNote = (await sessionsWriteTool.handler({
        content: noteContent,
        requestId: noteRequestId,
      })) as {
        turn: { id: string; authorLogin: string; kind?: string };
        deduplicated: boolean;
      };
      const retryNote = (await sessionsWriteTool.handler({
        content: noteContent,
        requestId: noteRequestId,
      })) as {
        turn: { id: string; authorLogin: string; kind?: string };
        deduplicated: boolean;
      };

      onDelta(`### Tool Workflow Complete\n\n`);
      onDelta(`- Earlier decision session: **${foundTitle}** (${readTurnCount} turns read)\n`);
      onDelta(`- Shared Memory entry: \`${readBack.entry.id}\` by @${readBack.entry.authorLogin}\n`);
      onDelta(
        `- Author memory query (no text term): ${authorEntries.entries.length} entr${authorEntries.entries.length === 1 ? "y" : "ies"} for \`${input.userId}\`\n`,
      );
      onDelta(
        `- Agent note retry deduplicated: \`${String(retryNote.deduplicated)}\` (note \`${firstNote.turn.id}\` === \`${retryNote.turn.id}\`)\n`,
      );
    },
  };
}

export function resolveDefaultOfflineStep(input: RunPromptInput): DeterministicRunStep {
  if (input.prompt.includes("[fixture:tool-workflow]")) {
    return createToolWorkflowStep();
  }
  if (input.prompt.includes("[fixture:split-secret]")) {
    return {
      chunks: [
        "Checking credentials across stream chunks...\n\n",
        "Split GitHub token: ghp_1234567890",
        "abcdefghijklmnop1234567890\n",
        "Split DB URL: postgres://admin:super",
        "secretpass@127.0.0.1:4332/appdb\n",
        "Stream check complete.\n",
      ],
      delayMs: 10,
    };
  }
  if (input.prompt.includes("[fixture:hostile-markdown]")) {
    return {
      chunks: HOSTILE_MARKDOWN_CHUNKS,
      delayMs: 2,
    };
  }
  if (input.prompt.includes("[fixture:fail-mid-run]")) {
    return MID_RUN_FAILURE_FIXTURE;
  }
  if (input.prompt.includes("[fixture:waiting]")) {
    return {
      chunks: [
        "### Clarification needed\n\n",
        "Checking deployment parameters before proceeding.\n",
      ],
      delayMs: 5,
      waitForQuestion: {
        prompt: "Which target environment should this run use?",
        answeredChunks: (answer) => [
          `\nUsing target environment: **${answer}**.\n\n`,
          "Configuration verified and run completed.\n",
        ],
      },
    };
  }
  if (input.prompt.includes("[fixture:blocked]")) {
    return {
      chunks: ["Preparing operation...\n"],
      delayMs: 5,
      blockAfterChunks: {
        reason: "Waiting on an external prerequisite before continuing.",
      },
    };
  }
  if (input.prompt.includes("[fixture:slow-stream]")) {
    return {
      chunks: [
        "### Streaming response\n\n",
        `Received: **${input.prompt}**\n\n`,
        "Chunk 1 complete.\n",
        "Chunk 2 complete.\n",
        "Chunk 3 complete.\n",
        "Chunk 4 complete.\n",
      ],
      delayMs: 90,
    };
  }

  return {
    chunks: [
      "### Offline assistant\n\n",
      `Prompt received: **${input.prompt}**\n\n`,
      "See [Archon-Lite docs](https://example.com/archon-lite) for reference.",
    ],
    delayMs: 2,
  };
}

async function raceWithAbort<T>(promise: Promise<T> | T, signal?: AbortSignal): Promise<T> {
  throwIfAborted(signal);
  if (!(promise instanceof Promise) || signal === undefined) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new CopilotAbortedError());
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new CopilotAbortedError();
  }
}

async function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    throwIfAborted(signal);
    return;
  }
  throwIfAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new CopilotAbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface OfflineStepOutcome {
  readonly status: "completed" | "waiting" | "blocked";
}

export async function runOfflineStep(
  step: DeterministicRunStep,
  input: RunPromptInput,
  callbacks: {
    readonly onDelta: (delta: string) => void;
    readonly onQuestion?: (question: string) => void;
    readonly onBlocked?: (reason: string) => void;
  },
  tools: readonly AgentToolDefinition[] = [],
): Promise<OfflineStepOutcome> {
  const signal = input.signal;
  throwIfAborted(signal);

  const isAnsweredContinuation =
    step.waitForQuestion !== undefined &&
    input.answer !== undefined &&
    input.answer.trim().length > 0;

  if (step.runWithTools !== undefined && !isAnsweredContinuation) {
    await raceWithAbort(step.runWithTools(tools, input, callbacks.onDelta), signal);
    throwIfAborted(signal);
  }

  const chunks = isAnsweredContinuation
    ? (step.waitForQuestion.answeredChunks?.(input.answer!, input) ?? [
        `\nReceived answer: **${input.answer!}**.\n`,
      ])
    : step.chunks;

  for (let i = 0; i < chunks.length; i += 1) {
    throwIfAborted(signal);
    if (step.beforeChunk) {
      await raceWithAbort(step.beforeChunk(i, input), signal);
    }
    throwIfAborted(signal);
    if (step.delayMs && step.delayMs > 0) {
      await delayWithAbort(step.delayMs, signal);
    }
    throwIfAborted(signal);
    const chunk = chunks[i];
    if (chunk !== undefined) {
      callbacks.onDelta(chunk);
    }
  }

  throwIfAborted(signal);

  if (step.waitForQuestion !== undefined && !isAnsweredContinuation) {
    callbacks.onQuestion?.(step.waitForQuestion.prompt);
    return { status: "waiting" };
  }

  if (step.blockAfterChunks !== undefined) {
    callbacks.onBlocked?.(step.blockAfterChunks.reason);
    return { status: "blocked" };
  }

  if (step.failAfterChunks) {
    throw new CopilotSdkError(step.failAfterChunks.message);
  }

  return { status: "completed" };
}
