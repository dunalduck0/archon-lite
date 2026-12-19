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

const authorizationFields = new Set(['authorization', 'proxyauthorization', 'authorizationheader']);
const credentialFields = new Set([
  ...authorizationFields, 'password', 'pgpassword', 'dbpassword', 'secret', 'clientsecret',
  'apikey', 'xapikey', 'privatekey', 'token', 'accesstoken', 'refreshtoken', 'authtoken', 'capabilitytoken',
  'idtoken', 'csrftoken', 'githubtoken', 'cookie', 'setcookie', 'sessioncookie', 'credential', 'credentials',
  'privatekeypem', 'accesstokenvalue',
]);

function credentialName(name: string): string | undefined {
  const words = name.replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  // Allow a namespace prefix, but never match a credential inside a counter or flag.
  const full = words.join('');
  if (credentialFields.has(full)) return full;
  for (const size of [1, 2, 3]) {
    const suffix = words.slice(-size).join('');
    if (credentialFields.has(suffix)) return suffix;
  }
  return undefined;
}

function credentialField(name: string): boolean {
  return credentialName(name) !== undefined;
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
  const starts = new Set<number>();
  let offset = 0;
  const count = parts.length;
  for (let i = 0; i < count; i++) {
    const part = parts[i];
    if (typeof part !== 'string' || part.length > remaining) throw new RangeError('Invalid field size.');
    remaining -= Buffer.byteLength(part);
    if (remaining < 0) throw new RangeError('Invalid field size.');
    starts.add(offset);
    offset += part.length;
    chunks.push(part);
  }
  const value = chunks.join('');
  checkSegments(value);
  return { value, chunks, starts };
}

interface PatternRule {
  readonly category: string;
  readonly createRegex: (fields: boolean) => RegExp;
  readonly wordStart?: boolean;
  readonly minimumTail?: number;
  /** When present, group 1 captures the prefix immediately before the value. */
  readonly valueGroup?: number;
}

// Keep the native word boundary for ordinary text. For projections capture
// the bounded tail once so a field end inside that tail can also terminate it.
function token(category: string, prefix: RegExp, alphabet: RegExp, min: number, max = min,
  optionalTag?: RegExp): PatternRule {
  // An optional tag also consists of valid tail characters, so it can
  // contribute to the minimum when the shorter prefix alone matches.
  const pattern = `${prefix.source}(${optionalTag?.source ?? ''}${alphabet.source}{${min},${max}})`;
  return { category, wordStart: true, minimumTail: min,
    createRegex: fields => new RegExp(fields ? pattern : pattern + '\\b', 'g') };
}

interface Boundaries {
  readonly starts: ReadonlySet<number>;
  readonly independentEnds?: ReadonlySet<number>;
  readonly completeAssignments?: ReadonlyMap<number, number>;
}

