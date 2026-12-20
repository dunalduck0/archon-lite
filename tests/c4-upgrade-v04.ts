import { createHash } from 'node:crypto';
import type pg from 'pg';

// PostgreSQL DDL used by initializeWorkspace at released SHA 9499bfa.
const released = `CREATE TABLE public.c4_workspace (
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
  INSERT INTO public.c4_workspace VALUES (1, 1);
  INSERT INTO public.c4_membership VALUES (1, 'alice'), (1, 'bob')`;

export const nativeId = 'N'.repeat(24);
export const importedId = 'I'.repeat(24);
const abandoned = 'abandoned earlier prompt c4ǽ';
const prompt = 'ordered prompt c4🦔';
const reply = 'full preserved answer c4\nline 2';
const pending = 'later unsettled prompt c4';
export const fixtureText = [abandoned, prompt, reply, pending];

export async function seedReleased(client: pg.Client, imported: boolean) {
  await client.query(released);
  await client.query(`INSERT INTO public.c4_session VALUES ($1, 1, '<Native 🦔>', 'bob')`, [nativeId]);
  await client.query(`INSERT INTO public.c4_turn VALUES
    (1, $1, 1, 'alice', $2, $3, 'complete', NULL, NULL, false),
    (1, $1, 2, 'bob', $4, NULL, 'failed', 'model_unavailable', false, false),
    (1, $1, 3, 'bob', $5, NULL, $6, $7, $8, false)`,
  [nativeId, prompt, reply, abandoned, pending, imported ? 'failed' : 'pending',
    imported ? 'timeout' : null, imported ? true : null]);
  if (!imported) return;
  await client.query(`CREATE TABLE public.c4_transcript (
    singleton boolean PRIMARY KEY CHECK (singleton), version integer NOT NULL, payload jsonb NOT NULL, source_digest text)`);
  await client.query(`INSERT INTO public.c4_transcript VALUES (true, 1, $1, $2)`, [JSON.stringify({
    messages: [{ role: 'user', text: abandoned }, { role: 'user', text: prompt },
      { role: 'assistant', text: reply }, { role: 'user', text: pending }], pending: true, error: null,
  }), 'a'.repeat(64)]);
  const { rows: [source] } = await client.query(`SELECT payload, source_digest FROM public.c4_transcript`);
  const digest = createHash('sha256').update(JSON.stringify([1, source.source_digest, source.payload])).digest('hex');
  await client.query(`INSERT INTO public.c4_session VALUES ($1, 1, '<Renamed imported history>', 'alice')`, [importedId]);
  await client.query(`INSERT INTO public.c4_turn VALUES
    (1, $1, 1, 'bob', $2, NULL, 'legacy_unanswered', NULL, NULL, true),
    (1, $1, 2, 'bob', $3, $4, 'complete', NULL, NULL, true),
    (1, $1, 3, 'bob', $5, NULL, 'pending', NULL, NULL, true)`, [importedId, abandoned, prompt, reply, pending]);
  await client.query(`INSERT INTO public.c4_cutover VALUES (1, $1, 'bob', $2)`, [digest, importedId]);
}
