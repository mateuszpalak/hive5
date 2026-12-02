-- PLQ-543 (D54): external workspace integrations per device, keyed by tool (herdr now, Orca and Rex
-- later), instead of one pair of columns per tool. A missing tool = both directions off.
--   {"herdr": {"export": true, "import": false}}
-- Existing rows: the herdr switches of migration 803 move into `integrations.herdr` (only rows with
-- at least one switch on get an entry; both off reads the same as no entry), then the old columns
-- are dropped. Idempotent: every step checks what is already there.
ALTER TABLE runner_devices ADD COLUMN IF NOT EXISTS integrations jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'runner_devices' AND column_name = 'herdr_export'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'runner_devices' AND column_name = 'herdr_import'
  ) THEN
    UPDATE runner_devices
       SET integrations = integrations || jsonb_build_object('herdr', jsonb_build_object('export', herdr_export, 'import', herdr_import))
     WHERE (herdr_export OR herdr_import) AND NOT (integrations ? 'herdr');
  END IF;
END
$$;

ALTER TABLE runner_devices DROP COLUMN IF EXISTS herdr_export;
ALTER TABLE runner_devices DROP COLUMN IF EXISTS herdr_import;
