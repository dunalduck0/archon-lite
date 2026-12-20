import { initGitHub } from "../github/index.ts";
import { initMemory } from "../memory/index.ts";
import { redact } from "../redaction/index.ts";
import { initSessions } from "../sessions/index.ts";

export function createTools() {
  initGitHub();
  initMemory();
  initSessions("token");
  return redact("tools");
}
