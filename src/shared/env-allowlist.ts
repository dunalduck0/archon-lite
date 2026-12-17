import { ValidationError } from './errors.js';

export type ChildEnvProfile = 'sdk_cli';

export interface BuildMinimalChildEnvOptions {
  readonly profile: ChildEnvProfile;
}

const inherited = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM', 'TMPDIR', 'NODE_ENV'];

/** Limits inherited configuration, not the Linux privileges of the same-UID SDK. */
export function buildMinimalChildEnv(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  extraEnv: Readonly<Record<string, string>> = {},
  options: BuildMinimalChildEnvOptions,
): Record<string, string> {
  if (options?.profile !== 'sdk_cli') throw new ValidationError('Expected SDK CLI profile.');
  const result: Record<string, string> = {};
  for (const key of inherited) {
    const value = sourceEnv[key];
    if (typeof value === 'string' && value.length > 0) result[key] = value;
  }
  for (const [key, value] of Object.entries(extraEnv)) {
    if ((key !== 'COPILOT_HOME' && key !== 'COPILOT_CLI_PATH') ||
        typeof value !== 'string' || value.includes('\0')) {
      throw new ValidationError('Invalid SDK CLI environment override.');
    }
    result[key] = value;
  }
  return result;
}
