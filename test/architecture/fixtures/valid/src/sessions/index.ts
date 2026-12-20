import { createClient } from "../copilot-adapter/index.ts";
import { initGitHub } from "../github/index.ts";
import { createIdentity } from "../identity/index.ts";

export function initSessions(token: string) {
  createIdentity();
  initGitHub();
  return createClient(token);
}
