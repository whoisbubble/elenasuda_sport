CREATE TABLE comments (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    recipient_id bigint NOT NULL REFERENCES accounts ON DELETE CASCADE,
    author_id bigint NOT NULL REFERENCES accounts ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500)
);
CREATE INDEX comments_recipient_time ON comments(recipient_id, created_at, id);
CREATE INDEX comments_author_time ON comments(author_id, created_at);
CREATE INDEX comments_expiry ON comments(created_at);
