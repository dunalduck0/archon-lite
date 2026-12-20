import { createTools } from "./agent-tools/index.ts";
import { initGitHub } from "./github/index.ts";
import { createIdentity } from "./identity/index.ts";
import { initMemory } from "./memory/index.ts";
import { redact } from "./redaction/index.ts";
import { initSessions } from "./sessions/index.ts";
import { startWeb } from "./web/index.ts";

export function main() {
  createIdentity();
  initGitHub();
  initMemory();
  initSessions("token");
  createTools();
  redact("ok");
  return startWeb("token");
}
