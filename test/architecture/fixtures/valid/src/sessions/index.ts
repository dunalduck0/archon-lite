import { createClient } from "../copilot-adapter/index.ts";

export function initSessions(token: string) {
  return createClient(token);
}
