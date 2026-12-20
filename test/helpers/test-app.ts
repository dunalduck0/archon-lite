import {
  SESSION_COOKIE_NAME,
  createIdentityStore,
  type IdentityConfig,
  type IdentityStore,
} from "../../src/identity/index.ts";
import { createMemoryStore, type MemoryStore } from "../../src/memory/index.ts";
import { createSessionStore, type DurableSessionStore, type SessionStoreOptions } from "../../src/sessions/index.ts";
import { createApp, type ArchonLiteApp, type CreateAppOptions } from "../../src/index.ts";
import {
  createOfflineCopilotAdapter,
  type OfflineScript,
} from "./copilot-fixtures.ts";
import { createMemoryIdentityBackend } from "./memory-identity-backend.ts";
import { createMemoryBackend } from "./memory-memory-backend.ts";
import { createInMemorySessionPersistence } from "./memory-sessions-backend.ts";
import { createStandinGitHubAdapter } from "./memory-github-backend.ts";
import {
  createStandinDevContainerRunner,
  type StandinDevContainerRunner,
} from "./standin-devcontainer.ts";

export interface TestMemberProfile {
  readonly githubId: string;
  readonly login: string;
  readonly avatarUrl: string;
}

export const DEFAULT_TEST_PROFILES: readonly TestMemberProfile[] = [
  { githubId: "1001", login: "alice", avatarUrl: "https://avatars.example.test/alice.png" },
  { githubId: "1002", login: "bob", avatarUrl: "https://avatars.example.test/bob.png" },
  { githubId: "1003", login: "carol", avatarUrl: "https://avatars.example.test/carol.png" },
];

export async function signInTestMember(
  identity: IdentityStore,
  loginOrId: string,
): Promise<{ readonly cookie: string; readonly csrfToken: string; readonly githubId: string }> {
  const profile =
    DEFAULT_TEST_PROFILES.find(
      (p) => p.login === loginOrId || p.githubId === loginOrId,
    ) ?? {
      githubId: loginOrId,
      login: loginOrId,
      avatarUrl: "",
    };
  const created = await identity.createBrowserSession(profile);
  return {
    cookie: `${SESSION_COOKIE_NAME}=${created.cookieValue}`,
    csrfToken: created.session.csrfToken,
    githubId: profile.githubId,
  };
}

export function createTestIdentityStore(
  overrides: Partial<IdentityConfig> = {},
): IdentityStore {
  return createIdentityStore({
    authMode: "device",
    githubClientId: "test-client-id",
    cookieSecret: "test-cookie-secret-0123456789abcdef0123456789abcdef",
    ownerGithubId: "1001",
    admittedGithubIds: ["1001", "1002"],
    ...overrides,
    backend: overrides.backend ?? createMemoryIdentityBackend(),
  });
}

export function createTestMemoryStore(): MemoryStore {
  return createMemoryStore({
    backend: createMemoryBackend(),
  });
}

export function createTestSessionStore(
  options: Omit<SessionStoreOptions, "persistence"> & {
    persistence?: SessionStoreOptions["persistence"];
  },
): DurableSessionStore {
  return createSessionStore({
    ...options,
    persistence: options.persistence ?? createInMemorySessionPersistence(),
  });
}

export interface CreateTestAppOptions extends CreateAppOptions {
  readonly offlineScript?: OfflineScript;
  readonly seedTestTokens?: boolean;
  readonly failContainerStartup?: boolean;
}

export function createTestApp(options: CreateTestAppOptions = {}): ArchonLiteApp & {
  readonly standinGithub: ReturnType<typeof createStandinGitHubAdapter>;
  readonly standinDevContainer: StandinDevContainerRunner;
} {
  const standinGithub = createStandinGitHubAdapter();
  const standinDevContainer = createStandinDevContainerRunner({
    failStartup: options.failContainerStartup === true,
  });
  const identity = options.identity ?? createTestIdentityStore();
  const adapter =
    options.adapter ??
    createOfflineCopilotAdapter({
      ...(options.offlineScript !== undefined ? { offlineScript: options.offlineScript } : {}),
    });
  const memory = options.memory ?? createTestMemoryStore();
  const sessionPersistence = options.sessionPersistence ?? createInMemorySessionPersistence();

  const app = createApp({
    ...options,
    identity,
    adapter,
    github: options.github ?? standinGithub,
    memory,
    sessionPersistence,
    devContainerRunner: options.devContainerRunner ?? standinDevContainer,
    requireDockerRunner: false,
  });

  const originalStart = app.start.bind(app);
  return {
    ...app,
    standinGithub,
    standinDevContainer,
    async start() {
      const addr = await originalStart();
      if (options.seedTestTokens !== false) {
        const members = await identity.listMembers();
        for (const member of members) {
          if ((await identity.getCredential(member.githubId, "copilotToken")) === null) {
            await identity.setCredential(
              member.githubId,
              "copilotToken",
              `test-copilot-token-${member.githubId}`,
            );
          }
          if ((await identity.getCredential(member.githubId, "githubToken")) === null) {
            await identity.setCredential(
              member.githubId,
              "githubToken",
              `test-github-token-${member.githubId}`,
            );
          }
        }
      }
      return addr;
    },
  };
}
