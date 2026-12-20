import { randomBytes } from 'node:crypto';
import { acquireWriter, validTranscriptText, type DatabaseSettings, type Writer } from './snapshot-store.ts';

export const admittedActors = ['alice', 'bob'] as const;
export const sessionIdPattern = /^[A-Za-z0-9_-]{24}$/;
export const workspaceUnavailable = () => new Error('Private workspace storage unavailable');
const nextSessionId = () => randomBytes(18).toString('base64url');
const tables = ['c4_workspace', 'c4_membership', 'c4_session', 'c4_turn', 'c4_cutover'];

export type SessionSummary = { id: string; title: string; claimant: string };
export type TurnFailure = 'model_unavailable' | 'timeout' | 'model_failure' | 'interrupted';
export type Turn = {
  position: number;
  author: string;
  prompt: string;
  reply: string | null;
  status: 'pending' | 'complete' | 'failed' | 'legacy_unanswered';
  failure: TurnFailure | null;
  contextLost: boolean | null;
  legacy: boolean;
};
export type StoredSession = SessionSummary & { turns: Turn[] };
export type AcceptedTurn = Readonly<{ id: string; position: number; author: string; prompt: string }>;
export type TurnOutcome = { reply: string } | { failure: TurnFailure; contextLost: boolean };
type AdmissionRefusal = 'busy' | 'model_unavailable';
type CutoverMarker = { sourceDigest: string; owner: string; sessionId: string };

export async function workspaceState(writer: Writer) {
  const result = await writer.query<{ name: string; kind: string | null; persistence: string | null }>(
    `SELECT name, c.relkind AS kind, c.relpersistence AS persistence
     FROM unnest($1::text[]) AS name LEFT JOIN pg_class c ON c.oid = to_regclass('public.' || name)`,
    [[...tables, 'c4_transcript']]);
  const relations = result.rows.filter(row => row.kind !== null);
  const legacy = relations.some(row => row.name === 'c4_transcript');
  const workspace = relations.filter(row => row.name !== 'c4_transcript');
  if (workspace.length === 0) return { exists: false, legacy, marker: undefined } as const;
  if (workspace.length !== tables.length || workspace.some(row => row.kind !== 'r' || row.persistence !== 'p')) {
    throw workspaceUnavailable();
  }
  const versions = (await writer.query<{ id: number; version: number }>('SELECT id, version FROM public.c4_workspace LIMIT 2')).rows;
  if (versions.length !== 1 || versions[0].id !== 1 || versions[0].version !== 1) throw workspaceUnavailable();
  const markers = (await writer.query<CutoverMarker & { anchored: boolean }>(`SELECT m.source_digest AS "sourceDigest",
    m.owner, m.session_id AS "sessionId", (m.workspace_id = 1 AND s.id IS NOT NULL AND o.actor IS NOT NULL) AS anchored
    FROM public.c4_cutover m LEFT JOIN public.c4_session s ON s.id = m.session_id AND s.workspace_id = m.workspace_id
    LEFT JOIN public.c4_membership o ON o.workspace_id = m.workspace_id AND o.actor = m.owner LIMIT 2`)).rows;
  const marker = markers[0];
  if (markers.length > 1 || legacy !== !!marker ||
      (marker && (!marker.anchored || !admittedActors.some(actor => actor === marker.owner) ||
        !/^[0-9a-f]{64}$/.test(marker.sourceDigest) || !sessionIdPattern.test(marker.sessionId)))) {
    throw workspaceUnavailable();
  }
  // Verify the relations required for reads/recovery even on an empty workspace.
  await writer.query(`SELECT id, title, workspace_id, claimant FROM public.c4_session LIMIT 0`);
  await writer.query(`SELECT session_id, workspace_id, position, author, prompt, reply, status, failure, context_lost, legacy
    FROM public.c4_turn LIMIT 0`);
  return { exists: true, legacy, marker } as const;
}