function tokenEnd(input: string, minimum: number, maximum: number, ends: ReadonlySet<number>,
  independentEnds?: ReadonlySet<number>): number {
  let end = 0;
  // Independent values stop at the first complete match. Inside a stream
  // prefer the longest valid end, even if the greedy maximum bisects a word.
  for (let i = minimum; i <= maximum; i++) {
    const word = /\w/.test(input.charAt(i - 1));
    if (word && independentEnds?.has(i)) return i;
    if (word !== /\w/.test(input.charAt(i)) || (word && ends.has(i))) end = i;
  }
  return end;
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
  token('github_token', /(?:gh[pousr]_|github_pat_)/, /[A-Za-z0-9_]/, 20, 255),
  token('api_secret_key', /sk-/, /[A-Za-z0-9_-]/, 20, 256, /(?:proj-|ant-|live-|test-)?/),
  token('aws_access_key', /(?:AKIA|ASIA)/, /[0-9A-Z]/, 16),
  token('slack_token', /xox[baprs]-/, /[0-9A-Za-z-]/, 10, 200),
  token('jwt_token', /eyJ[A-Za-z0-9_-]{10,1024}\.eyJ[A-Za-z0-9_-]{10,1024}\./, /[A-Za-z0-9_-]/, 10, 1024),
  {
    category: 'json_secret_field',
    createRegex: () =>
      /("([^"\\]+)"\s*:\s*")((?:\\[\s\S]|[^"\\])+)/g,
    valueGroup: 3,
  },
];

// Read the value only after classifying its name. An unrelated assignment
// must not consume a later credential, or make a long identifier quadratic.
function assignments(input: string, fields?: Boundaries): RawMatch[] {
  const matches: RawMatch[] = [];
  const scheme = /(?:Bearer|Basic|Token)([ \t]*)/iy;
  const value = /"((?:\\[\s\S]|[^"\\])+)|'((?:\\[\s\S]|[^'\\])+)|([^\s'"`,;}{[\]]+)/y;
  for (const match of input.matchAll(/(?<![a-z0-9_-])([a-z0-9_-]+)\s*[:=]\s*/gi)) {
    const name = match[1] ?? '';
    // A previous value may be joined directly to the start of the next
    // key. Only inspect the portion not already consumed by that value.
    const consumed = Math.max(0, value.lastIndex - match.index);
    if (consumed >= name.length) continue;
    let key = consumed ? undefined : credentialName(name);
    // An earlier field can be immediately adjacent to this key. Only
    // reconsider actual field starts within the maximum identifier size.
    if (fields && !key) {
      for (let i = Math.max(1, consumed, name.length - 512); i < name.length && !key; i++) {
        if (fields.starts.has(match.index + i)) key = credentialName(name.slice(i));
      }
    }
    if (!key) continue;
    value.lastIndex = match.index + match[0].length;
    const authorization = authorizationFields.has(key);
    const category = authorization ? 'authorization_header' : 'generic_secret_kv';
    if (authorization) {
      scheme.lastIndex = value.lastIndex;
      const prefix = scheme.exec(input);
      const known = Boolean(prefix?.[1]);
      // A bare scheme ends at punctuation or an independent field, not
      // at a cut inside a stream. Only whitespace introduces a credential.
      if (prefix && !known && (scheme.lastIndex === input.length || fields?.independentEnds?.has(scheme.lastIndex) ||
          /['"\r\n,;}{)\]]/.test(input.charAt(scheme.lastIndex)))) {
        value.lastIndex = scheme.lastIndex;
        continue;
      }
      if (known) value.lastIndex = scheme.lastIndex;
      const start = value.lastIndex;
      const enclosing = input.charAt(match.index - 1);
      if (/['"]/.test(enclosing) && input.charAt(start) === enclosing) continue;
      if (!/['"]/.test(input.charAt(start))) {
        // Hide the entire unfamiliar scheme and its parameter, including
        // a quoted parameter, but leave the enclosing log/JSON quote intact.
        const stop = known ? /[\s'"`,;}{]/ : /[\r\n'",;}{]/;
        let innerQuote = '';
        let end = start;
        for (; end < input.length; end++) {
          if (end > start && fields?.independentEnds?.has(end)) break;
          const ch = input.charAt(end);
          if (ch === '\\' && /['"\\]/.test(input.charAt(end + 1)) && !fields?.independentEnds?.has(end + 1)) {
            end++;
          } else if (innerQuote) {
            if (ch === innerQuote) innerQuote = '';
          } else if (!known && /['"]/.test(ch) && ch !== enclosing && /[ \t]/.test(input.charAt(end - 1))) {
            innerQuote = ch;
          } else if (stop.test(ch)) break;
        }
        value.lastIndex = end;
        if (end > start && input.slice(start, end) !== REDACTED_MARKER) {
          matches.push({ start, end, category });
        }
        continue;
      }
    }
    // Do not extend an independently matched unquoted assignment. Quoted
    // spans start after their opening quote, so still scan for its close.
    const complete = fields?.completeAssignments?.get(value.lastIndex);
    if (complete !== undefined) {
      value.lastIndex = complete;
      continue;
    }
    const found = value.exec(input);
    if (!found) continue;
    const secret = found[1] ?? found[2] ?? found[3];
    if (!secret || secret === REDACTED_MARKER) continue;
    matches.push({ start: value.lastIndex - secret.length, end: value.lastIndex, category });
  }
  return matches;
}

function findMatches(input: string, fields?: Boundaries, tokenEnds = fields?.starts): RawMatch[] {
  const rawMatches = assignments(input, fields);

  for (const rule of REDACTION_RULES) {
    const regex = rule.createRegex(tokenEnds !== undefined);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(input)) !== null) {
      // Adjacent fields can end in a word character. Respect field starts
      // without inserting bytes into a split token.
      if (rule.wordStart && /\w/.test(input.charAt(match.index - 1)) && !fields?.starts.has(match.index)) {
        regex.lastIndex = match.index + 1;
        continue;
      }
      if (rule.category === 'json_secret_field' && !credentialField(match[2] ?? '')) continue;
      let start = match.index;
      let end = match.index + match[0].length;
      if (tokenEnds && rule.minimumTail !== undefined) {
        const minimum = end - (match[1]?.length ?? 0) + rule.minimumTail;
        end = tokenEnd(input, minimum, end, tokenEnds, fields?.independentEnds);
        regex.lastIndex = end || start + 1;
      }
      if (rule.valueGroup !== undefined) {
        const groupText = match[rule.valueGroup];
        if (!groupText || groupText === REDACTED_MARKER) continue;
        start += match[1]?.length ?? 0;
        end = start + groupText.length;
      }

      if (end > start) {
        rawMatches.push({ start, end, category: rule.category });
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
  const { value: input, starts } = typeof value === 'string' ? { value, starts: undefined } : buffer(value);
  const merged = merge(findMatches(input, undefined, starts));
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

/**
 * A continuation index joins the preceding chunk. Independent fields can
 * complete an incomplete match, but a complete value bounds the scan: an
 * opaque tail and a benign sibling are indistinguishable. Callers must put
 * a stream in one bounded chunk list, never scatter it across object fields.
 */
function fields(parts: readonly string[], continuations?: ReadonlySet<number>): string[] {
  const { value: input, chunks: values, starts } = buffer(parts);
  if (values.length === 1) return [redact(input).redacted];
  const independentEnds = new Set<number>();
  const runStarts = new Set<number>();
  const completeAssignments = new Map<number, number>();
  const local: RawMatch[] = [];
  let offset = 0;
  let base = 0;
  values.forEach((value, i) => {
    runStarts.add(offset - base);
    offset += value.length;
    if (i + 1 < values.length && continuations?.has(i + 1)) return;
    independentEnds.add(offset);
    for (const span of findMatches(input.slice(base, offset), { starts: runStarts })) {
      span.start += base;
      span.end += base;
      local.push(span);
      if (span.end === offset && span.category === 'generic_secret_kv') completeAssignments.set(span.start, offset);
    }
    runStarts.clear();
    base = offset;
  });
  const matches = merge(local.concat(findMatches(input, { starts, independentEnds, completeAssignments })));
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
