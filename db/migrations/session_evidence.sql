-- Offline retirement intentionally discards all legacy operation rows.
DROP TABLE public.publish_operations, public.broker_operations;

-- Only storage-issued evidence has the top-level marker. Arbitrary caller
-- metadata is nested under data and cannot authorize or consume a dispatch.
CREATE UNIQUE INDEX session_tool_call_once ON public.session_events ((metadata->'data'->>'toolCallId'))
  WHERE event_type='tool_call' AND metadata->>'evidence'='broker';
CREATE UNIQUE INDEX session_publish_once ON public.session_events ((metadata->'data'->>'manifestId'))
  WHERE event_type='tool_call' AND metadata->>'evidence'='broker' AND metadata->'data'->>'tool'='publish';
CREATE UNIQUE INDEX session_approval_once ON public.session_events ((metadata->'data'->>'manifestId'))
  WHERE event_type='publish_approval' AND metadata->>'evidence'='human';
