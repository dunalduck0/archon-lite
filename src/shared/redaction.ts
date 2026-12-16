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
  readonly captureGroup?: number;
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
      /\b(?:https?|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/([^\s/@]{1,256})@/gi,
    captureGroup: 1,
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
      /"(?:authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|auth[_-]?token|private[_-]?key|db[_-]?password|pgpassword|password|secret)"\s*:\s*"((?:\\.|[^"\\]){1,2048})"/gi,
    captureGroup: 1,
  },
  {
    category: 'authorization_header',
    createRegex: () =>
      /\bAuthorization\s*:\s*(?:Bearer|Basic|Token)\s+([^\s'"`,;]{6,512})/gi,
    captureGroup: 1,
  },
  {
    category: 'generic_secret_kv',
    createRegex: () =>
      /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|auth[_-]?token|private[_-]?key|db[_-]?password|pgpassword|password|secret|x-api-key)\s*[:=]\s*['"]?([^\s'"`,;}{[\]]{6,512})/gi,
    captureGroup: 1,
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
      if (rule.captureGroup !== undefined) {
        const groupText = match[rule.captureGroup];
        if (groupText === undefined || groupText.length === 0) {
          continue;
        }
        if (groupText === REDACTED_MARKER) {
          continue;
        }
        const offsetInMatch = match[0].lastIndexOf(groupText);
        if (offsetInMatch < 0) {
          continue;
        }
        start = match.index + offsetInMatch;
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
