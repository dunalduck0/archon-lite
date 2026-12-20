export const REDACTED_MARKER = "[REDACTED]";
export const REDACTION_WITHHELD_MARKER = "[CONTENT WITHHELD: REDACTION FAILED]";

export class RedactionError extends Error {
  constructor(message = "Content redaction failed; raw content withheld.") {
    super(message);
    this.name = "RedactionError";
  }
}

export interface Redactor {
  redactText(input: string): string;
  redactForStorage(input: string): string;
  redactForLog(input: string): string;
  redactForDisplay(input: string): string;
}

export interface CreateRedactorOptions {
  readonly extraPatterns?: readonly RegExp[];
  readonly transform?: (input: string) => string;
}

export interface StreamingRedactor {
  push(delta: string): string;
  flush(): string;
  readonly emitted: string;
}

/**
 * Secret families covered by C-07 (fail-closed):
 * 1. PEM private keys (complete and unterminated blocks)
 * 2. Credentialed database / broker URLs (scheme://user:pass@host)
 * 3. GitHub tokens (ghp_, gho_, ghu_, ghs_, ghr_, github_pat_)
 * 4. Bearer tokens
 * 5. JWTs (3-segment base64url starting with eyJ)
 * 6. AWS access key IDs and common API keys (sk-, sk_live_, sk_test_, xox*, AIza)
 * 7. Key-value secrets (token=, secret=, api_key=, apikey=, password= with = or :)
 */
const BUILTIN_SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|[\s\S]*)/g,
  /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql):\/\/[^\s"'<>@]+:[^\s"'<>@]+@[^\s"'<>]+/gi,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{8,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi,
  /\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g,
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}\b/g,
  /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35})\b/g,
  /\b[A-Za-z0-9_-]*(?:token|secret|password|apikey|api_key)\s*[=:]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;)'"]+)/gi,
];

