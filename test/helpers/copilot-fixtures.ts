import fs from "node:fs";
import path from "node:path";
import {
  CopilotAbortedError,
  CopilotAdapterError,
  CopilotDisposedError,
  CopilotSdkError,
} from "../../src/copilot-adapter/errors.ts";
import type {
  AgentRunContext,
  AgentToolDefinition,
  AgentToolProvider,
  ConversationMessage,
  PrRepairContext,
  RunPromptInput,
} from "../../src/copilot-adapter/types.ts";
import type {
  CopilotAdapter,
  RunPromptCallbacks,
} from "../../src/copilot-adapter/index.ts";

export type {
  AgentRunContext,
  AgentToolDefinition,
  AgentToolProvider,
  ConversationMessage,
  PrRepairContext,
  RunPromptInput,
};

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

function createWorkspaceEditAndRunStep(): DeterministicRunStep {
  return {
    chunks: [],
    delayMs: 2,
    runWithTools: async (tools, input, onDelta) => {
      const writeFile = findTool(tools, "workspace.writeFile");
      const readFile = findTool(tools, "workspace.readFile");
      const runCommand = findTool(tools, "workspace.runCommand");

      const filePath = extractQuotedParam(input.prompt, "path") ?? "notes/bob-edit.txt";
      const fileContent = extractQuotedParam(input.prompt, "content") ?? "bob-edit-v1";
      const command = extractQuotedParam(input.prompt, "cmd") ?? "test-file";

      await writeFile.handler({ path: filePath, content: fileContent });
      const readBack = (await readFile.handler({ path: filePath })) as {
        path: string;
        content: string;
      };
      const cmdArgs =
        command === "test-file"
          ? [filePath, fileContent]
          : command === "node"
            ? ["-e", `const fs=require('fs'); console.log('PASS', fs.readFileSync('/workspace/${filePath}', 'utf8'));`]
            : [filePath];
      const cmdResult = (await runCommand.handler({
        command,
        args: cmdArgs,
      })) as {
        containerName: string;
        exitCode: number;
        stdout: string;
        stderr: string;
      };

      onDelta(`### Workspace Edit & Run\n\n`);
      onDelta(`- Wrote \`${readBack.path}\`: \`${readBack.content}\`\n`);
      onDelta(`- Container \`${cmdResult.containerName}\` exited with code ${cmdResult.exitCode}\n`);
      if (cmdResult.stdout.trim().length > 0) {
        onDelta(`\`\`\`\n${cmdResult.stdout.trim()}\n\`\`\`\n`);
      }
      if (cmdResult.stderr.trim().length > 0) {
        onDelta(`stderr:\n\`\`\`\n${cmdResult.stderr.trim()}\n\`\`\`\n`);
      }
    },
  };
}

