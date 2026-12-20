import { CopilotAbortedError, CopilotSdkError } from "./errors.ts";

export interface RunPromptInput {
  userId: string;
  credential?: string;
  sessionId: string;
  runId: string;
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

export function resolveDefaultOfflineStep(input: RunPromptInput): DeterministicRunStep {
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
): Promise<OfflineStepOutcome> {
  const signal = input.signal;
  throwIfAborted(signal);

  const isAnsweredContinuation =
    step.waitForQuestion !== undefined &&
    input.answer !== undefined &&
    input.answer.trim().length > 0;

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
