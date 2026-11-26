-- Marketplace automations created without their required settings (labels of the missing ones).
-- The UI shows a "wymaga konfiguracji" banner; filling the settings enables the automation.
ALTER TABLE automations ADD COLUMN config_missing jsonb NOT NULL DEFAULT '[]'::jsonb;