function createWorkspaceInterruptibleStep(): DeterministicRunStep {
  return {
    chunks: [],
    delayMs: 2,
    runWithTools: async (tools, input, onDelta) => {
      const writeFile = findTool(tools, "workspace.writeFile");
      const readFile = findTool(tools, "workspace.readFile");
      const runCommand = findTool(tools, "workspace.runCommand");

      const filePath = extractQuotedParam(input.prompt, "path") ?? "notes/bob-edit.txt";
      const fileContent = extractQuotedParam(input.prompt, "content") ?? "bob-edit-v1";
      const testCommand = extractQuotedParam(input.prompt, "testCmd") ?? "test-file";

      // Check whether the edit already exists from a prior attempt before Stop/Resume or restart.
      let existingContent: string | undefined;
      try {
        const readExisting = (await readFile.handler({ path: filePath })) as {
          path: string;
          content: string;
        };
        existingContent = readExisting.content;
      } catch {
        existingContent = undefined;
      }

      if (existingContent === undefined) {
        await writeFile.handler({ path: filePath, content: fileContent });
        onDelta(`Wrote edit to \`${filePath}\`. Starting interruptible command...\n`);
        const sleepCommand = extractQuotedParam(input.prompt, "sleepCmd") ?? "sleep";
        const sleepArgs =
          sleepCommand === "node"
            ? ["-e", "setTimeout(() => console.log('done'), 15000)"]
            : ["15000"];
        const res = (await runCommand.handler({
          command: sleepCommand,
          args: sleepArgs,
        })) as {
          containerName: string;
          exitCode: number;
          stdout: string;
        };
        onDelta(`Command finished in \`${res.containerName}\` (exit ${res.exitCode}).\n`);
        return;
      }

      // Resumed / recovered attempt: do NOT rewrite the file; verify the surviving edit directly.
      onDelta(`Resumed without rewriting \`${filePath}\`. Running verification test...\n`);
      const testArgs =
        testCommand === "test-file"
          ? [filePath, fileContent]
          : testCommand === "node"
            ? [
                "-e",
                `const fs=require('fs'); const data=fs.readFileSync('/workspace/${filePath}','utf8'); if(!data.includes(${JSON.stringify(fileContent)})) process.exit(1); console.log('VERIFIED', data);`,
              ]
            : [filePath];
      const testRes = (await runCommand.handler({
        command: testCommand,
        args: testArgs,
      })) as {
        containerName: string;
        exitCode: number;
        stdout: string;
        stderr: string;
      };
      onDelta(`- Verified \`${filePath}\` in fresh container \`${testRes.containerName}\` (exit ${testRes.exitCode})\n`);
      if (testRes.stdout.trim().length > 0) {
        onDelta(`\`\`\`\n${testRes.stdout.trim()}\n\`\`\`\n`);
      }
      if (testRes.stderr.trim().length > 0) {
        onDelta(`stderr:\n\`\`\`\n${testRes.stderr.trim()}\n\`\`\`\n`);
      }
    },
  };
}

function createWorkspaceResumeTestStep(): DeterministicRunStep {
  return {
    chunks: [],
    delayMs: 2,
    runWithTools: async (tools, input, onDelta) => {
      const readFile = findTool(tools, "workspace.readFile");
      const runCommand = findTool(tools, "workspace.runCommand");

      const filePath = extractQuotedParam(input.prompt, "path") ?? "notes/bob-edit.txt";
      const expected = extractQuotedParam(input.prompt, "expected") ?? "bob-edit-v1";
      const testCommand = extractQuotedParam(input.prompt, "testCmd") ?? "test-file";

      const readBack = (await readFile.handler({ path: filePath })) as {
        path: string;
        content: string;
      };
      const testArgs =
        testCommand === "test-file"
          ? [filePath, expected]
          : testCommand === "node"
            ? [
                "-e",
                `const fs=require('fs'); const data=fs.readFileSync('/workspace/${filePath}','utf8'); if(!data.includes(${JSON.stringify(expected)})) process.exit(1); console.log('VERIFIED', data);`,
              ]
            : [filePath];
      const res = (await runCommand.handler({
        command: testCommand,
        args: testArgs,
      })) as {
        containerName: string;
        exitCode: number;
        stdout: string;
        stderr: string;
      };

      onDelta(`### Resumed Verification (No Rewrite)\n\n`);
      onDelta(`- Read \`${readBack.path}\`: \`${readBack.content}\`\n`);
      onDelta(`- Container \`${res.containerName}\` exit ${res.exitCode}\n`);
      if (res.stdout.trim().length > 0) {
        onDelta(`\`\`\`\n${res.stdout.trim()}\n\`\`\`\n`);
      }
    },
  };
}

function createWorkspaceStartupFailStep(): DeterministicRunStep {
  return {
    chunks: [],
    delayMs: 2,
    runWithTools: async (tools, _input, onDelta) => {
      const runCommand = findTool(tools, "workspace.runCommand");
      onDelta("Attempting isolated dev container build...\n");
      try {
        await runCommand.handler({ command: "node", args: ["-v"] });
      } catch {
        // Even if the model/SDK swallows the startup error, C-02 has already fenced and blocked the run.
      }
    },
  };
}

