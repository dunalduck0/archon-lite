import { redactText, redactedLogger as sharedLogger } from '../redaction/index.js';

export class RedactionError extends Error {}

/** Identity compatibility entry point. Content that cannot be checked is withheld. */
export function redact(text: string, secrets: readonly string[] = []): string {
  try {
    return redactText(text, { exactSecrets: secrets });
  } catch {
    throw new RedactionError('content cannot be redacted');
  }
}

/** Identity's log prefix is fixed; it never includes an error or unredacted input. */
export function redactedLogger(write: (line: string) => void = line => console.error(line)) {
  return sharedLogger(write, 'identity: log content withheld because redaction failed');
}