const PEM_BEGIN_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g;
const PEM_END_RE = /-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const TRAILING_MULTI_TOKEN_TRIGGER_RE =
  /(?:\bBearer\s+|\b[A-Za-z0-9_-]*(?:token|secret|password|apikey|api_key)\s*(?:[=:]\s*(?:["'][^"'\r\n]*)?)?)$/i;

function applyPatterns(
  input: string,
  patterns: readonly RegExp[],
  transform?: (input: string) => string,
): string {
  if (typeof input !== "string") {
    throw new RedactionError("Redaction input must be a string.");
  }
  try {
    let result = input;
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      result = result.replace(pattern, REDACTED_MARKER);
    }
    if (transform !== undefined) {
      result = transform(result);
    }
    if (typeof result !== "string") {
      throw new RedactionError("Redaction transform returned non-string output.");
    }
    return result;
  } catch (error) {
    if (error instanceof RedactionError) {
      throw error;
    }
    throw new RedactionError();
  }
}

export function createRedactor(options: CreateRedactorOptions = {}): Redactor {
  const patterns: readonly RegExp[] =
    options.extraPatterns && options.extraPatterns.length > 0
      ? [...BUILTIN_SECRET_PATTERNS, ...options.extraPatterns]
      : BUILTIN_SECRET_PATTERNS;
  const transform = options.transform;

  const redact = (input: string): string => applyPatterns(input, patterns, transform);

  return {
    redactText(input: string): string {
      return redact(input);
    },
    redactForStorage(input: string): string {
      return redact(input);
    },
    redactForLog(input: string): string {
      return redact(input);
    },
    redactForDisplay(input: string): string {
      try {
        return redact(input);
      } catch {
        return REDACTION_WITHHELD_MARKER;
      }
    },
  };
}

export const defaultRedactor: Redactor = createRedactor();

export function redactText(input: string): string {
  return defaultRedactor.redactText(input);
}

export function redactForStorage(input: string): string {
  return defaultRedactor.redactForStorage(input);
}

export function redactForLog(input: string): string {
  return defaultRedactor.redactForLog(input);
}

export function redactForDisplay(input: string): string {
  return defaultRedactor.redactForDisplay(input);
}

export function formatSafeErrorForLog(
  error: unknown,
  fallback = "Operation failed (diagnostic withheld).",
  redactor: Redactor = defaultRedactor,
): string {
  const raw = error instanceof Error ? error.message : String(error);
  try {
    return redactor.redactForLog(raw);
  } catch {
    return fallback;
  }
}

/**
 * Finds the longest prefix length of `raw` whose redacted form is provably stable
 * regardless of what characters are appended later in the stream.
 */
function findSafeRawPrefixEnd(raw: string): number {
  let limit = raw.length;

  // If there is an unterminated PEM private key block, never emit at or past its BEGIN marker.
  PEM_BEGIN_RE.lastIndex = 0;
  let lastBegin = -1;
  let match: RegExpExecArray | null;
  while ((match = PEM_BEGIN_RE.exec(raw)) !== null) {
    lastBegin = match.index;
  }
  if (lastBegin >= 0) {
    PEM_END_RE.lastIndex = lastBegin;
    const endMatch = PEM_END_RE.exec(raw);
    if (endMatch === null) {
      limit = Math.min(limit, lastBegin);
    }
  }

  // Also check for an incomplete "-----BEGIN" header that hasn't finished "PRIVATE KEY-----" yet.
  const partialBeginIdx = raw.lastIndexOf("-----BEGIN", limit);
  if (partialBeginIdx >= 0) {
    PEM_END_RE.lastIndex = partialBeginIdx;
    const endMatch = PEM_END_RE.exec(raw);
    if (endMatch === null || endMatch.index >= limit) {
      limit = Math.min(limit, partialBeginIdx);
    }
  }

  // Walk backwards across whitespace boundaries until the prefix does not end in a
  // multi-token secret trigger (e.g. "Bearer ", "token = ", "api_key: \"...").
  let candidateEnd = limit;
  while (candidateEnd > 0) {
    let wsIdx = candidateEnd - 1;
    while (wsIdx >= 0 && !/\s/.test(raw[wsIdx]!)) {
      wsIdx -= 1;
    }
    if (wsIdx < 0) {
      return 0;
    }
    const prefixEnd = wsIdx + 1;
    const prefix = raw.slice(0, prefixEnd);
    if (!TRAILING_MULTI_TOKEN_TRIGGER_RE.test(prefix)) {
      return prefixEnd;
    }
    candidateEnd = wsIdx;
    while (candidateEnd > 0 && /\s/.test(raw[candidateEnd - 1]!)) {
      candidateEnd -= 1;
    }
  }

  return 0;
}

export function createStreamingRedactor(redactor: Redactor = defaultRedactor): StreamingRedactor {
  let rawAccumulated = "";
  let emittedContent = "";

  return {
    get emitted(): string {
      return emittedContent;
    },

    push(delta: string): string {
      if (typeof delta !== "string") {
        throw new RedactionError("Streaming redaction delta must be a string.");
      }
      if (delta.length === 0) {
        return "";
      }

      rawAccumulated += delta;
      // Validate full accumulated buffer through redactor immediately (fail-closed).
      redactor.redactForStorage(rawAccumulated);

      const safeRawEnd = findSafeRawPrefixEnd(rawAccumulated);
      if (safeRawEnd === 0) {
        return "";
      }

      const safeRedacted = redactor.redactForStorage(rawAccumulated.slice(0, safeRawEnd));
      if (safeRedacted.length <= emittedContent.length) {
        return "";
      }
      if (!safeRedacted.startsWith(emittedContent)) {
        throw new RedactionError("Streaming redaction prefix stability check failed.");
      }
      const nextDelta = safeRedacted.slice(emittedContent.length);
      emittedContent = safeRedacted;
      return nextDelta;
    },

    flush(): string {
      if (rawAccumulated.length === 0) {
        return "";
      }
      const finalRedacted = redactor.redactForStorage(rawAccumulated);
      if (finalRedacted.length <= emittedContent.length) {
        return "";
      }
      if (!finalRedacted.startsWith(emittedContent)) {
        throw new RedactionError("Streaming redaction flush stability check failed.");
      }
      const remaining = finalRedacted.slice(emittedContent.length);
      emittedContent = finalRedacted;
      return remaining;
    },
  };
}