function createPrWorkflowStep(): DeterministicRunStep {
  return {
    chunks: [],
    delayMs: 2,
    runWithTools: async (tools, input, onDelta) => {
      const pushBranch = findTool(tools, "github.pushBranch");
      const openPr = findTool(tools, "github.openPullRequest");
      const mergePr = findTool(tools, "github.mergePullRequest");

      const repo =
        extractQuotedParam(input.prompt, "repo") ??
        input.repository ??
        "acme/archon-demo";
      const branch =
        extractQuotedParam(input.prompt, "branch") ?? `feat/${input.runId.slice(0, 8)}`;
      const title =
        extractQuotedParam(input.prompt, "title") ?? "Automated PR workflow";
      const initialSha =
        extractQuotedParam(input.prompt, "sha") ?? "1111111111111111111111111111111111111111";

      if (input.prRepairContext !== undefined) {
        const ctx = input.prRepairContext;
        if (ctx.status === "approved") {
          const merged = (await mergePr.handler({
            repo: ctx.repo,
            prNumber: ctx.prNumber,
            expectedHeadSha: ctx.headSha,
          })) as { prNumber: number; headSha: string; status: string };
          onDelta(`Merged PR #${merged.prNumber} at \`${merged.headSha}\`.\n`);
          return;
        }

        const nextSha = `${String(ctx.repairAttempt + 1).repeat(8)}${ctx.headSha.slice(8)}`.slice(
          0,
          40,
        );
        if (input.worktreePath !== undefined) {
          const writeFile = tools.find((t) => t.name === "workspace.writeFile");
          const runCommand = tools.find((t) => t.name === "workspace.runCommand");
          if (writeFile !== undefined) {
            await writeFile.handler({
              path: "pr-repair.txt",
              content: `repair-${ctx.repairAttempt}-${nextSha}`,
            });
          }
          if (runCommand !== undefined) {
            await runCommand.handler({
              command: "test-file",
              args: ["pr-repair.txt", `repair-${ctx.repairAttempt}-${nextSha}`],
            });
          }
        }
        const pushedRepair = (await pushBranch.handler({
          repo: ctx.repo,
          branch: ctx.branch,
          headSha: nextSha,
        })) as { headSha: string };
        onDelta(
          `Applied automatic repair #${ctx.repairAttempt} for PR #${ctx.prNumber} and pushed \`${pushedRepair.headSha}\`.\n`,
        );
        return;
      }

      if (input.worktreePath !== undefined) {
        const writeFile = tools.find((t) => t.name === "workspace.writeFile");
        const runCommand = tools.find((t) => t.name === "workspace.runCommand");
        if (writeFile !== undefined) {
          await writeFile.handler({
            path: "pr-change.txt",
            content: `initial-${initialSha}`,
          });
        }
        if (runCommand !== undefined) {
          await runCommand.handler({
            command: "test-file",
            args: ["pr-change.txt", `initial-${initialSha}`],
          });
        }
      }

      const pushed = (await pushBranch.handler({
        repo,
        branch,
        headSha: initialSha,
      })) as { headSha: string };
      const opened = (await openPr.handler({
        repo,
        branch,
        title,
        headSha: pushed.headSha,
      })) as { prNumber: number; url: string; headSha: string };
      onDelta(`Opened PR #${opened.prNumber} (${opened.url}) at \`${opened.headSha}\`.\n`);
    },
  };
}

