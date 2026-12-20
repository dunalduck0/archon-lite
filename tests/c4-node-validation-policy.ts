export const INDEX = 'sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f';
export const CHILD = 'sha256:315dfd2667ee8871f17e3ff68ceb3712a85c42f50356853103d1d341e7b5fb70';
export const IMAGE = `docker.io/library/node@${INDEX}`;

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function matchLocalImage(value: unknown): boolean {
  return record(value) && value.Id === CHILD && value.Os === 'linux' &&
    value.Architecture === 'amd64' && Array.isArray(value.RepoDigests) &&
    value.RepoDigests.some((digest: unknown) => digest === IMAGE || digest === `node@${INDEX}`);
}

export function matchOwnedImage(value: unknown): boolean {
  if (!record(value) || value.Image !== INDEX) return false;
  const descriptor = value.ImageManifestDescriptor;
  return record(descriptor) && descriptor.digest === CHILD && record(descriptor.platform) &&
    descriptor.platform.os === 'linux' && descriptor.platform.architecture === 'amd64';
}

export function matchOwnership(value: unknown, id: string, name: string): boolean {
  return /^[a-f0-9]{64}$/.test(id) && record(value) && value.Id === id && value.Name === `/${name}` &&
    record(value.Config) && record(value.Config.Labels) && value.Config.Labels['c4.validation.run'] === name;
}

export const runtimeLine = /^c4 runtime pass((?: [1-9]\d{0,15}){5})$/;
export const workStages = ['c4 smoke pass', 'c4 build pass', 'c4 test pass'] as const;

export function matchCompletion(exitCode: unknown, logs: string): boolean {
  const split = logs.indexOf('\n');
  return split >= 0 && exitCode === 0 && runtimeLine.test(logs.slice(0, split)) &&
    logs.slice(split + 1) === workStages.join('\n');
}

export async function confirmRemoval(readExactRows: () => Promise<string>): Promise<boolean> {
  return await readExactRows() === '';
}

export function matchGroupLimit(file: string, value: string, exact: boolean): boolean {
  if (file === 'cpu.max') {
    if (exact) return value === '100000 100000';
    const match = /^(max|[1-9]\d*) ([1-9]\d*)$/.exec(value);
    return !!match && (match[1] === 'max' || Number(match[1]) >= Number(match[2]));
  }
  const target = file === 'memory.max' ? 268435456 :
    file === 'memory.swap.max' ? 0 : file === 'pids.max' ? 64 : undefined;
  return target !== undefined && (exact ? value === String(target) :
    value === 'max' || (/^\d+$/.test(value) && Number(value) >= target));
}
