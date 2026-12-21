import { addAbortSignal, type Readable } from 'node:stream';

const version = 1;
const header = 20;
export const promptLimit = 512;
const codes = { prepared: 1, prompt: 2, completed: 3, ambiguous: 4, refused: 5 };
type Frame = keyof typeof codes;
type Verdict = 'completed' | 'ambiguous' | 'refused';
const invalid = () => new Error('invalid attempt channel');
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function identity(attempt: string) {
  if (!/^[0-9a-f]{32}$/.test(attempt)) throw invalid();
  return Buffer.from(attempt, 'hex');
}

export function attemptFrame(attempt: string, type: 'prompt', prompt: string): Buffer;
export function attemptFrame(attempt: string, type: Exclude<Frame, 'prompt'>): Buffer;
export function attemptFrame(attempt: string, type: Frame, prompt?: string): Buffer {
  if (type === 'prompt' && (typeof prompt !== 'string' || !prompt.isWellFormed() || !prompt.trim() ||
      Buffer.byteLength(prompt) > promptLimit)) throw invalid();
  const body = type === 'prompt' && prompt !== undefined ? Buffer.from(prompt) : Buffer.alloc(0);
  const prefix = Buffer.alloc(header);
  prefix[0] = version;
  prefix[1] = codes[type];
  identity(attempt).copy(prefix, 2);
  prefix.writeUInt16BE(body.length, 18);
  return Buffer.concat([prefix, body]);
}

export function attemptReader(source: Readable, attempt: string, signal: AbortSignal) {
  const key = identity(attempt);
  const input = addAbortSignal(signal, source)[Symbol.asyncIterator]();
  let state: 'initial' | 'reading' | 'prepared' | 'closed' = 'initial';
  let data = Buffer.alloc(0);
  let ended = false;

  async function fill(length: number) {
    while (data.length < length && !ended) {
      signal.throwIfAborted();
      const { done, value } = await input.next();
      ended = done === true;
      if (!ended) {
        if (!Buffer.isBuffer(value) || data.length + value.length > header + promptLimit) throw invalid();
        data = Buffer.concat([data, value]);
      }
    }
    signal.throwIfAborted();
  }

  async function read(types: readonly Frame[], terminal: boolean) {
    try {
      await fill(header);
      if (data.length < header || data[0] !== version || !data.subarray(2, 18).equals(key)) throw invalid();
      const type = types.find(type => data[1] === codes[type]);
      const length = data.readUInt16BE(18);
      if (!type || (type === 'prompt' ? length < 1 || length > promptLimit : length !== 0)) throw invalid();
      await fill(header + length);
      if (data.length < header + length) throw invalid();
      const body = data.subarray(header, header + length);
      data = data.subarray(header + length);
      if (terminal) {
        // The sender half-closes. Check for duplicate or trailing frames before
        // acting on either a prompt or a successful verdict.
        await fill(1);
        if (!ended || data.length) throw invalid();
      }
      return { type, body };
    } catch {
      state = 'closed';
      source.destroy();
      throw invalid();
    }
  }

  return {
    async prepared() {
      if (state !== 'initial') throw invalid();
      state = 'reading';
      await read(['prepared'], false);
      // The runner cannot already have a verdict before receiving the prompt.
      if (data.length) {
        state = 'closed';
        source.destroy();
        throw invalid();
      }
      state = 'prepared';
    },
    async prompt() {
      if (state !== 'initial') throw invalid();
      state = 'closed';
      const { body } = await read(['prompt'], true);
      try {
        const prompt = utf8.decode(body);
        if (!prompt.trim()) throw invalid();
        return prompt;
      } catch {
        throw invalid();
      }
    },
    async verdict(): Promise<Verdict> {
      if (state !== 'prepared') throw invalid();
      state = 'closed';
      const { type } = await read(['completed', 'ambiguous', 'refused'], true);
      if (type === 'completed' || type === 'ambiguous' || type === 'refused') return type;
      throw invalid();
    },
  };
}
