import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import YAML from 'yaml';

export const DEFAULT_OWNER = 'dunalduck0';
export const DEFAULT_COMPOSE_FILE = 'docker-compose.test.yml';

const TARGET_REPO_SUFFIX = 'archon-lite/pgvector';
const TARGET_TAG = 'pg16';
const SOURCE_REPO = 'docker.io/pgvector/pgvector';
const GHCR_HOST = 'ghcr.io';

const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;
const OWNER_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i;
const COMPOSE_IMAGE_PATTERN =
  /^(?:ghcr\.io\/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/archon-lite\/pgvector|pgvector\/pgvector):pg16@(sha256:[a-f0-9]{64})$/i;

const WRITE_PACKAGES_HINT =
  'Ensure your GitHub CLI token includes the write:packages scope:\n  gh auth refresh -h github.com -s write:packages';

export interface ParsedMirrorArgs {
  digest?: string;
  owner?: string;
  composePath: string;
  help: boolean;
}

export interface PinnedComposeImage {
  digest: string;
  owner?: string;
}

export interface MirrorConfig {
  digest: string;
  owner: string;
}

export function validateDigest(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!DIGEST_PATTERN.test(normalized)) {
    throw new Error(
      `Invalid digest "${value}". Expected immutable digest format "sha256:<64-hex>".`,
    );
  }
  return normalized;
}

export function validateOwner(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!OWNER_PATTERN.test(normalized)) {
    throw new Error(
      `Invalid GHCR owner "${value}". Expected a valid GitHub user or organization login.`,
    );
  }
  return normalized;
}

interface ComposeShape {
  services?: {
    postgres?: {
      image?: unknown;
    };
  };
}

export function extractPinnedComposeImage(rawYaml: string): PinnedComposeImage {
  const parsed = YAML.parse(rawYaml) as ComposeShape | null;
  const image = parsed?.services?.postgres?.image;
  if (typeof image !== 'string' || image.trim().length === 0) {
    throw new Error(
      'Failed to find string `services.postgres.image` in compose file.',
    );
  }

  const trimmed = image.trim();
  const match = COMPOSE_IMAGE_PATTERN.exec(trimmed);
  if (!match) {
    throw new Error(
      `Unsupported postgres image "${trimmed}". Expected "ghcr.io/<owner>/archon-lite/pgvector:pg16@sha256:<64-hex>" or "pgvector/pgvector:pg16@sha256:<64-hex>".`,
    );
  }

  const ownerMatch = match[1];
  const digestMatch = match[2];
  if (!digestMatch) {
    throw new Error(`Failed to extract digest from "${trimmed}".`);
  }

  const digest = validateDigest(digestMatch);
  return ownerMatch !== undefined
    ? { digest, owner: validateOwner(ownerMatch) }
    : { digest };
}

export function parseMirrorArgs(argv: string[]): ParsedMirrorArgs {
  let digest: string | undefined;
  let owner: string | undefined;
  let composePath = DEFAULT_COMPOSE_FILE;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }

    if (arg === '--digest') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Option "--digest" requires a value (sha256:<64-hex>).');
      }
      digest = validateDigest(next);
      i += 1;
      continue;
    }
    if (arg.startsWith('--digest=')) {
      digest = validateDigest(arg.slice('--digest='.length));
      continue;
    }

    if (arg === '--owner') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Option "--owner" requires a GitHub owner name.');
      }
      owner = validateOwner(next);
      i += 1;
      continue;
    }
    if (arg.startsWith('--owner=')) {
      owner = validateOwner(arg.slice('--owner='.length));
      continue;
    }

    if (arg === '--compose') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Option "--compose" requires a file path.');
      }
      composePath = next;
      i += 1;
      continue;
    }
    if (arg.startsWith('--compose=')) {
      const value = arg.slice('--compose='.length).trim();
      if (value.length === 0) {
        throw new Error('Option "--compose" requires a file path.');
      }
      composePath = value;
      continue;
    }

    throw new Error(
      `Unknown argument "${arg}". Run with --help to see supported options.`,
    );
  }

  return {
    ...(digest !== undefined ? { digest } : {}),
    ...(owner !== undefined ? { owner } : {}),
    composePath,
    help,
  };
}

export function resolveMirrorConfig(
  args: ParsedMirrorArgs,
  readFile: (filePath: string) => string = (filePath) =>
    fs.readFileSync(filePath, 'utf8'),
): MirrorConfig {
  if (args.digest !== undefined && args.owner !== undefined) {
    return {
      digest: validateDigest(args.digest),
      owner: validateOwner(args.owner),
    };
  }

  const resolvedPath = path.resolve(args.composePath);
  const rawYaml = readFile(resolvedPath);
  const pinned = extractPinnedComposeImage(rawYaml);

  return {
    digest: args.digest !== undefined ? validateDigest(args.digest) : pinned.digest,
    owner:
      args.owner !== undefined
        ? validateOwner(args.owner)
        : (pinned.owner ?? DEFAULT_OWNER),
  };
}

export function computeSha256Digest(rawBytes: Buffer): string {
  return `sha256:${crypto.createHash('sha256').update(rawBytes).digest('hex')}`;
}

export function assertDigestMatch(
  label: string,
  actual: string,
  expected: string,
): void {
  const normalizedActual = actual.trim().toLowerCase();
  const normalizedExpected = expected.trim().toLowerCase();
  if (normalizedActual !== normalizedExpected) {
    throw new Error(
      `${label} digest mismatch: got "${normalizedActual}", expected "${normalizedExpected}".`,
    );
  }
}

