-- Offline only. Exclude concurrent writers between the emptiness check and DROP.
LOCK TABLE public.publish_operations, public.broker_operations IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.publish_operations) OR EXISTS (SELECT FROM public.broker_operations) THEN
    RAISE EXCEPTION 'Legacy operations present: reconcile against GitHub and archive before retrying'
      USING ERRCODE = 'P0A01';
  END IF;
END $$;
DROP TABLE public.publish_operations, public.broker_operations;

-- Only storage-issued evidence has the top-level marker. Arbitrary caller
-- metadata is nested under data and cannot authorize or consume a dispatch.
CREATE UNIQUE INDEX session_tool_call_once ON public.session_events ((metadata->'data'->>'toolCallId'))
  WHERE event_type='tool_call' AND metadata->>'evidence'='broker';
CREATE UNIQUE INDEX session_publish_once ON public.session_events ((metadata->'data'->>'manifestId'))
  WHERE event_type='tool_call' AND metadata->>'evidence'='broker' AND metadata->'data'->>'tool'='publish';
CREATE UNIQUE INDEX session_approval_once ON public.session_events ((metadata->'data'->>'manifestId'))
  WHERE event_type='publish_approval' AND metadata->>'evidence'='human';
