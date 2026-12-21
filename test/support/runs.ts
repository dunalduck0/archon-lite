// Sessions' admission (C-03) for unit tests: each call gets a fresh request ID unless a test
// gives one, and an accepted run is returned with its session ID as `id`; and when a session page has settled.
import { randomUUID } from "node:crypto";
import type { AcceptedRun, Sessions } from "../../src/sessions/sessions.ts";

/** An accepted run, with its session's ID also as `id`. */
export type Accepted = AcceptedRun & { id: string };

function accepted(result: AcceptedRun | string, what: string): Accepted {
  if (typeof result === "string") throw new Error(`${what} was not accepted: ${result}`);
  return { ...result, id: result.sessionId };
}

/** Creates a session whose first run is `prompt`; fails the test unless it is accepted. */
export async function createRun(sessions: Sessions, prompt: string, authorId: number, repository?: string, requestId = randomUUID()): Promise<Accepted> {
  return accepted(await sessions.create(prompt, authorId, repository, requestId), "create");
}

/** Queues `prompt` as a run of the session; fails the test unless it is accepted. */
export async function sendRun(sessions: Sessions, id: string, prompt: string, senderId: number, requestId = randomUUID()): Promise<Accepted> {
  return accepted(await sessions.send(id, prompt, senderId, requestId), "send");
}

/** A session page whose runs have all ended: none queued, waiting for capacity or running (C-02). */
export function runsEnded(body: string): boolean {
  return !body.includes("Copilot is replying") && !/class="session-status state-(queued|waiting-capacity|running)"/.test(body);
}