function formatUsage(): string {
  return [
    'Usage: npm run ops:mirror-pgvector -- [options]',
    '',
    'Mirrors the digest-pinned multi-arch pgvector:pg16 image from Docker Hub to GHCR.',
    '',
    'Options:',
    `  --digest <sha256:...>  Override digest (defaults to pinned digest in ${DEFAULT_COMPOSE_FILE})`,
    `  --owner <owner>        Override GHCR owner (defaults to compose owner or ${DEFAULT_OWNER})`,
    `  --compose <path>       Compose file to read default digest/owner from (default: ${DEFAULT_COMPOSE_FILE})`,
    '  -h, --help             Show this help message',
  ].join('\n');
}

function isCommandInstalled(command: string): boolean {
  const result = spawnSync(command, ['--version'], { stdio: 'ignore' });
  const errCode = (result.error as NodeJS.ErrnoException | undefined)?.code;
  if (errCode === 'ENOENT') {
    return false;
  }
  return result.status === 0;
}

function assertPrerequisitesInstalled(): void {
  if (!isCommandInstalled('skopeo')) {
    throw new Error(
      'Required tool "skopeo" is not installed.\nInstall it on Ubuntu/Debian with:\n  sudo apt-get update && sudo apt-get install -y skopeo',
    );
  }

  if (!isCommandInstalled('gh')) {
    throw new Error(
      `Required tool "gh" (GitHub CLI) is not installed.\nInstall gh, authenticate with "gh auth login", and grant package write scope:\n  gh auth refresh -h github.com -s write:packages`,
    );
  }
}

function readGhAuthToken(): string {
  const result = spawnSync('gh', ['auth', 'token'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const token = (result.stdout ?? '').trim();
  if (result.status !== 0 || token.length === 0) {
    throw new Error(
      `Failed to read GitHub auth token via "gh auth token".\nRun "gh auth login" first.\n${WRITE_PACKAGES_HINT}`,
    );
  }
  return token;
}

function sanitizeOutput(output: string, secret: string): string {
  const trimmed = output.trim();
  if (trimmed.length === 0 || secret.length === 0) {
    return trimmed;
  }
  return trimmed.split(secret).join('[REDACTED]');
}

function inspectRawManifestDigest(imageRef: string): string {
  const result = spawnSync(
    'skopeo',
    ['inspect', '--raw', '--retry-times', '5', imageRef],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  if (result.status !== 0 || !Buffer.isBuffer(result.stdout)) {
    const stderr = Buffer.isBuffer(result.stderr)
      ? result.stderr.toString('utf8').trim()
      : '';
    throw new Error(
      `Failed to inspect raw manifest for ${imageRef}${stderr ? `: ${stderr}` : ''}.`,
    );
  }
  return computeSha256Digest(result.stdout);
}

export function runMirror(argv: string[] = process.argv.slice(2)): void {
  const args = parseMirrorArgs(argv);
  if (args.help) {
    console.log(formatUsage());
    return;
  }

  const { digest, owner } = resolveMirrorConfig(args);
  assertPrerequisitesInstalled();

  const token = readGhAuthToken();

  const loginResult = spawnSync(
    'skopeo',
    ['login', GHCR_HOST, '-u', owner, '--password-stdin'],
    {
      input: `${token}\n`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  if (loginResult.status !== 0) {
    const details = sanitizeOutput(
      loginResult.stderr || loginResult.stdout || '',
      token,
    );
    throw new Error(
      `Failed to log in to ${GHCR_HOST} as "${owner}"${details ? `: ${details}` : ''}.\n${WRITE_PACKAGES_HINT}`,
    );
  }

  const targetRepo = `${GHCR_HOST}/${owner}/${TARGET_REPO_SUFFIX}`;
  const srcRef = `docker://${SOURCE_REPO}@${digest}`;
  const destTagRef = `docker://${targetRepo}:${TARGET_TAG}`;
  const destDigestRef = `docker://${targetRepo}@${digest}`;

  let tempDir: string | undefined;

  try {
    tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'archon-mirror-pgvector-'),
    );
    const digestFile = path.join(tempDir, 'pushed-digest.txt');

    console.log(`Mirroring ${srcRef} -> ${destTagRef}`);
    const copyResult = spawnSync(
      'skopeo',
      [
        'copy',
        '--all',
        '--preserve-digests',
        '--retry-times',
        '5',
        '--digestfile',
        digestFile,
        srcRef,
        destTagRef,
      ],
      {
        stdio: ['ignore', 'inherit', 'inherit'],
      },
    );
    if (copyResult.status !== 0) {
      throw new Error(
        `skopeo copy failed with exit code ${String(copyResult.status ?? 'unknown')}.\n${WRITE_PACKAGES_HINT}`,
      );
    }

    const pushedDigest = fs.readFileSync(digestFile, 'utf8').trim();
    console.log(`skopeo copy digestfile: ${pushedDigest}`);
    assertDigestMatch('skopeo copy digestfile', pushedDigest, digest);

    const tagDigest = inspectRawManifestDigest(destTagRef);
    console.log(`skopeo inspect --raw (${destTagRef}): ${tagDigest}`);
    assertDigestMatch(`GHCR manifest (${destTagRef})`, tagDigest, digest);

    const byDigest = inspectRawManifestDigest(destDigestRef);
    console.log(`skopeo inspect --raw (${destDigestRef}): ${byDigest}`);
    assertDigestMatch(`GHCR manifest (${destDigestRef})`, byDigest, digest);

    console.log(
      `Verified ${targetRepo}:${TARGET_TAG}@${digest} in ${GHCR_HOST}.`,
    );
  } finally {
    if (tempDir !== undefined) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
    spawnSync('skopeo', ['logout', GHCR_HOST], { stdio: 'ignore' });
  }
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isDirectExecution()) {
  try {
    runMirror(process.argv.slice(2));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(message);
    process.exit(1);
  }
}
