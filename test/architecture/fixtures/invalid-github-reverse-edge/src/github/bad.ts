import { initSessions } from "../sessions/index.ts";

export function bad() {
  return initSessions();
}
