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
  quoted?: boolean;
}

const REDACTED_MARKER = '[REDACTED]';

const credentialFields = new Set([
  'authorization', 'proxyauthorization', 'password', 'pgpassword', 'dbpassword', 'secret', 'clientsecret',
  'apikey', 'xapikey', 'privatekey', 'token', 'accesstoken', 'refreshtoken', 'authtoken', 'capabilitytoken',
  'idtoken', 'csrftoken', 'githubtoken', 'cookie', 'setcookie', 'sessioncookie', 'credential', 'credentials',
  'authorizationheader', 'privatekeypem', 'accesstokenvalue',
]);

function credentialField(name: string): boolean {
  const words = name.replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  // Allow a namespace prefix, but never match a credential inside a counter or flag.
  return credentialFields.has(words.join('')) ||
    [1, 2, 3].some(size => credentialFields.has(words.slice(-size).join('')));
}

// Limit restart points for the segmented key rule, including across chunk boundaries.
function checkSegments(value: string): void {
  for (const [identifier] of value.matchAll(/[A-Za-z0-9_-]+/g)) {
    if (identifier.length > 128 && (identifier.match(/[A-Za-z0-9][_-]/g)?.length ?? 0) > 64) {
      throw new RangeError('Too many identifier segments.');
    }
  }
}

function buffer(parts: readonly string[]) {
  if (!Array.isArray(parts) || parts.length > 4096) throw new RangeError('Invalid field count.');
  let remaining = 65536;
  const chunks: string[] = [];
  const count = parts.length;
  for (let i = 0; i < count; i++) {
    const part = parts[i];
    if (typeof part !== 'string' || part.length > remaining) throw new RangeError('Invalid field size.');
    remaining -= Buffer.byteLength(part);
    if (remaining < 0) throw new RangeError('Invalid field size.');
    chunks.push(part);
  }
  const value = chunks.join('');
  checkSegments(value);
  return { value, chunks };
}

interface PatternRule {
  readonly category: string;
  readonly createRegex: () => RegExp;
  readonly wordStart?: boolean;
  /** When present, group 1 captures the prefix immediately before the value. */
  readonly valueGroup?: number;
}

const REDACTION_RULES: readonly PatternRule[] = [
  {
    category: 'pem_private_key',
    createRegex: () =>
      /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]{1,16384}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/g,
  },
  {
    category: 'url_userinfo_credentials',
    wordStart: true,
    createRegex: () =>
      /((?:https?|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/)([^\s/@]{1,256})@/gi,
    valueGroup: 2,
  },
  {
    category: 'github_token',
    wordStart: true,
    createRegex: () =>
      /(?:gh[pousr]_[A-Za-z0-9_]{20,255}|github_pat_[A-Za-z0-9_]{20,255})\b/g,
  },
  {
    category: 'api_secret_key',
    wordStart: true,
    createRegex: () => /sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,256}\b/g,
  },
  {
    category: 'aws_access_key',
    wordStart: true,
    createRegex: () => /(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    category: 'slack_token',
    wordStart: true,
    createRegex: () => /xox[baprs]-[0-9A-Za-z-]{10,200}\b/g,
  },
  {
    category: 'jwt_token',
    wordStart: true,
    createRegex: () =>
      /eyJ[A-Za-z0-9_-]{10,1024}\.eyJ[A-Za-z0-9_-]{10,1024}\.[A-Za-z0-9_-]{10,1024}\b/g,
  },
  {
    category: 'json_secret_field',
    createRegex: () =>
      /("([^"\\]+)"\s*:\s*")((?:\\[\s\S]|[^"\\])+)/g,
    valueGroup: 3,
  },
  {
    category: 'authorization_header',
    wordStart: true,
    createRegex: () =>
      /(Authorization\s*:\s*(?:Bearer|Basic|Token)\s+)([^\s'"`,;]+)/gi,
    valueGroup: 2,
  },
];

// Read the value only after classifying its name. An unrelated assignment
// must not consume a later credential, or make a long identifier quadratic.
function assignments(input: string, fieldStarts?: ReadonlySet<number>): RawMatch[] {
  const matches: RawMatch[] = [];
  const value = /"((?:\\[\s\S]|[^"\\])+)|'((?:\\[\s\S]|[^'\\])+)|([^\s'"`,;}{[\]]+)/y;
  for (const match of input.matchAll(/(?<![a-z0-9_-])([a-z0-9_-]+)\s*[:=]\s*/gi)) {
    if (match.index < value.lastIndex) continue;
    const name = match[1] ?? '';
    let sensitive = credentialField(name);
    // An earlier field can be immediately adjacent to this key. Only
    // reconsider actual field starts within the maximum identifier size.
    if (fieldStarts && !sensitive) {
      for (let i = Math.max(1, name.length - 512); i < name.length; i++) {
        if (fieldStarts.has(match.index + i) && credentialField(name.slice(i))) {
          sensitive = true;
          break;
        }
      }
    }
    if (!sensitive) continue;
    value.lastIndex = match.index + match[0].length;
    const found = value.exec(input);
    if (!found) continue;
    const secret = found[1] ?? found[2] ?? found[3];
    if (!secret || secret === REDACTED_MARKER) continue;
    // Preserve the scheme; the header rule masks its entire credential.
    if (/authorization$/i.test(name) && /^(?:Bearer|Basic|Token)$/i.test(secret)) continue;
    matches.push({ start: value.lastIndex - secret.length, end: value.lastIndex,
      category: 'generic_secret_kv', quoted: found[3] === undefined });
  }
  return matches;
}

function findMatches(input: string, fieldStarts?: ReadonlySet<number>, complete?: readonly RawMatch[]): RawMatch[] {
  // Block already complete values only for their own detector. Equal-width
  // delimiters preserve offsets and leave other split matches detectable.
  function source(category: string) {
    if (!complete?.length) return input;
    let result = '';
    let cursor = 0;
    for (const span of complete) {
      if (span.category !== category) continue;
      result += input.slice(cursor, span.start) + ';'.repeat(span.end - span.start);
      cursor = span.end;
    }
    return result + input.slice(cursor);
  }
  const rawMatches = assignments(source('generic_secret_kv'), fieldStarts);

  for (const rule of REDACTION_RULES) {
    const text = source(rule.category);
    const regex = rule.createRegex();
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      // Adjacent fields can end in a word character. Respect field starts
      // without inserting bytes into a split token.
      if (rule.wordStart && /\w/.test(text.charAt(match.index - 1)) && !fieldStarts?.has(match.index)) {
        regex.lastIndex = match.index + 1;
        continue;
      }
      if (rule.category === 'json_secret_field' && !credentialField(match[2] ?? '')) continue;
      let start = match.index;
      let end = match.index + match[0].length;
      if (rule.valueGroup !== undefined) {
        const groupText = match[rule.valueGroup];
        if (!groupText || groupText === REDACTED_MARKER) continue;
        start += match[1]?.length ?? 0;
        // A header's unquoted value can consume brackets. Stop at a
        // previously masked field, without skipping a following header.
        if (rule.category === 'authorization_header' && groupText.startsWith(REDACTED_MARKER) &&
            fieldStarts?.has(start + REDACTED_MARKER.length)) {
          regex.lastIndex = start + REDACTED_MARKER.length;
          continue;
        }
        end = start + groupText.length;
      }

      if (end > start) {
        rawMatches.push({ start, end, category: rule.category, quoted: rule.category === 'json_secret_field' });
      }
    }
  }

  return rawMatches;
}

