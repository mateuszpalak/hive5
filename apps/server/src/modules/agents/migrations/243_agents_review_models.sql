-- PLQ-540 (D52): the model an agent reviews code with, a JSON array of reviewer specs:
-- {"kind":"model","provider":"codex","model":"gpt-6.2-sol"} or {"kind":"different_from_author"}.
-- NULL (every existing agent) = the agent's own model, as before; no data changes.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS review_models jsonb;