// Caller owns the writer and the transaction; this must not commit on its own.
export async function initializeWorkspace(writer: Writer) {
  await writer.query(`CREATE TABLE public.c4_workspace (
    id integer PRIMARY KEY CHECK (id = 1),
    version integer NOT NULL CHECK (version = 1)
  );
  CREATE TABLE public.c4_membership (
    workspace_id integer NOT NULL REFERENCES public.c4_workspace(id),
    actor text NOT NULL CHECK (actor ~ '^[a-z][a-z0-9_-]{0,62}$'),
    PRIMARY KEY (workspace_id, actor)
  );
  CREATE TABLE public.c4_session (
    id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{24}$'),
    workspace_id integer NOT NULL REFERENCES public.c4_workspace(id),
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120 AND btrim(title) <> ''),
    claimant text NOT NULL,
    UNIQUE (workspace_id, id),
    FOREIGN KEY (workspace_id, claimant) REFERENCES public.c4_membership(workspace_id, actor)
  );
  CREATE TABLE public.c4_turn (
    workspace_id integer NOT NULL,
    session_id text NOT NULL,
    position integer NOT NULL CHECK (position > 0),
    author text NOT NULL,
    prompt text NOT NULL CHECK (btrim(prompt) <> ''),
    reply text CHECK (btrim(reply) <> ''),
    status text NOT NULL,
    failure text,
    context_lost boolean,
    legacy boolean NOT NULL DEFAULT false,
    PRIMARY KEY (session_id, position),
    FOREIGN KEY (workspace_id, session_id) REFERENCES public.c4_session(workspace_id, id),
    FOREIGN KEY (workspace_id, author) REFERENCES public.c4_membership(workspace_id, actor),
    CHECK ((
      (status = 'complete' AND reply IS NOT NULL AND failure IS NULL AND context_lost IS NULL) OR
      (status = 'failed' AND reply IS NULL AND context_lost IS NOT NULL AND
        (failure = 'model_unavailable' OR (context_lost AND failure IN ('timeout', 'model_failure', 'interrupted')))) OR
      ((status = 'pending' OR (status = 'legacy_unanswered' AND legacy)) AND reply IS NULL AND
        failure IS NULL AND context_lost IS NULL)
    ) IS TRUE)
  );
  CREATE UNIQUE INDEX c4_one_pending_turn ON public.c4_turn (workspace_id) WHERE status = 'pending';
  CREATE TABLE public.c4_cutover (
    workspace_id integer PRIMARY KEY CHECK (workspace_id = 1),
    source_digest text NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
    owner text NOT NULL,
    session_id text NOT NULL,
    FOREIGN KEY (workspace_id, owner) REFERENCES public.c4_membership(workspace_id, actor),
    FOREIGN KEY (workspace_id, session_id) REFERENCES public.c4_session(workspace_id, id)
  );
  INSERT INTO public.c4_workspace VALUES (1, 1)`);
  await writer.query(`INSERT INTO public.c4_membership SELECT 1, unnest($1::text[])`, [admittedActors]);
}

export type LegacyTurn = Omit<Turn, 'position' | 'author' | 'legacy'>;

export async function insertLegacySession(writer: Writer, owner: string, sourceDigest: string, turns: LegacyTurn[]) {
  const id = nextSessionId();
  await writer.query(`INSERT INTO public.c4_session (id, workspace_id, title, claimant) VALUES ($1, 1, 'Imported transcript', $2)`,
    [id, owner]);
  await writer.query(`INSERT INTO public.c4_turn
    (workspace_id, session_id, position, author, prompt, reply, status, failure, context_lost, legacy)
    SELECT 1, $1, ordinality, $2, prompt, reply, status, failure, "contextLost", true
    FROM ROWS FROM (jsonb_to_recordset($3::jsonb) AS
      (prompt text, reply text, status text, failure text, "contextLost" boolean)) WITH ORDINALITY`,
    [id, owner, JSON.stringify(turns)]);
  await writer.query(`INSERT INTO public.c4_cutover (workspace_id, source_digest, owner, session_id) VALUES (1, $1, $2, $3)`,
    [sourceDigest, owner, id]);
}

