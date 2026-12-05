CREATE TABLE accounts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email text NOT NULL UNIQUE,
    password_hash bytea NOT NULL,
    kcal smallint NOT NULL DEFAULT 2000 CHECK (kcal BETWEEN 1 AND 10000),
    protein smallint NOT NULL DEFAULT 100 CHECK (protein BETWEEN 1 AND 1000),
    fat smallint NOT NULL DEFAULT 65 CHECK (fat BETWEEN 1 AND 1000),
    carbs smallint NOT NULL DEFAULT 250 CHECK (carbs BETWEEN 1 AND 2000)
);

CREATE TABLE sessions (
    token bytea PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES accounts ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE meals (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES accounts ON DELETE CASCADE,
    eaten_at timestamptz NOT NULL,
    kind text NOT NULL CHECK (kind IN ('breakfast','lunch','dinner','snack')),
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
    grams numeric(7,1) NOT NULL CHECK (grams BETWEEN 0 AND 10000),
    kcal smallint NOT NULL CHECK (kcal BETWEEN 0 AND 10000),
    protein numeric(6,1) NOT NULL CHECK (protein BETWEEN 0 AND 1000),
    fat numeric(6,1) NOT NULL CHECK (fat BETWEEN 0 AND 1000),
    carbs numeric(6,1) NOT NULL CHECK (carbs BETWEEN 0 AND 2000)
);
CREATE INDEX meals_diary ON meals(account_id, eaten_at DESC, id DESC);

CREATE TABLE ai_requests (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES accounts ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    kind text NOT NULL CHECK (kind IN ('meal','week')),
    input_tokens integer,
    cached_tokens integer,
    output_tokens integer,
    usd_nanos bigint
);
CREATE INDEX ai_requests_recent ON ai_requests(created_at, account_id);

CREATE TABLE weekly_insights (
    account_id bigint NOT NULL REFERENCES accounts ON DELETE CASCADE,
    week_start date NOT NULL,
    snapshot text NOT NULL,
    advice text NOT NULL,
    request_id bigint NOT NULL REFERENCES ai_requests,
    PRIMARY KEY (account_id, week_start)
);


CREATE INDEX ai_requests_history ON ai_requests(account_id, created_at DESC, id DESC);
