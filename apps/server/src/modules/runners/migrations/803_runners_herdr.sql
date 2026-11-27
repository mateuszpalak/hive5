-- herdr integration (docs/HIVE-CORE.md §17), opt-in per device and per direction:
-- export = Hive5 sessions on the device appear in herdr, import = herdr sessions appear in Hive5.
ALTER TABLE runner_devices ADD COLUMN IF NOT EXISTS herdr_export boolean NOT NULL DEFAULT false;
ALTER TABLE runner_devices ADD COLUMN IF NOT EXISTS herdr_import boolean NOT NULL DEFAULT false;