// 1x1 transparent PNG
const MINIMAL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function createArtifactsFixtureStep(): DeterministicRunStep {
  return {
    chunks: [],
    delayMs: 2,
    runWithTools: async (tools, input, onDelta) => {
      const artifactsRoot = input.artifactsDir;
      const sdkSessionId = input.sdkSessionId ?? `offline-sdk-${input.runId}`;
      if (artifactsRoot === undefined || artifactsRoot.trim().length === 0) {
        throw new CopilotSdkError("Artifacts root is not configured for [fixture:artifacts].");
      }
      const filesDir = path.join(artifactsRoot, sdkSessionId, "files");
      fs.mkdirSync(filesDir, { recursive: true });

      const writeArtifactTool = tools.find((t) => t.name === "workspace.writeArtifact");
      const writeTextArtifact = async (relativePath: string, content: string): Promise<void> => {
        if (writeArtifactTool !== undefined) {
          await writeArtifactTool.handler({ relativePath, content });
          return;
        }
        const target = path.join(filesDir, ...relativePath.split("/"));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, "utf8");
      };

      const setName = extractQuotedParam(input.prompt, "set") ?? "alice";
      const probeUrl =
        extractQuotedParam(input.prompt, "probeUrl") ?? "http://127.0.0.1:1/blocked-remote.png";
      const linkTarget =
        extractQuotedParam(input.prompt, "linkTarget") ?? "https://example.com/artifact-link";

      if (setName === "bob" || setName === "collision") {
        await writeTextArtifact(
          "report.md",
          [
            "# Bob Report (Collision)",
            "",
            "This file collides with Alice's report.md and should become report-2.md.",
            "",
            "Unredacted synthetic marker: token=BOB_UNREDACTED_ARTIFACT_SECRET",
          ].join("\n"),
        );
        await writeTextArtifact(
          "notes.txt",
          "Bob plain text note with unredacted secret: ghp_BOBARTIFACTUNREDACTED1234567890ABCD\n",
        );
        onDelta(`Generated Bob artifact set in SDK session \`${sdkSessionId}\`.\n`);
        return;
      }

      // Default "alice" artifact set covering Markdown, HTML, code, PNG, SVG, and binary .bin
      await writeTextArtifact(
        "report.md",
        [
          "# Alice Release Report",
          "",
          "Unredacted synthetic artifact token: `ghp_ALICEARTIFACTUNREDACTED1234567890AB`",
          "",
          'Hostile inline script: <script>window.__mdViewerXss = true;</script>',
          'Allowed link: [Release Docs](https://example.com/docs)',
        ].join("\n"),
      );

      await writeTextArtifact(
        "preview.html",
        [
          "<!DOCTYPE html>",
          "<html>",
          "<head><title>Preview Report</title><style>body { font-family: sans-serif; color: #222; }</style></head>",
          "<body>",
          "  <h1>Sandboxed HTML Artifact</h1>",
          `  <img src="${probeUrl}" alt="remote probe">`,
          `  <link rel="stylesheet" href="${probeUrl}?css=1">`,
          `  <form id="probe-form" action="${probeUrl}?form=1" method="POST"><button id="submit-btn" type="submit">Submit</button></form>`,
          `  <a id="ext-link" href="${linkTarget}">Open External Reference</a>`,
          "  <script>",
          "    window.__htmlArtifactExecuted = true;",
          "    document.documentElement.dataset.scriptRan = 'yes';",
          `    fetch(${JSON.stringify(probeUrl + "?fetch=1")}).catch(function(){});`,
          "    try { window.top.location = 'about:blank'; } catch (_) {}",
          "    try { window.parent.__sameOriginHit = true; } catch (_) {}",
          "  </script>",
          "</body>",
          "</html>",
        ].join("\n"),
      );

      await writeTextArtifact(
        "src/example.ts",
        [
          "// Example TypeScript artifact with hostile angle brackets",
          'export const greeting = "<script>window.__codeXss = true;</script>";',
          "export function add(a: number, b: number): number {",
          "  return a + b;",
          "}",
        ].join("\n"),
      );

      fs.writeFileSync(
        path.join(filesDir, "pixel.png"),
        Buffer.from(MINIMAL_PNG_BASE64, "base64"),
      );

      await writeTextArtifact(
        "diagram.svg",
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><script>window.__svgXss=true;</script><rect width="32" height="32" fill="#2563eb"/></svg>',
      );

      fs.writeFileSync(
        path.join(filesDir, "archive.bin"),
        Buffer.from([0x00, 0x01, 0x02, 0x03, 0x42, 0x49, 0x4e]),
      );

      onDelta(`Generated Alice artifact set in SDK session \`${sdkSessionId}\`.\n`);
    },
  };
}

