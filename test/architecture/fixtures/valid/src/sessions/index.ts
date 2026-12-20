import { createClient } from "../copilot-adapter/index.ts";
import { createIdentity } from "../identity/index.ts";

export function initSessions(token: string) {
  createIdentity();
  return createClient(token);
}
