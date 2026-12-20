import { initSessions } from "../sessions/index.ts";

export function startWeb(token: string) {
  return initSessions(token);
}
