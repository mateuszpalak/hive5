-- Person profiles: what a user tells the team about themselves (Ustawienia → Przegląd i profil).
-- `name` / `avatar_url` stay the effective values everything reads; Google sign-in keeps refreshing
-- them only until the person picks their own (name_custom / avatar_custom). The Google photo is kept
-- in provider_avatar_url so „Przywróć zdjęcie z Google” works.

ALTER TABLE users
  ADD COLUMN title               text NOT NULL DEFAULT '' CHECK (char_length(title) <= 80),
  ADD COLUMN timezone            text CHECK (timezone IS NULL OR char_length(timezone) <= 64),
  ADD COLUMN status_emoji        text CHECK (status_emoji IS NULL OR char_length(status_emoji) <= 16),
  ADD COLUMN status_text         text NOT NULL DEFAULT '' CHECK (char_length(status_text) <= 100),
  ADD COLUMN name_custom         boolean NOT NULL DEFAULT false,
  ADD COLUMN avatar_custom       boolean NOT NULL DEFAULT false,
  ADD COLUMN provider_avatar_url text;

UPDATE users SET provider_avatar_url = avatar_url;
