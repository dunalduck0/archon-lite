import { RedactionLimitError, redactJSON as libraryJSON, redactText as libraryText, type JsonValue, type RedactJSONOptions, type RedactTextOptions } from 'redact';

export { RedactionLimitError, type JsonValue, type RedactJSONOptions, type RedactTextOptions } from 'redact';

export const maxInputLength = 16_384;
export const maxDepth = 64;
const maxWork = maxInputLength;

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

/** Validates and bounds decoded JSON before the library traverses it again. */
function decodedJSON(value: unknown, length: number, depth: number): value is JsonValue {
  const active = new WeakSet<object>();
  const stack: Array<{ value: unknown; depth: number } | { value: object; keys: string[]; index: number; depth: number }> = [{ value, depth: 0 }];
  let used = 0;
  let work = 0;
  function count(size: number): void {
    used += size;
    if (used > length) throw new RedactionLimitError('Input exceeds maxInputLength');
  }
  function visit(): void {
    if (++work > maxWork) throw new RedactionLimitError('Input exceeds redaction work limit');
  }
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (!frame) break;
    if ('keys' in frame) {
      const key = frame.keys[frame.index++];
      if (key === undefined) {
        active.delete(frame.value);
        stack.pop();
        continue;
      }
      const array = Array.isArray(frame.value);
      if (array && key === 'length') continue;
      if (array && key !== String(frame.index - 1)) return false;
      visit();
      if (frame.depth >= depth) throw new RedactionLimitError('Input exceeds maxDepth');
      if (!array) count(key.length);
      const descriptor = Object.getOwnPropertyDescriptor(frame.value, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) return false;
      stack.push({ value: descriptor.value, depth: frame.depth + 1 });
      continue;
    }
    stack.pop();
    visit();
    const item = frame.value;
    if (typeof item === 'string') {
      count(item.length);
      continue;
    }
    if (item === null || typeof item === 'boolean') continue;
    if (typeof item === 'number' && Number.isFinite(item)) continue;
    if (typeof item !== 'object' || active.has(item)) return false;
    const array = Array.isArray(item);
    const prototype = Object.getPrototypeOf(item);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false;
    if (Object.getOwnPropertySymbols(item).length) return false;
    if (array && item.length >= maxWork) throw new RedactionLimitError('Input exceeds redaction work limit');
    const keys = Object.getOwnPropertyNames(item);
    if (keys.length > maxWork) throw new RedactionLimitError('Input exceeds redaction work limit');
    if (array) {
      if (keys.length !== item.length + 1 || !keys.includes('length')) return false;
    }
    active.add(item);
    stack.push({ value: item, keys, index: 0, depth: frame.depth });
  }
  return true;
}

/** Redacts a decoded JSON tree, including exact secrets in keys, without mutating it. */
export function redactJSON(value: unknown, options: RedactJSONOptions = {}): JsonValue {
  const depth = limit(options.maxDepth, maxDepth, 'maxDepth');
  const length = limit(options.maxInputLength, maxInputLength, 'maxInputLength');
  if (!decodedJSON(value, length, depth)) throw new TypeError('value must be decoded JSON');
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
