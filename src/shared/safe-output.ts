import { redactSensitive, type RedactionResult } from './redaction.js';

export const WITHHELD_CONTENT_MARKER = '[CONTENT WITHHELD: REDACTION FAILURE]' as const;

export type RedactorFn = (input: string) => RedactionResult;

export interface SafeRedactionSuccess {
  readonly ok: true;
  readonly text: string;
  readonly redactionCount: number;
}

export interface SafeRedactionFailure {
  readonly ok: false;
  readonly text: typeof WITHHELD_CONTENT_MARKER;
}

export type SafeRedactionOutcome = SafeRedactionSuccess | SafeRedactionFailure;

export interface SafeRedactOptions {
  readonly redactor?: RedactorFn;
}

/**
 * Redact secrets fail-closed. If redaction throws or returns an invalid result,
 * the entire input is withheld. No caller or user override is ever accepted.
 */
export function safeRedact(
  input: string,
  options?: SafeRedactOptions,
): SafeRedactionOutcome {
  const redactor = options?.redactor ?? redactSensitive;
  try {
    const result = redactor(input);
    if (!result || typeof result.redacted !== 'string') {
      return { ok: false, text: WITHHELD_CONTENT_MARKER };
    }
    return {
      ok: true,
      text: result.redacted,
      redactionCount: typeof result.redactionCount === 'number' ? result.redactionCount : 0,
    };
  } catch {
    return { ok: false, text: WITHHELD_CONTENT_MARKER };
  }
}

export type SafeLogScalar = string | number | boolean | null;

export function safeRedactValue(
  value: unknown,
  options?: SafeRedactOptions,
): SafeLogScalar {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    return safeRedact(value, options).text;
  }
  try {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== 'string') {
      return WITHHELD_CONTENT_MARKER;
    }
    return safeRedact(serialized, options).text;
  } catch {
    return WITHHELD_CONTENT_MARKER;
  }
}

const SENSITIVE_FIELD_KEY_PATTERN =
  /(?:authorization|cookie|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|capability[_-]?token|client[_-]?secret|auth[_-]?token|private[_-]?key|db[_-]?password|pgpassword|password|secret|token|session)$/i;

export function safeRedactRecord(
  record: Readonly<Record<string, unknown>>,
  options?: SafeRedactOptions,
): Readonly<Record<string, SafeLogScalar>> {
  const out: Record<string, SafeLogScalar> = {};
  for (const [key, value] of Object.entries(record)) {
    const safeKey = safeRedact(key, options).text;
    if (SENSITIVE_FIELD_KEY_PATTERN.test(key)) {
      const check = safeRedact('[REDACTED]', options);
      out[safeKey] = check.ok ? '[REDACTED]' : WITHHELD_CONTENT_MARKER;
    } else {
      out[safeKey] = safeRedactValue(value, options);
    }
  }
  return out;
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function safeHtmlText(input: string, options?: SafeRedactOptions): string {
  const outcome = safeRedact(input, options);
  return escapeHtml(outcome.text);
}

export type LogLevel = 'info' | 'warn' | 'error';

export interface SafeLogEntry {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly event: string;
  readonly fields: Readonly<Record<string, SafeLogScalar>>;
}

export interface SafeLogger {
  log(level: LogLevel, event: string, fields?: Readonly<Record<string, unknown>>): void;
  info(event: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(event: string, fields?: Readonly<Record<string, unknown>>): void;
  error(event: string, fields?: Readonly<Record<string, unknown>>): void;
}

export interface SafeLoggerOptions {
  readonly sink?: (line: string) => void;
  readonly redactor?: RedactorFn;
  readonly clock?: () => string;
}

export function createSafeLogger(options?: SafeLoggerOptions): SafeLogger {
  const sink = options?.sink ?? ((line: string) => console.log(line));
  const redactOpts: SafeRedactOptions | undefined = options?.redactor
    ? { redactor: options.redactor }
    : undefined;
  const clock = options?.clock ?? (() => new Date().toISOString());

  function log(
    level: LogLevel,
    event: string,
    fields?: Readonly<Record<string, unknown>>,
  ): void {
    const safeEvent = safeRedact(event, redactOpts).text;
    const safeFields = fields ? safeRedactRecord(fields, redactOpts) : {};
    const entry: SafeLogEntry = {
      timestamp: clock(),
      level,
      event: safeEvent,
      fields: safeFields,
    };
    sink(JSON.stringify(entry));
  }

  return {
    log,
    info: (event, fields) => log('info', event, fields),
    warn: (event, fields) => log('warn', event, fields),
    error: (event, fields) => log('error', event, fields),
  };
}
