-- Dashboard module, v3 (PLAN §15.1 p.9): state of the person's inbox („Skrzynka”).
-- Items themselves are aggregated live from other modules; only per-person state lives here.

-- Read / done / snoozed state of one inbox item for one person. An item resurfaces (unread, not
-- done) when it has activity newer than `read_at` / `done_at`.
CREATE TABLE dashboard_inbox_state (
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  item_id         text NOT NULL CHECK (char_length(item_id) BETWEEN 1 AND 300),
  conversation_id text NOT NULL CHECK (char_length(conversation_id) BETWEEN 1 AND 300),
  read_at         timestamptz,
  done_at         timestamptz,
  snoozed_until   timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, org_id, item_id)
);
CREATE INDEX dashboard_inbox_state_conv_idx ON dashboard_inbox_state (user_id, org_id, conversation_id);

-- Unsent replies typed in the inbox details panel (filter „Szkice”). One per conversation.
CREATE TABLE dashboard_inbox_drafts (
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  org_id     uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  channel_id uuid NOT NULL,
  -- '' = the channel itself (no thread); keeps the primary key simple
  thread_key text NOT NULL DEFAULT '',
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 40000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, org_id, channel_id, thread_key)
);

-- Mirror of the person's reminders built from `reminder.changed` / `reminder.fired` events. Used
-- only when no `reminders` service is provided by the owning module.
CREATE TABLE dashboard_reminder_mirror (
  reminder_id uuid PRIMARY KEY,
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status      text NOT NULL,
  remind_at   timestamptz NOT NULL,
  data        jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dashboard_reminder_mirror_user_idx ON dashboard_reminder_mirror (user_id, org_id, status, remind_at);
