import { randomBytes } from 'node:crypto';
import type { ProviderFixture } from '../src/server/identity-gate.ts';

export type FixtureResult = {
  subject?: string;
  pause?: (signal: AbortSignal) => Promise<void>;
};

export function scriptedProvider(next: () => FixtureResult | undefined) {
  const codes = new Map<string, {
    authorization: Parameters<ProviderFixture['authorize']>[0]; result: FixtureResult;
  }>();
  const provider: ProviderFixture = {
    authorize(authorization, signal) {
      const result = next();
      if (!result || codes.size >= 16) return;
      let code: string;
      do { code = randomBytes(32).toString('base64url'); } while (codes.has(code));
      codes.set(code, { authorization, result });
      signal.addEventListener('abort', () => { codes.delete(code); }, { once: true });
      return code;
    },
    async exchange(code, authorization, signal) {
      const matched = codes.get(code);
      if (!matched || matched.authorization !== authorization || signal.aborted) return undefined;
      codes.delete(code);
      await matched.result.pause?.(signal);
      return matched.result.subject;
    },
  };
  return { provider, outstanding: () => codes.size };
}
