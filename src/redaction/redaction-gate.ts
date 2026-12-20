import { redactSensitive } from '../shared/index.js';

export const WITHHELD_PLACEHOLDER = '[CONTENT WITHHELD: REDACTION FAILURE]';

export type RedactionTransform = (input: string) => string;

export interface RedactionGateOptions {
  readonly transform?: RedactionTransform;
}

export interface RedactionGateOutcome {
  readonly ok: boolean;
  readonly output: string;
  readonly withheld: boolean;
}

export interface RedactedLogEntry {
  readonly level: 'info' | 'warn' | 'error';
  readonly event: string;
  readonly message: string;
  readonly timestamp: string;
}

export type LogSink = (entry: RedactedLogEntry) => void;

export interface RedactedLogger {
  info(event: string, message: string): void;
  warn(event: string, message: string): void;
  error(event: string, message: string): void;
}

const EXTRA_SECRET_PATTERNS: readonly RegExp[] = [
  /([?&](?:access_token|refresh_token|client_secret|code|token)=)([^&\s'"<>]+)/gi,
  /(archon_session=)([^;\s'"<>]+)/gi,
];

function applyDefaultRedaction(input: string): string {
  let result = redactSensitive(input).redacted;
  for (const pattern of EXTRA_SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    result = result.replace(pattern, '$1[REDACTED]');
  }
  return result;
}

/**
 * Fail-closed redaction gate (INV-8).
 * Redacts secrets before logs or responses. If redaction throws or produces
 * an invalid result, withholds the original content unconditionally with no override.
 */
export function redactForOutput(
  input: string,
  options?: RedactionGateOptions,
): RedactionGateOutcome {
  const transform = options?.transform ?? applyDefaultRedaction;
  try {
    const redacted = transform(input);
    if (typeof redacted !== 'string') {
      return {
        ok: false,
        output: WITHHELD_PLACEHOLDER,
        withheld: true,
      };
    }
    return {
      ok: true,
      output: redacted,
      withheld: false,
    };
  } catch {
    return {
      ok: false,
      output: WITHHELD_PLACEHOLDER,
      withheld: true,
    };
  }
}

export function createRedactedLogger(
  sink: LogSink,
  options?: RedactionGateOptions,
): RedactedLogger {
  const write = (level: 'info' | 'warn' | 'error', event: string, rawMessage: string): void => {
    const outcome = redactForOutput(rawMessage, options);
    const safeEventOutcome = redactForOutput(event, options);
    sink({
      level,
      event: safeEventOutcome.ok ? safeEventOutcome.output : 'redaction_failure',
      message: outcome.output,
      timestamp: new Date().toISOString(),
    });
  };

  return {
    info: (event, message) => write('info', event, message),
    warn: (event, message) => write('warn', event, message),
    error: (event, message) => write('error', event, message),
  };
}
