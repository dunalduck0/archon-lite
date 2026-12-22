export const DEFAULT_C3_REPOSITORY = "dunalduck0/archon-lite-arena-c3";

export function resolveArenaRepository(raw = DEFAULT_C3_REPOSITORY): {
  repository: string;
  owner: string;
  name: string;
} {
  if (raw !== raw.trim() || !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(raw) ||
      raw.endsWith(".git") || raw.split("/")[1] === "..") {
    throw new Error("Acceptance repository must be an owner/name, not a URL, path or Git suffix.");
  }
  if (["dunalduck0/archon-lite-arena", "dunalduck2/archon-lite-arena-bob"].includes(raw.toLowerCase())) {
    throw new Error("New C3 proofs must not write to the historical shared acceptance repositories.");
  }
  const [owner, name] = raw.split("/") as [string, string];
  return { repository: raw, owner, name };
}

export function resolveArenaCaptureConfig(env: NodeJS.ProcessEnv = process.env) {
  const target = resolveArenaRepository(env.C3_CAPTURE_REPOSITORY);
  return {
    ...target,
    bobRepository: resolveArenaRepository(env.C3_CAPTURE_BOB_REPOSITORY ?? target.repository).repository,
  };
}
