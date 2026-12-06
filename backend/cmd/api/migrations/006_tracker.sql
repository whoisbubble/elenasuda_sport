CREATE TABLE tracker_items (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('task','note','workout')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 140),
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 4000),
  scheduled_day date,
  remind_at timestamptz,
  done_at timestamptz,
  minutes integer NOT NULL DEFAULT 0 CHECK (minutes BETWEEN 0 AND 1440),
  steps jsonb NOT NULL DEFAULT '[]',
  reminder_version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tracker_owner ON tracker_items (account_id, updated_at DESC, id DESC);
CREATE INDEX tracker_workout_history ON tracker_items (account_id, done_at) WHERE kind='workout' AND done_at IS NOT NULL;
CREATE INDEX tracker_due ON tracker_items (remind_at) WHERE done_at IS NULL AND remind_at IS NOT NULL;

CREATE TABLE push_identity (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  public_key text NOT NULL,
  private_key text NOT NULL
);
CREATE TABLE push_subscriptions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_token bytea NOT NULL REFERENCES sessions(token) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL
);
CREATE INDEX push_sessions ON push_subscriptions (session_token);

CREATE TABLE push_deliveries (
  subscription_id bigint NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
  item_id bigint NOT NULL REFERENCES tracker_items(id) ON DELETE CASCADE,
  version bigint NOT NULL,
  attempts integer NOT NULL DEFAULT 1,
  next_attempt timestamptz NOT NULL DEFAULT now() + interval '1 minute',
  finished boolean NOT NULL DEFAULT false,
  PRIMARY KEY (subscription_id, item_id)
);
CREATE INDEX push_delivery_item ON push_deliveries (item_id);
