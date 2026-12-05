CREATE TABLE coaching_profiles (
    account_id bigint PRIMARY KEY REFERENCES accounts ON DELETE CASCADE,
    aim text NOT NULL CHECK (aim IN ('maintain','lose','gain','performance')),
    routine text NOT NULL CHECK (char_length(routine) <= 240),
    age smallint NOT NULL CHECK (age = 0 OR age BETWEEN 18 AND 90),
    height_cm smallint NOT NULL CHECK (height_cm = 0 OR height_cm BETWEEN 120 AND 235),
    weight_kg numeric(5,1) NOT NULL CHECK (weight_kg = 0 OR weight_kg BETWEEN 35 AND 350),
    formula text NOT NULL CHECK (formula IN ('','female','male')),
    activity text NOT NULL CHECK (activity IN ('low','light','moderate','high'))
);

CREATE TABLE activity_notes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES accounts ON DELETE CASCADE,
    activity_date date NOT NULL,
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 360),
    minutes smallint NOT NULL DEFAULT 0 CHECK (minutes BETWEEN 0 AND 1440)
);
CREATE INDEX activity_notes_diary ON activity_notes (account_id, activity_date, id);

ALTER TABLE ai_requests DROP CONSTRAINT ai_requests_kind_check;
ALTER TABLE ai_requests ADD COLUMN goal_day date,
    ADD CONSTRAINT ai_requests_kind_check CHECK (kind IN ('meal','week','goal')),
    ADD CONSTRAINT ai_requests_goal_day_check CHECK ((kind='goal')=(goal_day IS NOT NULL)),
    ADD CONSTRAINT ai_requests_goal_day_unique UNIQUE (account_id, goal_day);

CREATE TABLE goal_suggestions (
    request_id bigint PRIMARY KEY REFERENCES ai_requests ON DELETE CASCADE,
    kcal smallint NOT NULL CHECK (kcal BETWEEN 1500 AND 5000),
    protein smallint NOT NULL CHECK (protein BETWEEN 1 AND 1000),
    fat smallint NOT NULL CHECK (fat BETWEEN 1 AND 1000),
    carbs smallint NOT NULL CHECK (carbs BETWEEN 1 AND 2000),
    advice text NOT NULL,
    from_ai boolean NOT NULL
);
