CREATE TABLE direct_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sender_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  recipient_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  UNIQUE (sender_id, request_id),
  CHECK (sender_id <> recipient_id)
);
CREATE INDEX direct_thread ON direct_messages (least(sender_id,recipient_id), greatest(sender_id,recipient_id), id DESC);
CREATE INDEX direct_sender ON direct_messages (sender_id, created_at DESC);
CREATE INDEX direct_recipient ON direct_messages (recipient_id);
CREATE INDEX direct_unread ON direct_messages (recipient_id, sender_id, id) WHERE read_at IS NULL;

CREATE TABLE push_preferences (
  account_id bigint PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  chats boolean NOT NULL DEFAULT false,
  comments boolean NOT NULL DEFAULT false,
  reminders boolean NOT NULL DEFAULT true
);

CREATE TABLE social_push_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subscription_id bigint NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
  message_id bigint REFERENCES direct_messages(id) ON DELETE CASCADE,
  comment_id bigint REFERENCES comments(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  next_attempt timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  CHECK ((message_id IS NULL) <> (comment_id IS NULL))
);
CREATE INDEX social_push_due ON social_push_outbox (next_attempt, id);
CREATE INDEX social_push_sub ON social_push_outbox (subscription_id);
CREATE INDEX social_push_messages ON social_push_outbox (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX social_push_comments ON social_push_outbox (comment_id) WHERE comment_id IS NOT NULL;
