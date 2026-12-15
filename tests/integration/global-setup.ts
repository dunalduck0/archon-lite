import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { assertLinuxEnvironment } from '../../scripts/check-linux-env.js';

export interface ComposeVolumeMount {
  type: string;
  source?: string;
  target?: string;
}

export interface IsolatedComposeConfig {
  projectName: string;
  composeFileProjectName?: string;
  networkNames: string[];
  externalNetworks?: string[];
  volumeNames: string[];
  volumeMounts?: ComposeVolumeMount[];
  containerNames?: string[];
}

const TEST_PROJECT_PREFIX = 'archon-lite-test-';
const FORBIDDEN_PROJECT_NAMES = new Set([
  'archon-lite-prod',
  'archon-prod',
  'archon-lite',
  'archon',
]);
const FORBIDDEN_NETWORK_NAMES = new Set([
  'archon-db',
  'archon-prod-net',
  'archon-lite-prod_archon-db',
]);
const PRODUCTION_VOLUME_PATTERN = /(archon-pgdata|archon-db-data|archon-lite-prod|pgdata)/i;
const PG_DATA_PATH_PATTERN = /^\/var\/lib\/postgresql(?:\/|$)/;
const COMPOSE_INTERPOLATION_PATTERN = /\$(?:\{|[A-Za-z_])/;

function hasComposeInterpolation(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  return COMPOSE_INTERPOLATION_PATTERN.test(value);
}

function isPgDataTarget(target: string | undefined): boolean {
  if (!target) {
    return false;
  }
  return PG_DATA_PATH_PATTERN.test(target.trim());
}

export function validateIsolatedComposeConfig(
  config: IsolatedComposeConfig,
): void {
  const project = config.projectName.trim();
  if (hasComposeInterpolation(project)) {
    throw new Error(
      `Refusing to start/teardown compose stack: project name "${config.projectName}" uses forbidden variable interpolation.`,
    );
  }
  if (
    !project.startsWith(TEST_PROJECT_PREFIX) ||
    FORBIDDEN_PROJECT_NAMES.has(project) ||
    project.includes('prod')
  ) {
    throw new Error(
      `Refusing to start/teardown compose stack: project name "${config.projectName}" collides with production or lacks required "${TEST_PROJECT_PREFIX}" prefix.`,
    );
  }

  if (config.composeFileProjectName !== undefined) {
    const fileProject = config.composeFileProjectName.trim();
    if (hasComposeInterpolation(fileProject)) {
      throw new Error(
        `Refusing to start/teardown compose stack: compose top-level name "${config.composeFileProjectName}" uses forbidden variable interpolation.`,
      );
    }
    if (
      fileProject.length > 0 &&
      (!fileProject.startsWith(TEST_PROJECT_PREFIX) ||
        FORBIDDEN_PROJECT_NAMES.has(fileProject) ||
        fileProject.includes('prod'))
    ) {
      throw new Error(
        `Refusing to start/teardown compose stack: compose top-level name "${config.composeFileProjectName}" collides with production or lacks required "${TEST_PROJECT_PREFIX}" prefix.`,
      );
    }
  }

  for (const containerName of config.containerNames ?? []) {
    const normalized = containerName.trim();
    if (hasComposeInterpolation(normalized)) {
      throw new Error(
        `Refusing to start/teardown compose stack: container_name "${containerName}" uses forbidden variable interpolation.`,
      );
    }
    if (
      normalized.length > 0 &&
      (FORBIDDEN_PROJECT_NAMES.has(normalized) ||
        normalized.includes('prod') ||
        !normalized.startsWith(TEST_PROJECT_PREFIX))
    ) {
      throw new Error(
        `Refusing to start/teardown compose stack: static container_name "${containerName}" collides with production or lacks required "${TEST_PROJECT_PREFIX}" prefix.`,
      );
    }
  }

  for (const extNet of config.externalNetworks ?? []) {
    throw new Error(
      `Refusing to start/teardown compose stack: external network "${extNet}" is disallowed in docker-compose.test.yml; integration tests must create a dedicated isolated test network.`,
    );
  }

  for (const network of config.networkNames) {
    const normalized = network.trim();
    if (hasComposeInterpolation(normalized)) {
      throw new Error(
        `Refusing to start/teardown compose stack: network "${network}" uses forbidden variable interpolation.`,
      );
    }
    if (
      FORBIDDEN_NETWORK_NAMES.has(normalized) ||
      normalized === 'archon-db' ||
      normalized.endsWith('_archon-db') ||
      normalized.includes('archon-lite-prod')
    ) {
      throw new Error(
        `Refusing to start/teardown compose stack: network "${network}" collides with production network "archon-db".`,
      );
    }
  }

  for (const volume of config.volumeNames) {
    const normalized = volume.trim();
    if (hasComposeInterpolation(normalized)) {
      throw new Error(
        `Refusing to start/teardown compose stack: volume "${volume}" uses forbidden variable interpolation.`,
      );
    }
    if (
      normalized.length > 0 &&
      (PRODUCTION_VOLUME_PATTERN.test(normalized) || normalized.includes('prod'))
    ) {
      throw new Error(
        `Refusing to start/teardown compose stack: volume "${volume}" collides with production volume naming; integration tests must use tmpfs only.`,
      );
    }
    if (normalized.length > 0) {
      throw new Error(
        `Refusing to start/teardown compose stack: named volume "${volume}" is disallowed in docker-compose.test.yml; integration tests must use tmpfs only.`,
      );
    }
  }

  for (const mount of config.volumeMounts ?? []) {
    const mountType = mount.type.trim().toLowerCase();
    const source = mount.source?.trim() ?? '';
    const target = mount.target?.trim() ?? '';

    if (hasComposeInterpolation(source) || hasComposeInterpolation(target)) {
      throw new Error(
        `Refusing to start/teardown compose stack: volume mount (source "${source}", target "${target}") uses forbidden variable interpolation.`,
      );
    }

    if (mountType === 'tmpfs') {
      continue;
    }

    if (
      source.length > 0 &&
      (PRODUCTION_VOLUME_PATTERN.test(source) || source.includes('prod'))
    ) {
      throw new Error(
        `Refusing to start/teardown compose stack: volume mount source "${source}" (type "${mountType}") collides with production volume naming; integration tests must use tmpfs only.`,
      );
    }

    if (isPgDataTarget(target)) {
      throw new Error(
        `Refusing to start/teardown compose stack: non-tmpfs PostgreSQL data mount (type "${mountType}", source "${source || '<anonymous>'}", target "${target}") is disallowed; integration tests must mount PG data on tmpfs only.`,
      );
    }

    throw new Error(
      `Refusing to start/teardown compose stack: non-tmpfs service mount (type "${mountType}", source "${source || '<anonymous>'}", target "${target}") is disallowed in docker-compose.test.yml; integration tests must use tmpfs only.`,
    );
  }
}

interface ParsedComposeFile {
  name?: unknown;
  networks?: Record<string, unknown> | null;
  volumes?: Record<string, unknown> | null;
  services?: Record<
    string,
    {
      container_name?: unknown;
      volumes?: unknown[];
      networks?: unknown;
    }
  >;
}

export function extractComposeIsolationConfig(
  rawYaml: string,
  projectName: string,
): IsolatedComposeConfig {
  const parsed = YAML.parse(rawYaml) as ParsedComposeFile | null;
  const networkNames = new Set<string>();
  const externalNetworks = new Set<string>();
  const volumeNames = new Set<string>();
  const volumeMounts: ComposeVolumeMount[] = [];
  const containerNames = new Set<string>();
  const composeFileProjectName =
    typeof parsed?.name === 'string' ? parsed.name : undefined;

  if (parsed?.networks && typeof parsed.networks === 'object') {
    for (const [key, value] of Object.entries(parsed.networks)) {
      networkNames.add(key);
      if (value && typeof value === 'object') {
        const netObj = value as { name?: unknown; external?: unknown };
        if (typeof netObj.name === 'string') {
          networkNames.add(netObj.name);
        }
        if (netObj.external === true) {
          externalNetworks.add(
            typeof netObj.name === 'string' ? netObj.name : key,
          );
        } else if (netObj.external && typeof netObj.external === 'object') {
          const extName = (netObj.external as { name?: unknown }).name;
          const resolvedExt = typeof extName === 'string' ? extName : key;
          networkNames.add(resolvedExt);
          externalNetworks.add(resolvedExt);
        }
      }
    }
  }

  if (parsed?.volumes && typeof parsed.volumes === 'object') {
    for (const [key, value] of Object.entries(parsed.volumes)) {
      volumeNames.add(key);
      if (value && typeof value === 'object') {
        const volObj = value as { name?: unknown; external?: unknown };
        if (typeof volObj.name === 'string') {
          volumeNames.add(volObj.name);
        }
        if (volObj.external && typeof volObj.external === 'object') {
          const extName = (volObj.external as { name?: unknown }).name;
          if (typeof extName === 'string') {
            volumeNames.add(extName);
          }
        }
      }
    }
  }

  if (parsed?.services && typeof parsed.services === 'object') {
    for (const svc of Object.values(parsed.services)) {
      if (typeof svc?.container_name === 'string' && svc.container_name.trim().length > 0) {
        containerNames.add(svc.container_name.trim());
      }

      if (Array.isArray(svc?.networks)) {
        for (const net of svc.networks) {
          if (typeof net === 'string' && net.trim().length > 0) {
            networkNames.add(net.trim());
          }
        }
      } else if (svc?.networks && typeof svc.networks === 'object') {
        for (const netKey of Object.keys(svc.networks as Record<string, unknown>)) {
          networkNames.add(netKey);
        }
      }

      if (Array.isArray(svc?.volumes)) {
        for (const vol of svc.volumes) {
          if (typeof vol === 'string') {
            const parts = vol.split(':');
            if (parts.length === 1) {
              const target = parts[0]?.trim() ?? '';
              if (target.length > 0) {
                volumeMounts.push({ type: 'volume', target });
              }
            } else {
              const source = parts[0]?.trim() ?? '';
              const target = parts[1]?.trim() ?? '';
              const isBindPath =
                source.startsWith('/') ||
                source.startsWith('.') ||
                source.startsWith('~');
              if (source.length > 0 && !isBindPath) {
                volumeNames.add(source);
              }
              volumeMounts.push({
                type: isBindPath ? 'bind' : 'volume',
                ...(source.length > 0 ? { source } : {}),
                ...(target.length > 0 ? { target } : {}),
              });
            }
          } else if (vol && typeof vol === 'object') {
            const obj = vol as {
              type?: unknown;
              source?: unknown;
              target?: unknown;
            };
            const rawType =
              typeof obj.type === 'string' && obj.type.trim().length > 0
                ? obj.type.trim().toLowerCase()
                : 'volume';
            const source =
              typeof obj.source === 'string' ? obj.source.trim() : '';
            const target =
              typeof obj.target === 'string' ? obj.target.trim() : '';

            if (rawType !== 'tmpfs') {
              const isBindPath =
                source.startsWith('/') ||
                source.startsWith('.') ||
                source.startsWith('~');
              if (
                source.length > 0 &&
                (rawType === 'volume' || !isBindPath)
              ) {
                volumeNames.add(source);
              }
            }

            volumeMounts.push({
              type: rawType,
              ...(source.length > 0 ? { source } : {}),
              ...(target.length > 0 ? { target } : {}),
            });
          }
        }
      }
    }
  }

  return {
    projectName,
    ...(composeFileProjectName !== undefined ? { composeFileProjectName } : {}),
    networkNames: [...networkNames],
    externalNetworks: [...externalNetworks],
    volumeNames: [...volumeNames],
    volumeMounts,
    containerNames: [...containerNames],
  };
}

export function inspectComposeFileForIsolation(
  composePath: string,
  projectName: string,
): IsolatedComposeConfig {
  const raw = fs.readFileSync(composePath, 'utf8');
  return extractComposeIsolationConfig(raw, projectName);
}

function runDockerCompose(
  composePath: string,
  projectName: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): string {
  return execFileSync(
    'docker',
    ['compose', '-f', composePath, '-p', projectName, ...args],
    {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

function parseLoopbackPort(portOutput: string): { host: string; port: number } {
  const lines = portOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  for (const line of lines) {
    const match = /^(127\.0\.0\.1):(\d+)$/.exec(line);
    if (match) {
      const host = match[1]!;
      const port = Number(match[2]);
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        return { host, port };
      }
    }
  }
  throw new Error(
    `Expected ephemeral 127.0.0.1:<port> binding from "docker compose port postgres 5432", got: ${JSON.stringify(portOutput)}`,
  );
}

export default async function setup(): Promise<() => Promise<void>> {
  assertLinuxEnvironment(process.platform);

  const composePath = path.resolve(process.cwd(), 'docker-compose.test.yml');
  const runId = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  const projectName = `${TEST_PROJECT_PREFIX}${runId}`;

  const isolationConfig = inspectComposeFileForIsolation(
    composePath,
    projectName,
  );
  validateIsolatedComposeConfig(isolationConfig);

  const pgUser = 'archon_test_admin';
  const pgPassword = crypto.randomBytes(24).toString('hex');
  const pgDb = 'archon_lite_test';

  const composeEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ARCHON_TEST_PG_USER: pgUser,
    ARCHON_TEST_PG_PASSWORD: pgPassword,
    ARCHON_TEST_PG_DB: pgDb,
  };

  // Validate resolved `docker compose config` output under the exact spawn environment before starting
  const resolvedYaml = runDockerCompose(
    composePath,
    projectName,
    ['config'],
    composeEnv,
  );
  const resolvedIsolationConfig = extractComposeIsolationConfig(
    resolvedYaml,
    projectName,
  );
  validateIsolatedComposeConfig(resolvedIsolationConfig);

  try {
    runDockerCompose(
      composePath,
      projectName,
      ['up', '-d', '--wait'],
      composeEnv,
    );

    const portOutput = runDockerCompose(
      composePath,
      projectName,
      ['port', 'postgres', '5432'],
      composeEnv,
    );
    const { host, port } = parseLoopbackPort(portOutput);

    process.env.ARCHON_TEST_COMPOSE_PROJECT = projectName;
    process.env.ARCHON_TEST_PG_HOST = host;
    process.env.ARCHON_TEST_PG_PORT = String(port);
    process.env.ARCHON_TEST_PG_USER = pgUser;
    process.env.ARCHON_TEST_PG_PASSWORD = pgPassword;
    process.env.ARCHON_TEST_PG_DB = pgDb;
  } catch (err: unknown) {
    try {
      validateIsolatedComposeConfig(isolationConfig);
      runDockerCompose(
        composePath,
        projectName,
        ['down', '-v', '--remove-orphans'],
        composeEnv,
      );
    } catch {
      // Best-effort cleanup if startup failed partway through.
    }
    throw err;
  }

  return async () => {
    validateIsolatedComposeConfig(isolationConfig);
    runDockerCompose(
      composePath,
      projectName,
      ['down', '-v', '--remove-orphans'],
      composeEnv,
    );
  };
}
