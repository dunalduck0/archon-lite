export interface RedactedSpan {
  readonly start: number;
  readonly end: number;
  readonly category: string;
}

export interface RedactionResult {
  readonly redacted: string;
  readonly redactionCount: number;
  readonly redactedSpans: readonly RedactedSpan[];
}

interface RawMatch {
  start: number;
  end: number;
  category: string;
}

const REDACTED_MARKER = '[REDACTED]';

interface PatternRule {
  readonly category: string;
  readonly createRegex: () => RegExp;
  /**
   * When present, group 1 MUST capture the leading prefix immediately before the
   * secret value, and one of `valueGroups` captures the secret value itself so
   * exact span offsets are computed without ambiguity (even when value == key).
   */
  readonly prefixGroup?: number;
  readonly valueGroups?: readonly number[];
}

const REDACTION_RULES: readonly PatternRule[] = [
  {
    category: 'pem_private_key',
    createRegex: () =>
      /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]{1,16384}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/g,
  },
  {
    category: 'url_userinfo_credentials',
    createRegex: () =>
      /(\b(?:https?|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/)([^\s/@]{1,256})@/gi,
    prefixGroup: 1,
    valueGroups: [2],
  },
  {
    category: 'github_token',
    createRegex: () =>
      /\b(?:gh[pousr]_[A-Za-z0-9_]{20,255}|github_pat_[A-Za-z0-9_]{20,255})\b/g,
  },
  {
    category: 'api_secret_key',
    createRegex: () => /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,256}\b/g,
  },
  {
    category: 'aws_access_key',
    createRegex: () => /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    category: 'slack_token',
    createRegex: () => /\bxox[baprs]-[0-9A-Za-z-]{10,200}\b/g,
  },
  {
    category: 'jwt_token',
    createRegex: () =>
      /\beyJ[A-Za-z0-9_-]{10,1024}\.eyJ[A-Za-z0-9_-]{10,1024}\.[A-Za-z0-9_-]{10,1024}\b/g,
  },
  {
    category: 'json_secret_field',
    createRegex: () =>
      /("(?:[A-Za-z0-9]+[_-])*(?:authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|capability[_-]?token|client[_-]?secret|auth[_-]?token|private[_-]?key|db[_-]?password|pgpassword|password|secret)"\s*:\s*")((?:\\.|[^"\\])+)"/gi,
    prefixGroup: 1,
    valueGroups: [2],
  },
  {
    category: 'authorization_header',
    createRegex: () =>
      /(\bAuthorization\s*:\s*(?:Bearer|Basic|Token)\s+)([^\s'"`,;]+)/gi,
    prefixGroup: 1,
    valueGroups: [2],
  },
  {
    category: 'generic_secret_kv',
    createRegex: () =>
      /(\b(?:[A-Za-z0-9]+[_-])*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|capability[_-]?token|client[_-]?secret|auth[_-]?token|private[_-]?key|db[_-]?password|pgpassword|password|secret|x-api-key)\s*[:=]\s*)(?:"((?:\\.|[^"\\])+)"|'((?:\\.|[^'\\])+)'|([^\s'"`,;}{[\]]+))/gi,
    prefixGroup: 1,
    valueGroups: [2, 3, 4],
  },
];

export function redactSensitive(input: string): RedactionResult {
  if (input.length === 0) {
    return {
      redacted: '',
      redactionCount: 0,
      redactedSpans: [],
    };
  }

  const rawMatches: RawMatch[] = [];

  for (const rule of REDACTION_RULES) {
    const regex = rule.createRegex();
    let match: RegExpExecArray | null;
    while ((match = regex.exec(input)) !== null) {
      let start = match.index;
      let end = match.index + match[0].length;
      if (rule.valueGroups !== undefined) {
        let groupText: string | undefined;
        let matchedGroupIndex = -1;
        for (const groupIdx of rule.valueGroups) {
          const candidate = match[groupIdx];
          if (candidate !== undefined && candidate.length > 0) {
            groupText = candidate;
            matchedGroupIndex = groupIdx;
            break;
          }
        }
        if (groupText === undefined || groupText === REDACTED_MARKER) {
          continue;
        }
        const prefixLen =
          rule.prefixGroup !== undefined ? (match[rule.prefixGroup]?.length ?? 0) : 0;
        // For quoted capture groups (e.g. generic_secret_kv groups 2 & 3), skip the opening quote char
        const quoteOffset =
          rule.category === 'generic_secret_kv' &&
          (matchedGroupIndex === 2 || matchedGroupIndex === 3)
            ? 1
            : 0;
        start = match.index + prefixLen + quoteOffset;
        end = start + groupText.length;
      } else if (match[0] === REDACTED_MARKER) {
        continue;
      }

      if (end > start) {
        rawMatches.push({ start, end, category: rule.category });
      }
    }
  }

  if (rawMatches.length === 0) {
    return {
      redacted: input,
      redactionCount: 0,
      redactedSpans: [],
    };
  }

  rawMatches.sort((a, b) => a.start - b.start || b.end - a.end);

  const merged: RawMatch[] = [];
  for (const current of rawMatches) {
    const previous = merged[merged.length - 1];
    if (!previous || current.start >= previous.end) {
      merged.push({ ...current });
    } else if (current.end > previous.end) {
      previous.end = current.end;
    }
  }

  let output = '';
  let cursor = 0;
  const spans: RedactedSpan[] = [];

  for (const interval of merged) {
    output += input.slice(cursor, interval.start);
    const outStart = output.length;
    output += REDACTED_MARKER;
    const outEnd = output.length;
    spans.push({
      start: outStart,
      end: outEnd,
      category: interval.category,
    });
    cursor = interval.end;
  }
  output += input.slice(cursor);

  return {
    redacted: output,
    redactionCount: spans.length,
    redactedSpans: spans,
  };
}

export const WITHHELD_CONTENT = '[CONTENT WITHHELD: REDACTION UNAVAILABLE]';

export type RedactorFn = (input: string) => RedactionResult;

export interface SafeRedactionResult {
  readonly text: string;
  readonly withheld: boolean;
  readonly redactionCount: number;
}

export function redactOrWithhold(
  input: string,
  redactor: RedactorFn = redactSensitive,
): SafeRedactionResult {
  try {
    const result = redactor(input);
    if (
      !result ||
      typeof result !== 'object' ||
      typeof result.redacted !== 'string' ||
      typeof result.redactionCount !== 'number' ||
      !Number.isInteger(result.redactionCount) ||
      result.redactionCount < 0
    ) {
      return { text: WITHHELD_CONTENT, withheld: true, redactionCount: 0 };
    }
    return {
      text: result.redacted,
      withheld: false,
      redactionCount: result.redactionCount,
    };
  } catch {
    return { text: WITHHELD_CONTENT, withheld: true, redactionCount: 0 };
  }
}

export interface LogEntry {
  readonly level: 'info' | 'warn' | 'error';
  readonly event: string;
  readonly message: string;
  readonly withheld: boolean;
  readonly timestamp: string;
}

export interface SafeLogger {
  info(event: string, message: string): void;
  warn(event: string, message: string): void;
  error(event: string, message: string): void;
}

export function createSafeLogger(
  sink: (entry: LogEntry) => void,
  redactor: RedactorFn = redactSensitive,
): SafeLogger {
  const emit = (level: LogEntry['level'], event: string, message: string): void => {
    const safeEvent = redactOrWithhold(event, redactor);
    const safeMessage = redactOrWithhold(message, redactor);
    sink({
      level,
      event: safeEvent.text,
      message: safeMessage.text,
      withheld: safeEvent.withheld || safeMessage.withheld,
      timestamp: new Date().toISOString(),
    });
  };
  return {
    info: (event, message) => emit('info', event, message),
    warn: (event, message) => emit('warn', event, message),
    error: (event, message) => emit('error', event, message),
  };
}