export async function openWorkspaceStore(settings: DatabaseSettings) {
  const writer = await acquireWriter(settings).catch(() => { throw workspaceUnavailable(); });
  const transaction = async <T>(action: () => Promise<T>) => {
    try {
      await writer.query('BEGIN');
      const result = await action();
      if ((await writer.query('COMMIT')).command !== 'COMMIT') throw workspaceUnavailable();
      return result;
    } catch {
      writer.lose();
      await writer.close();
      throw workspaceUnavailable();
    }
  };
  await transaction(async () => {
    const state = await workspaceState(writer);
    if (!state.exists) {
      if (state.legacy) throw workspaceUnavailable();
      await initializeWorkspace(writer);
    }
    await writer.query(`UPDATE public.c4_turn SET status = 'failed', failure = 'interrupted', context_lost = true
      WHERE status = 'pending'`);
  });

  // Run each transaction and idle ownership probe on the same, serialized
  // connection; losing it or an acknowledgement permanently blocks the store.
  let tail: Promise<unknown> = Promise.resolve();
  let stopping = false;
  function enqueue<T>(action: () => Promise<T>) {
    const run = tail.then(() => {
      if (stopping) throw workspaceUnavailable();
      return action();
    });
    tail = run.catch(() => {});
    return run;
  }
  let probing = false;
  const heartbeat = setInterval(() => {
    if (probing) return;
    probing = true;
    void enqueue(async () => { await writer.query('SELECT 1'); }).catch(() => writer.lose())
      .finally(() => { probing = false; });
  }, 1_000).unref();
  writer.onLoss(() => clearInterval(heartbeat));
  const member = `EXISTS (SELECT 1 FROM public.c4_membership WHERE workspace_id = 1 AND actor = $1)`;
  const run = <T>(action: () => Promise<T>) => enqueue(() => transaction(action));
  return {
    onLoss: writer.onLoss,
    list(actor: string) {
      return run(async () => {
        if (!(await writer.query<{ admitted: boolean }>(`SELECT ${member} AS admitted`, [actor])).rows[0]?.admitted) {
          return undefined;
        }
        return (await writer.query<SessionSummary>(`SELECT id, title, claimant FROM public.c4_session
          WHERE workspace_id = 1 ORDER BY id`)).rows;
      });
    },
    read(actor: string, id: string) {
      return run(async () => {
        const session = (await writer.query<SessionSummary>(`SELECT id, title, claimant FROM public.c4_session
          WHERE workspace_id = 1 AND id = $2 AND ${member}`, [actor, id])).rows[0];
        if (!session) return undefined;
        const turns = (await writer.query<Turn>(`SELECT position, author, prompt, reply, status, failure,
          context_lost AS "contextLost", legacy FROM public.c4_turn WHERE session_id = $1 ORDER BY position`, [id])).rows;
        return { ...session, turns } satisfies StoredSession;
      });
    },
    create(actor: string, title = 'Untitled') {
      if (!validSessionTitle(title)) return Promise.resolve(undefined);
      return run(async () => (await writer.query<SessionSummary>(`INSERT INTO public.c4_session (id, workspace_id, title, claimant)
        SELECT $2, 1, $3, $1 WHERE ${member} RETURNING id, title, claimant`, [actor, nextSessionId(), title])).rows[0]);
    },
    rename(actor: string, id: string, title: string) {
      if (!validSessionTitle(title)) return Promise.resolve(undefined);
      return run(async () => (await writer.query<SessionSummary>(`UPDATE public.c4_session SET title = $3
        WHERE workspace_id = 1 AND id = $2 AND ${member} RETURNING id, title, claimant`, [actor, id, title])).rows[0]);
    },
    claim(actor: string, id: string) {
      return run(async () => (await writer.query<SessionSummary>(`UPDATE public.c4_session SET claimant = $1
        WHERE workspace_id = 1 AND id = $2 AND ${member} RETURNING id, title, claimant`, [actor, id])).rows[0]);
    },
    admit(actor: string, id: string, prompt: string, check: () => AdmissionRefusal | undefined) {
      return run(async () => {
        const session = (await writer.query<{ claimant: string }>(`SELECT claimant FROM public.c4_session
          WHERE workspace_id = 1 AND id = $2 AND ${member}`, [actor, id])).rows[0];
        if (!session) return 'forbidden' as const;
        if (session.claimant !== actor) return 'wrong_claimant' as const;
        const refused = check();
        if (refused) return refused;
        const inserted = await writer.query<{ position: number }>(`INSERT INTO public.c4_turn
          (workspace_id, session_id, position, author, prompt, status)
          SELECT 1, $1, COALESCE(MAX(position), 0) + 1, $2, $3, 'pending'
          FROM public.c4_turn WHERE session_id = $1 RETURNING position`, [id, actor, prompt]);
        if (!inserted.rows[0]) throw workspaceUnavailable();
        return { id, position: inserted.rows[0].position, author: actor, prompt } satisfies AcceptedTurn;
      });
    },
    settle(turn: AcceptedTurn, outcome: TurnOutcome) {
      return run(async () => {
        const complete = 'reply' in outcome;
        const result = await writer.query(`UPDATE public.c4_turn SET status = $4, reply = $5, failure = $6, context_lost = $7
          WHERE session_id = $1 AND position = $2 AND author = $3 AND status = 'pending'`,
        [turn.id, turn.position, turn.author, complete ? 'complete' : 'failed', complete ? outcome.reply : null,
          complete ? null : outcome.failure, complete ? null : outcome.contextLost]);
        if (result.rowCount !== 1) throw workspaceUnavailable();
      });
    },
    async close() {
      stopping = true;
      clearInterval(heartbeat);
      await tail;
      await writer.close();
    },
  };
}

export function validSessionTitle(value: string) {
  return validTranscriptText(value) && Array.from(value).length <= 120;
}
