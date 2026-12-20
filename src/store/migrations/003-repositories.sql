-- 003: repository sessions and tool entries (C-05, C-08, v0.5).
-- A session without a repository stays chat-only; repository and branch are set together, and a
-- worktree or an in-progress tool call only on a repository session. Messages gain role 'tool',
-- whose name, argument summary and status are set for that role only and whose text is at most
-- 4 KB. Existing rows are chat-only and stay valid.
-- Applied migrations are never edited (A-15); change the schema in a new numbered file.

ALTER TABLE sessions
  ADD COLUMN repository text CHECK (repository <> ''),
  ADD COLUMN branch text CHECK (branch <> ''),
  ADD COLUMN worktree text CHECK (worktree <> ''),
  ADD COLUMN pending_tool_name text CHECK (pending_tool_name <> ''),
  ADD COLUMN pending_tool_summary text,
  ADD CONSTRAINT sessions_repository_branch CHECK ((repository IS NULL) = (branch IS NULL)),
  ADD CONSTRAINT sessions_worktree_repository CHECK (worktree IS NULL OR repository IS NOT NULL),
  ADD CONSTRAINT sessions_pending_tool CHECK (
    (pending_tool_name IS NULL) = (pending_tool_summary IS NULL)
    AND (pending_tool_name IS NULL OR (state = 'running' AND repository IS NOT NULL))
  );

ALTER TABLE messages DROP CONSTRAINT messages_role_check;

ALTER TABLE messages
  ADD COLUMN tool_name text CHECK (tool_name <> ''),
  ADD COLUMN tool_summary text,
  ADD COLUMN tool_status text CHECK (tool_status IN ('ok', 'failed', 'refused', 'interrupted')),
  ADD CONSTRAINT messages_role_check CHECK (role IN ('user', 'assistant', 'notice', 'tool')),
  ADD CONSTRAINT messages_tool_fields CHECK (
    (role = 'tool') = (tool_name IS NOT NULL)
    AND (role = 'tool') = (tool_summary IS NOT NULL)
    AND (role = 'tool') = (tool_status IS NOT NULL)
  ),
  ADD CONSTRAINT messages_tool_text CHECK (role <> 'tool' OR octet_length(text) <= 4096);