export function resolveDefaultOfflineStep(input: RunPromptInput): DeterministicRunStep {
  if (input.prompt.includes("[fixture:artifacts]")) {
    return createArtifactsFixtureStep();
  }
  if (input.prompt.includes("[fixture:pr-workflow]")) {
    return createPrWorkflowStep();
  }
  if (input.prompt.includes("[fixture:workspace-edit-and-run]")) {
    return createWorkspaceEditAndRunStep();
  }
  if (input.prompt.includes("[fixture:workspace-interruptible]")) {
    return createWorkspaceInterruptibleStep();
  }
  if (input.prompt.includes("[fixture:workspace-resume-test]")) {
    return createWorkspaceResumeTestStep();
  }
  if (input.prompt.includes("[fixture:workspace-startup-fail]")) {
    return createWorkspaceStartupFailStep();
  }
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

export interface OfflineCopilotAdapterOptions {
  readonly offlineScript?: OfflineScript;
  readonly toolProvider?: AgentToolProvider;
}

export function createOfflineCopilotAdapter(
  options: OfflineCopilotAdapterOptions = {},
): CopilotAdapter {
  let toolProvider = options.toolProvider;
  let disposed = false;

  return {
    mode: "offline" as "live",
    setToolProvider(provider: AgentToolProvider | undefined): void {
      toolProvider = provider;
    },
    async retireUserClient(): Promise<void> {
      // No-op in offline fixture adapter.
    },
    async dispose(): Promise<void> {
      disposed = true;
    },
    async runPrompt(input: RunPromptInput, callbacks: RunPromptCallbacks): Promise<void> {
      if (disposed) {
        const err = new CopilotDisposedError();
        callbacks.onError?.(err);
        throw err;
      }
      const sdkSessionId = input.sdkSessionId ?? `offline-sdk-${input.runId}`;
      callbacks.onSdkSessionId?.(sdkSessionId);
      const effectiveInput: RunPromptInput = { ...input, sdkSessionId };
      const step = options.offlineScript
        ? options.offlineScript(effectiveInput)
        : resolveDefaultOfflineStep(effectiveInput);
      const runTools = toolProvider
        ? toolProvider({
            sessionId: input.sessionId,
            runId: input.runId,
            attemptId: input.attemptId ?? 1,
            authorId: input.userId,
            authorLogin: input.authorLogin ?? input.userId,
            ...(input.repository !== undefined ? { repository: input.repository } : {}),
            ...(input.worktreePath !== undefined ? { worktreePath: input.worktreePath } : {}),
            ...(input.signal !== undefined ? { signal: input.signal } : {}),
          })
        : undefined;
      try {
        const outcome = await runOfflineStep(
          step,
          effectiveInput,
          {
            onDelta: callbacks.onDelta,
            ...(callbacks.onQuestion !== undefined ? { onQuestion: callbacks.onQuestion } : {}),
            ...(callbacks.onBlocked !== undefined ? { onBlocked: callbacks.onBlocked } : {}),
          },
          runTools,
        );
        if (outcome.status === "completed") {
          callbacks.onComplete?.();
        }
      } catch (err) {
        const wrapped =
          err instanceof CopilotAdapterError
            ? err
            : new CopilotSdkError(err instanceof Error ? err.message : String(err), { cause: err });
        callbacks.onError?.(wrapped);
        throw wrapped;
      }
    },
  };
}

