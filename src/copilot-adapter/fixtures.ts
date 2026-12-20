import { CopilotSdkError } from "./errors.ts";

export interface RunPromptInput {
  sessionId: string;
  runId: string;
  prompt: string;
  history: readonly ConversationMessage[];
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
  if (input.prompt.includes("[fixture:slow-stream]")) {
    return {
      chunks: [
        "### Streaming response\n\n",
        `Received: **${input.prompt}**\n\n`,
        "Chunk 1 complete.\n",
        "Chunk 2 complete.\n",
      ],
      delayMs: 25,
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

export async function runOfflineStep(
  step: DeterministicRunStep,
  input: RunPromptInput,
  onDelta: (delta: string) => void,
): Promise<void> {
  for (let i = 0; i < step.chunks.length; i += 1) {
    if (step.beforeChunk) {
      await step.beforeChunk(i, input);
    }
    if (step.delayMs && step.delayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, step.delayMs));
    }
    const chunk = step.chunks[i];
    if (chunk !== undefined) {
      onDelta(chunk);
    }
  }

  if (step.failAfterChunks) {
    throw new CopilotSdkError(step.failAfterChunks.message);
  }
}
