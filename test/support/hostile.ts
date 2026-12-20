// Shared hostile error material for A-05 checks: a fake token and a stack trace
// that must never reach pages, responses, history or logs.
export const FAKE_TOKEN = "ghp_FAKE_TEST_TOKEN_not_a_secret";
export const FAKE_STACK_FRAME = "at leakSecrets (C:\\Users\\someone\\.copilot\\auth-internal.js:13:37)";

/** A raw error whose message and stack carry the fake token and stack frame. */
export function hostileError(extra: Record<string, unknown> = {}): Error {
  const error = new Error(`request failed with Authorization: Bearer ${FAKE_TOKEN}`);
  error.stack = `Error: token ${FAKE_TOKEN}\n    ${FAKE_STACK_FRAME}`;
  return Object.assign(error, extra);
}

/** True if the text contains any of the hostile material. */
export function leaks(text: string): boolean {
  return text.includes(FAKE_TOKEN) || text.includes("leakSecrets") || text.includes("auth-internal.js");
}
