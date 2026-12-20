import { createIdentity } from "../identity/index.ts";
import { initSessions } from "../sessions/index.ts";

export function startWeb(token: string) {
  createIdentity();
  return initSessions(token);
}
