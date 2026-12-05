CREATE TABLE profiles (
    account_id bigint PRIMARY KEY REFERENCES accounts ON DELETE CASCADE,
    display_name text NOT NULL DEFAULT '' CHECK (char_length(display_name) <= 40),
    share_diary boolean NOT NULL DEFAULT false CHECK (NOT share_diary OR char_length(btrim(display_name)) > 0),
    avatar_jpeg bytea CHECK (octet_length(avatar_jpeg) <= 65536),
    avatar_revision bigint NOT NULL DEFAULT 0
);
