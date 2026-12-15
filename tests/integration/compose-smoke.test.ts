import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import { assertLinuxEnvironment } from '../../scripts/check-linux-env.js';
import {
  extractComposeIsolationConfig,
  validateIsolatedComposeConfig,
} from './global-setup.js';

describe('A-05: Isolated ephemeral PG16 compose smoke & collision guard', () => {
  it('connects to the isolated ephemeral digest-pinned PG16 test stack and executes SELECT 1', async () => {
    const host = process.env.ARCHON_TEST_PG_HOST;
    const portRaw = process.env.ARCHON_TEST_PG_PORT;
    const user = process.env.ARCHON_TEST_PG_USER;
    const password = process.env.ARCHON_TEST_PG_PASSWORD;
    const database = process.env.ARCHON_TEST_PG_DB;
    const projectName = process.env.ARCHON_TEST_COMPOSE_PROJECT;

    expect(host).toBe('127.0.0.1');
    expect(projectName).toMatch(/^archon-lite-test-/);
    expect(portRaw).toBeDefined();
    const port = Number(portRaw);
    expect(Number.isInteger(port) && port > 0 && port <= 65535).toBe(true);
    expect(user).toBeTruthy();
    expect(password).toBeTruthy();
    expect(database).toBeTruthy();

    const client = new Client({
      host,
      port,
      user,
      password,
      database,
    });
    await client.connect();
    try {
      const res = await client.query<{ ok: number }>('SELECT 1 AS ok');
      expect(res.rows[0]?.ok).toBe(1);

      const ext = await client.query<{ name: string }>(
        `SELECT name FROM pg_available_extensions WHERE name = 'vector'`,
      );
      expect(ext.rows[0]?.name).toBe('vector');
    } finally {
      await client.end();
    }
  });

  it('runs the test Postgres container with tmpfs data and an isolated non-production network', () => {
    const projectName = process.env.ARCHON_TEST_COMPOSE_PROJECT;
    expect(projectName).toMatch(/^archon-lite-test-/);

    const containerId = execFileSync(
      'docker',
      ['compose', '-f', 'docker-compose.test.yml', '-p', projectName!, 'ps', '-q', 'postgres'],
      { encoding: 'utf8' },
    ).trim();
    expect(containerId).toBeTruthy();

    const inspectRaw = execFileSync('docker', ['inspect', containerId], {
      encoding: 'utf8',
    });
    const [container] = JSON.parse(inspectRaw) as Array<{
      HostConfig?: {
        Tmpfs?: Record<string, string>;
      };
      Mounts?: Array<{ Type?: string; Destination?: string }>;
      NetworkSettings?: {
        Networks?: Record<string, unknown>;
      };
    }>;

    expect(container).toBeDefined();
    const hasTmpfsPgData =
      Boolean(container?.HostConfig?.Tmpfs?.['/var/lib/postgresql/data']) ||
      Boolean(
        container?.Mounts?.some(
          (m) => m.Type === 'tmpfs' && m.Destination === '/var/lib/postgresql/data',
        ),
      );
    expect(hasTmpfsPgData).toBe(true);

    const networks = Object.keys(container?.NetworkSettings?.Networks ?? {});
    expect(networks.length).toBeGreaterThan(0);
    expect(networks.every((n) => n !== 'archon-db' && !n.endsWith('_archon-db'))).toBe(true);
  });

  it('refuses fail-closed on production project, network, or volume name collisions', () => {
    expect(() =>
      validateIsolatedComposeConfig({
        projectName: 'archon-lite-prod',
        networkNames: ['archon-test-net'],
        volumeNames: [],
      }),
    ).toThrow(/collision|archon-lite-prod|production/i);

    expect(() =>
      validateIsolatedComposeConfig({
        projectName: 'archon-lite-test-abc123',
        networkNames: ['archon-db'],
        volumeNames: [],
      }),
    ).toThrow(/collision|archon-db|production/i);

    expect(() =>
      validateIsolatedComposeConfig({
        projectName: 'archon-lite-test-abc123',
        networkNames: ['archon-test-net'],
        volumeNames: ['archon-pgdata'],
      }),
    ).toThrow(/collision|volume|production/i);

    expect(() =>
      validateIsolatedComposeConfig({
        projectName: 'archon-lite-test-abc123',
        networkNames: ['archon-test-net'],
        volumeNames: ['archon-lite-prod_pgdata'],
      }),
    ).toThrow(/collision|volume|production/i);
  });

  it('rejects long-form object volume mounts targeting PG data or colliding with production volume sources', () => {
    const objectVolumeCollisionYaml = `
services:
  postgres:
    image: pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
    volumes:
      - type: volume
        source: archon-pgdata
        target: /var/lib/postgresql/data
networks:
  archon-test-net:
    driver: bridge
`;
    const objectVolumeConfig = extractComposeIsolationConfig(
      objectVolumeCollisionYaml,
      'archon-lite-test-obj1',
    );
    expect(() => validateIsolatedComposeConfig(objectVolumeConfig)).toThrow(
      /collision|volume|production|tmpfs/i,
    );

    const objectBindPgDataYaml = `
services:
  postgres:
    image: pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
    volumes:
      - type: bind
        source: /tmp/ephemeral-db
        target: /var/lib/postgresql/data
networks:
  archon-test-net:
    driver: bridge
`;
    const objectBindConfig = extractComposeIsolationConfig(
      objectBindPgDataYaml,
      'archon-lite-test-obj2',
    );
    expect(() => validateIsolatedComposeConfig(objectBindConfig)).toThrow(
      /non-tmpfs|tmpfs|PostgreSQL data/i,
    );

    const objectTmpfsValidYaml = `
services:
  postgres:
    image: pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
    volumes:
      - type: tmpfs
        target: /var/lib/postgresql/data
networks:
  archon-test-net:
    driver: bridge
`;
    const objectTmpfsConfig = extractComposeIsolationConfig(
      objectTmpfsValidYaml,
      'archon-lite-test-obj3',
    );
    expect(() => validateIsolatedComposeConfig(objectTmpfsConfig)).not.toThrow();

    // Short-syntax host bind mount to PGDATA, anonymous volume, non-PGDATA bind mount, and npipe mount
    const hostBindPgDataYaml = `
services:
  postgres:
    image: pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
    volumes:
      - /srv/archon/postgres:/var/lib/postgresql/data
networks:
  archon-test-net:
    driver: bridge
`;
    expect(() =>
      validateIsolatedComposeConfig(
        extractComposeIsolationConfig(hostBindPgDataYaml, 'archon-lite-test-bind1'),
      ),
    ).toThrow(/non-tmpfs|tmpfs|PostgreSQL data/i);

    const anonVolumeYaml = `
services:
  postgres:
    image: pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
    volumes:
      - /var/lib/postgresql/data
networks:
  archon-test-net:
    driver: bridge
`;
    expect(() =>
      validateIsolatedComposeConfig(
        extractComposeIsolationConfig(anonVolumeYaml, 'archon-lite-test-anon1'),
      ),
    ).toThrow(/non-tmpfs|tmpfs|PostgreSQL data/i);

    const arbitraryBindYaml = `
services:
  postgres:
    image: pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
    volumes:
      - type: bind
        source: /tmp/host-dir
        target: /data
networks:
  archon-test-net:
    driver: bridge
`;
    expect(() =>
      validateIsolatedComposeConfig(
        extractComposeIsolationConfig(arbitraryBindYaml, 'archon-lite-test-bind2'),
      ),
    ).toThrow(/non-tmpfs|tmpfs/i);
  });

  it('rejects interpolated Compose network, volume, project, or container names and external networks', () => {
    const interpolatedExternalNetYaml = `
services:
  postgres:
    image: pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
    networks:
      - prod_net
networks:
  prod_net:
    name: \${TEST_NETWORK}
    external: true
`;
    expect(() =>
      validateIsolatedComposeConfig(
        extractComposeIsolationConfig(interpolatedExternalNetYaml, 'archon-lite-test-interp1'),
      ),
    ).toThrow(/interpolation|external/i);

    const interpolatedNetOnlyYaml = `
services:
  postgres:
    image: pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
networks:
  archon-test-net:
    name: \${TEST_NETWORK}
`;
    expect(() =>
      validateIsolatedComposeConfig(
        extractComposeIsolationConfig(interpolatedNetOnlyYaml, 'archon-lite-test-interp2'),
      ),
    ).toThrow(/interpolation/i);

    const interpolatedVolumeYaml = `
services:
  postgres:
    image: pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
    volumes:
      - type: volume
        source: \${TEST_VOLUME}
        target: /var/lib/postgresql/data
networks:
  archon-test-net:
    driver: bridge
`;
    expect(() =>
      validateIsolatedComposeConfig(
        extractComposeIsolationConfig(interpolatedVolumeYaml, 'archon-lite-test-interp3'),
      ),
    ).toThrow(/interpolation/i);

    const interpolatedContainerYaml = `
services:
  postgres:
    image: pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
    container_name: $TEST_CONTAINER
networks:
  archon-test-net:
    driver: bridge
`;
    expect(() =>
      validateIsolatedComposeConfig(
        extractComposeIsolationConfig(interpolatedContainerYaml, 'archon-lite-test-interp4'),
      ),
    ).toThrow(/interpolation/i);
  });

  it('fails fast in Linux preflight on non-Linux platforms', () => {
    expect(() => assertLinuxEnvironment('linux')).not.toThrow();
    expect(() => assertLinuxEnvironment('darwin')).toThrow(/non-Linux|Linux/i);
    expect(() => assertLinuxEnvironment('win32')).toThrow(/non-Linux|Linux/i);
  });
});