function merge(rawMatches: RawMatch[]): RawMatch[] {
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

  return merged;
}

/** A chunk list is one complete field. Never emit a partial match or an unchecked tail. */
function redact(value: string | readonly string[]): RedactionResult {
  const input = typeof value === 'string' ? value : buffer(value).value;
  const merged = merge(findMatches(input));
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

// A continuation index joins the preceding chunk. Only the caller knows
// whether a token-shaped prefix is a complete sibling or part of a stream.
function fields(parts: readonly string[], continuations?: ReadonlySet<number>): string[] {
  const { value: input, chunks: values } = buffer(parts);
  if (values.length === 1) return [redact(input).redacted];
  const starts = new Set<number>();
  const runStarts = new Set<number>();
  const complete: RawMatch[] = [];
  const local: RawMatch[] = [];
  let offset = 0;
  let base = 0;
  values.forEach((value, i) => {
    starts.add(offset);
    runStarts.add(offset - base);
    const continues = i + 1 < values.length && continuations?.has(i + 1);
    const from = continues ? offset : base;
    offset += value.length;
    // Joining can erase a token's trailing word boundary. Check intermediate
    // chunks for tokens but not assignments (e.g. half a header scheme).
    for (const span of findMatches(input.slice(from, offset), continues ? undefined : runStarts)) {
      if (continues && span.category === 'generic_secret_kv') continue;
      span.start += from;
      span.end += from;
      local.push(span);
      // Quoted values may still be awaiting a closing quote in a sibling.
      if (!continues && span.end === offset && !span.quoted) complete.push(span);
    }
    if (continues) return;
    runStarts.clear();
    base = offset;
  });
  const matches = merge(local.concat(findMatches(input, starts, complete)));
  let index = 0;
  offset = 0;
  return values.map(value => {
    const start = offset;
    offset += value.length;
    let cursor = start;
    let result = '';
    while (cursor < offset) {
      const span = matches[index];
      if (!span || span.start >= offset) break;
      result += input.slice(cursor, Math.max(cursor, span.start)) + REDACTED_MARKER;
      cursor = Math.min(offset, span.end);
      if (span.end > offset) break;
      index++;
    }
    return result + input.slice(cursor, offset);
  });
}

export const redactSensitive = Object.assign(redact, { credentialField, fields });
