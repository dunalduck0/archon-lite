import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertDigestMatch,
  computeSha256Digest,
  DEFAULT_OWNER,
  extractPinnedComposeImage,
  parseMirrorArgs,
  resolveMirrorConfig,
  validateDigest,
  validateOwner,
} from '../../../scripts/mirror-pgvector.js';

const PINNED_DIGEST =
  'sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30';

describe('scripts/mirror-pgvector', () => {
  it('extracts pinned GHCR owner and digest from repository docker-compose.test.yml', () => {
    const raw = fs.readFileSync(
      path.resolve(process.cwd(), 'docker-compose.test.yml'),
      'utf8',
    );
    const parsed = extractPinnedComposeImage(raw);
    expect(parsed).toEqual({
      owner: 'dunalduck0',
      digest: PINNED_DIGEST,
    });
  });

  it('extracts digest from Docker Hub pgvector reference and falls back to DEFAULT_OWNER', () => {
    const raw = [
      'services:',
      '  postgres:',
      `    image: pgvector/pgvector:pg16@${PINNED_DIGEST}`,
    ].join('\n');

    const config = resolveMirrorConfig(parseMirrorArgs([]), () => raw);
    expect(config).toEqual({
      owner: DEFAULT_OWNER,
      digest: PINNED_DIGEST,
    });
  });

  it('rejects unpinned or non-pgvector images in compose files', () => {
    expect(() =>
      extractPinnedComposeImage(
        'services:\n  postgres:\n    image: ghcr.io/dunalduck0/archon-lite/pgvector:pg16\n',
      ),
    ).toThrow(/Unsupported postgres image/);

    expect(() =>
      extractPinnedComposeImage(
        `services:\n  postgres:\n    image: evil.example/pgvector:pg16@${PINNED_DIGEST}\n`,
      ),
    ).toThrow(/Unsupported postgres image/);
  });

  it('parses CLI flag overrides and normalizes owner/digest to lowercase', () => {
    const upperDigest = `SHA256:${'A'.repeat(64)}`;
    const args = parseMirrorArgs([
      '--digest',
      upperDigest,
      '--owner=MyOrg-1',
    ]);
    expect(args).toEqual({
      digest: `sha256:${'a'.repeat(64)}`,
      owner: 'myorg-1',
      composePath: 'docker-compose.test.yml',
      help: false,
    });

    const config = resolveMirrorConfig(args, () => {
      throw new Error('should not read compose file when both overrides are set');
    });
    expect(config).toEqual({
      digest: `sha256:${'a'.repeat(64)}`,
      owner: 'myorg-1',
    });
  });

  it('rejects invalid digests, invalid owners, and unknown CLI flags', () => {
    expect(() => validateDigest('sha256:short')).toThrow(/Invalid digest/);
    expect(() => validateOwner('bad/owner')).toThrow(/Invalid GHCR owner/);
    expect(() => parseMirrorArgs(['--digest'])).toThrow(/requires a value/);
    expect(() => parseMirrorArgs(['--unknown'])).toThrow(/Unknown argument/);
  });

  it('computes and verifies raw manifest sha256 digests', () => {
    const payload = Buffer.from('{"schemaVersion":2}', 'utf8');
    const digest = computeSha256Digest(payload);
    expect(digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(() => assertDigestMatch('manifest', digest, digest)).not.toThrow();
    expect(() =>
      assertDigestMatch('manifest', `sha256:${'0'.repeat(64)}`, digest),
    ).toThrow(/digest mismatch/);
  });
});
