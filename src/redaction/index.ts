import { redactJSON as libraryJSON, redactText as libraryText, type JsonValue, type RedactJSONOptions, type RedactTextOptions } from 'redact';

export { RedactionLimitError, type JsonValue, type RedactJSONOptions, type RedactTextOptions } from 'redact';

export const maxInputLength = 16_384;
export const maxDepth = 64;

function limit(value: number | undefined, maximum: number, name: string): number {
  if (value === undefined) return maximum;
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) throw new RangeError(`${name} is outside the supported range`);
  return value;
}

/** Redacts text once at the boundary, not artifact files. Exact secrets must be at least four UTF-16 code units. */
export function redactText(text: string, options: RedactTextOptions = {}): string {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  return libraryText(text, {
    maxInputLength: limit(options.maxInputLength, maxInputLength, 'maxInputLength'),
    ...(options.exactSecrets === undefined ? {} : { exactSecrets: options.exactSecrets })
  });
}

/** Checks decoded JSON before passing it to the library; never coerces or publishes invalid values. */
function decodedJSON(value: unknown): value is JsonValue {
  const active = new WeakSet<object>();
  const stack: Array<{ value: unknown } | { exit: object }> = [{ value }];
  while (stack.length) {
    const frame = stack.pop();
    if (!frame) break;
    if ('exit' in frame) {
      active.delete(frame.exit);
      continue;
    }
    const item = frame.value;
    if (item === null || typeof item === 'string' || typeof item === 'boolean') continue;
    if (typeof item === 'number' && Number.isFinite(item)) continue;
    if (typeof item !== 'object' || active.has(item)) return false;
    const array = Array.isArray(item);
    if (!array && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) return false;
    const descriptors = Object.getOwnPropertyDescriptors(item);
    const keys = Reflect.ownKeys(descriptors);
    if (array) {
      if (keys.length !== item.length + 1 || !keys.includes('length')) return false;
      for (let index = 0; index < item.length; index++) if (!Object.hasOwn(descriptors, index)) return false;
    }
    if (keys.some(key => typeof key !== 'string')) return false;
    active.add(item);
    stack.push({ exit: item });
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string') return false;
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) return false;
      stack.push({ value: descriptor.value });
    }
  }
  return true;
}

/** Redacts a decoded JSON tree, including exact secrets in keys, without mutating it. */
export function redactJSON(value: unknown, options: RedactJSONOptions = {}): JsonValue {
  const depth = limit(options.maxDepth, maxDepth, 'maxDepth');
  const length = limit(options.maxInputLength, maxInputLength, 'maxInputLength');
  if (!decodedJSON(value)) throw new TypeError('value must be decoded JSON');
  return libraryJSON(value, {
    maxInputLength: length,
    maxDepth: depth,
    ...(options.exactSecrets === undefined ? {} : { exactSecrets: options.exactSecrets })
  });
}

/** The legacy text convenience entry point for Identity and future Sessions callers. */
export function redact(text: string, secrets: readonly string[] = []): string {
  return redactText(text, { exactSecrets: secrets });
}

/** Logs only a redacted line. The fixed fallback never echoes errors or input. */
export function redactedLogger(
  write: (line: string) => void = line => console.error(line),
  withheld = 'log content withheld because redaction failed'
) {
  return (message: string, secrets: readonly string[] = []): void => {
    let line: string;
    try {
      line = redact(message, secrets);
    } catch {
      line = withheld;
    }
    write(line);
  };
}
