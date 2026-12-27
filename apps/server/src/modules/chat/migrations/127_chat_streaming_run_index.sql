CREATE INDEX chat_messages_streaming_run_idx ON chat_messages ((metadata ->> 'runId'))
  WHERE metadata @> '{"streaming": true}'::jsonb AND deleted_at IS NULL;
