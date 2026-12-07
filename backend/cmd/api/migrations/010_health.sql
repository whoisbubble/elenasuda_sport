CREATE TABLE health_daily (
    account_id bigint NOT NULL REFERENCES accounts ON DELETE CASCADE,
    day date NOT NULL,
    bed_time time,
    wake_time time,
    sleep_minutes smallint,
    wellbeing text NOT NULL DEFAULT '' CHECK (char_length(wellbeing) <= 1500),
    PRIMARY KEY (account_id, day),
    CHECK (num_nonnulls(bed_time, wake_time, sleep_minutes) IN (0, 3)),
    CHECK (sleep_minutes BETWEEN 1 AND 1439)
);

CREATE TABLE health_measurements (
    account_id bigint NOT NULL REFERENCES accounts ON DELETE CASCADE,
    day date NOT NULL,
    weight_kg numeric(5,1) CHECK (weight_kg BETWEEN 35 AND 350),
    height_cm smallint CHECK (height_cm BETWEEN 120 AND 235),
    waist_cm numeric(5,1) CHECK (waist_cm BETWEEN 30 AND 300),
    PRIMARY KEY (account_id, day),
    CHECK (num_nonnulls(weight_kg, height_cm, waist_cm) > 0)
);

CREATE TABLE health_preferences (
    account_id bigint PRIMARY KEY REFERENCES accounts ON DELETE CASCADE,
    sleep_bed time,
    sleep_wake time,
    measurement_enabled boolean NOT NULL DEFAULT false,
    measurement_weekday smallint NOT NULL DEFAULT 1 CHECK (measurement_weekday BETWEEN 1 AND 7),
    measurement_time time NOT NULL DEFAULT '09:00:00',
    measurement_zone text CHECK (char_length(measurement_zone) BETWEEN 1 AND 64),
    reminder_updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((sleep_bed IS NULL) = (sleep_wake IS NULL)),
    CHECK (NOT measurement_enabled OR measurement_zone IS NOT NULL)
);

CREATE TABLE measurement_push_deliveries (
    account_id bigint NOT NULL REFERENCES accounts ON DELETE CASCADE,
    device bytea NOT NULL,
    scheduled_week date NOT NULL,
    attempts smallint NOT NULL DEFAULT 1,
    next_attempt timestamptz NOT NULL DEFAULT now() + interval '1 minute',
    finished boolean NOT NULL DEFAULT false,
    PRIMARY KEY (account_id, device)
);
