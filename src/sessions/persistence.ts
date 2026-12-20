import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  PersistedSessionIndex,
  PersistedSessionRecord,
  SessionPersistence,
} from "./types.ts";

const SCHEMA_VERSION = 1;

interface PersistedIndexEnvelope {
  version: number;
  nextOrder: number;
  sessions: PersistedSessionIndex["sessions"];
}

interface PersistedSessionEnvelope {
  version: number;
  session: PersistedSessionRecord;
}

function isTempFileName(fileName: string): boolean {
  return fileName.includes(".tmp.") || fileName.endsWith(".tmp");
}

function atomicWriteJson(targetPath: string, payload: unknown): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });

  const tmpPath = `${targetPath}.tmp.${process.pid}.${randomUUID()}`;
  const content = `${JSON.stringify(payload, null, 2)}\n`;
  let fd: number | undefined;
  try {
    fd = fs.openSync(tmpPath, "wx", 0o600);
    fs.writeFileSync(fd, content, "utf8");
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpPath, targetPath);
  } catch (error) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close failure during rollback.
      }
    }
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort temp file cleanup.
    }
    throw error;
  }
}

export function createDiskPersistence(dataDir: string): SessionPersistence {
  const resolvedRoot = path.resolve(dataDir);
  const sessionsDir = path.join(resolvedRoot, "sessions");
  const indexPath = path.join(resolvedRoot, "index.json");

  function sessionFilePath(sessionId: string): string {
    return path.join(sessionsDir, `${encodeURIComponent(sessionId)}.json`);
  }

  return {
    loadAll(): { nextOrder: number; sessions: PersistedSessionRecord[] } {
      if (!fs.existsSync(resolvedRoot)) {
        return { nextOrder: 0, sessions: [] };
      }

      let nextOrder = 0;
      const orderById = new Map<string, number>();

      if (fs.existsSync(indexPath)) {
        const rawIndex = fs.readFileSync(indexPath, "utf8");
        const parsedIndex = JSON.parse(rawIndex) as Partial<PersistedIndexEnvelope>;
        if (typeof parsedIndex.nextOrder === "number" && Number.isFinite(parsedIndex.nextOrder)) {
          nextOrder = parsedIndex.nextOrder;
        }
        if (Array.isArray(parsedIndex.sessions)) {
          for (const entry of parsedIndex.sessions) {
            if (entry && typeof entry.id === "string" && typeof entry.order === "number") {
              orderById.set(entry.id, entry.order);
            }
          }
        }
      }

      const loaded: PersistedSessionRecord[] = [];
      if (fs.existsSync(sessionsDir)) {
        const entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile() || isTempFileName(entry.name) || !entry.name.endsWith(".json")) {
            continue;
          }
          const fullPath = path.join(sessionsDir, entry.name);
          const raw = fs.readFileSync(fullPath, "utf8");
          const parsed = JSON.parse(raw) as Partial<PersistedSessionEnvelope>;
          if (!parsed.session || typeof parsed.session.id !== "string") {
            continue;
          }
          const record = parsed.session;
          const indexOrder = orderById.get(record.id);
          if (indexOrder !== undefined) {
            record.order = indexOrder;
          }
          if (record.order > nextOrder) {
            nextOrder = record.order;
          }
          loaded.push(record);
        }
      }

      return { nextOrder, sessions: loaded };
    },

    saveSession(
      session: PersistedSessionRecord,
      index: PersistedSessionIndex,
      options?: { readonly updateIndex?: boolean },
    ): void {
      const sessionEnvelope: PersistedSessionEnvelope = {
        version: SCHEMA_VERSION,
        session,
      };
      atomicWriteJson(sessionFilePath(session.id), sessionEnvelope);

      if (options?.updateIndex !== false) {
        const indexEnvelope: PersistedIndexEnvelope = {
          version: SCHEMA_VERSION,
          nextOrder: index.nextOrder,
          sessions: index.sessions,
        };
        atomicWriteJson(indexPath, indexEnvelope);
      }
    },
  };
}
