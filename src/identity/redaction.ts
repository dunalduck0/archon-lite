const maxLength = 16_384;
const marker = '[REDACTED]';

const patterns: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, marker],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g, marker],
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, `Bearer ${marker}`],
  // Any key ending in password, token or secret (PGPASSWORD, session_token, client_secret) counts.
  // A quoted value is redacted whole, through any escape and to the end of the text if never closed.
  [/\b(\w*(?:password|token|secret)|device_code|user_code|code)(["']?\s*[:=]\s*)(?:"(?:[^"\\]|\\(?:[\s\S]|$))*(?:"|$)|'(?:[^'\\]|\\(?:[\s\S]|$))*(?:'|$)|[^\s"'&,;}]+)/gi, `$1$2${marker}`],
  [/\b(__Host-archon_[a-z]+=)[^\s;,]+/g, `$1${marker}`]
];

export class RedactionError extends Error {}

/** Removes credentials from text before it is stored or logged. Throws when the text cannot be checked. */
export function redact(text: string, secrets: readonly string[] = []): string {
  if (typeof text !== 'string' || text.length > maxLength) throw new RedactionError('content cannot be redacted');
  let result = text;
  for (const secret of secrets) {
    if (secret) result = result.split(secret).join(marker);
  }
  for (const [pattern, replacement] of patterns) result = result.replace(pattern, replacement);
  return result;
}

/** Writes a redacted log line, or withholds the content when redaction fails. */
export function redactedLogger(write: (line: string) => void = line => console.error(line)) {
  return (message: string, secrets: readonly string[] = []): void => {
    let line: string;
    try {
      line = redact(message, secrets);
    } catch {
      line = 'identity: log content withheld because redaction failed';
    }
    write(line);
  };
}
