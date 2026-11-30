-- PLQ-440: the chain brake's X % rule counts the 5-hour window of the provider of the agent that
-- runs the turn (Claude or Codex, D29), not only the payer's Claude window.
--
-- agent_chains.start_windows:  { "<provider>": { "usedPercent": n, "resetsAt": iso | null } }
--   the payer's 5-hour window of that provider when the chain first started one of its agents
--   (no key: no reading yet, the share stays unknown)
-- agent_chains.extra_percents: { "<provider>": n }: "Continue (+N)" raised that provider's allowance
-- agent_chain_brakes.provider: whose window the card reports (the one that braked, or the provider of
--   the first waiting agent when the run count braked)
--
-- Existing rows: the Claude baseline / extra share move into the maps under "claude"; the old
-- columns stay (unused from now on). Idempotent.

ALTER TABLE agent_chains ADD COLUMN IF NOT EXISTS start_windows jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE agent_chains ADD COLUMN IF NOT EXISTS extra_percents jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE agent_chain_brakes ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'claude';

UPDATE agent_chains
SET start_windows = start_windows || jsonb_build_object('claude', jsonb_build_object(
  'usedPercent', start_used_percent::float8,
  'resetsAt', CASE WHEN start_resets_at IS NULL THEN NULL ELSE to_char(start_resets_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END))
WHERE start_used_percent IS NOT NULL AND NOT (start_windows ? 'claude');

UPDATE agent_chains
SET extra_percents = extra_percents || jsonb_build_object('claude', extra_percent::float8)
WHERE extra_percent > 0 AND NOT (extra_percents ? 'claude');
