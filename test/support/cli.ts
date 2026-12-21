// Main's command line under test: CLI I/O whose adapter is the real one over a scripted SDK,
// ports in the test range, and stopping a running CLI as Ctrl+C would.
import { createServer } from "node:net";
import type { Server } from "node:net";
import { createCopilotAgent } from "../../src/agent/copilot.ts";
import type { SdkClientFolders } from "../../src/agent/copilot.ts";
import type { CliIo } from "../../src/main.ts";
import { createScriptedSdk } from "./scripted-sdk.ts";
import type { ScriptedSdk, ScriptedSdkOptions } from "./scripted-sdk.ts";
import { assertPortReleased, onFreePort } from "./server-fixture.ts";
import { CLIENT_ID, NO_GITHUB } from "./sign-in.ts";
import { OWNER_ID } from "./store-records.ts";

/** The owner and GitHub settings runCli needs, pointing at no GitHub; tests override the URLs with a fake's. */
export const GITHUB_ENV: Record<string, string> = {
  ARCHON_OWNER_GITHUB_ID: String(OWNER_ID),
  ARCHON_GITHUB_CLIENT_ID: CLIENT_ID,
  ARCHON_GITHUB_OAUTH_URL: NO_GITHUB,
  ARCHON_GITHUB_API_URL: NO_GITHUB,
};

function occupy(port: number): Promise<Server> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => resolvePromise(server));
  });
}

/** A port in the test range held by a plain listener until released. */
export async function occupiedPort(): Promise<{ port: number; release(): Promise<void> }> {
  const { port, value } = await onFreePort(occupy);
  return {
    port,
    async release() {
      await new Promise<void>((r) => value.close(() => r()));
      await assertPortReleased(port);
    },
  };
}

/** A port in range that is free right now (released before returning). */
export async function freePort(): Promise<number> {
  const held = await occupiedPort();
  await held.release();
  return held.port;
}

export interface FakeIo extends CliIo {
  printed: string[];
  /** Lines to stderr, but for the capacity line. */
  failed: string[];
  /** Main's `capacity: …` start line (C-01), kept apart from the problems in `failed`. */
  capacity: string[];
  exits: number[];
  /** The folders each created adapter got, its scripted SDK, and whether it was closed. */
  agents: Array<{ folders: SdkClientFolders; sdk: ScriptedSdk; closed: boolean }>;
  stop?: () => void;
}

/** CLI I/O whose adapter is the real one over a scripted SDK (`sdk` scripts it); GITHUB_ENV unless `env` overrides it. */
export function fakeIo(env: Record<string, string | undefined>, sdk: ScriptedSdkOptions = {}): FakeIo {
  const io: FakeIo = {
    // PATH lets Main find git (C-12); everything else is the test's.
    env: { PATH: process.env.PATH, ...GITHUB_ENV, ...env },
    printed: [],
    failed: [],
    capacity: [],
    exits: [],
    agents: [],
    createAgent(folders) {
      const record = { folders, sdk: createScriptedSdk(sdk), closed: false };
      io.agents.push(record);
      const adapter = createCopilotAgent({ ...folders, createClient: record.sdk.createClient });
      return {
        openConversation: (open) => adapter.openConversation(open),
        async close() {
          record.closed = true;
          await adapter.close();
        },
      };
    },
    print: (line) => io.printed.push(line),
    fail: (line) => (line.startsWith("capacity: ") ? io.capacity : io.failed).push(line),
    onStop(handler) {
      io.stop = handler;
    },
    exit: (code) => io.exits.push(code),
  };
  return io;
}

/** Calls the registered stop handler (as Ctrl+C would) and waits for the exit code; once only. */
export async function stopCli(io: FakeIo): Promise<void> {
  if (!io.stop || io.exits.length > 0) return;
  io.stop();
  const deadline = Date.now() + 5000;
  while (io.exits.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
}
