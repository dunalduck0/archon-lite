import { createIdentity } from "./identity/index.ts";
import { initSessions } from "./sessions/index.ts";
import { startWeb } from "./web/index.ts";

export function main() {
  createIdentity();
  initSessions("token");
  return startWeb("token");
}
