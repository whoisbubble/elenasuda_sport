CREATE TABLE assistant_profiles (
    account_id bigint PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    context text NOT NULL DEFAULT '' CHECK (char_length(context) <= 1000),
    share_wellbeing boolean NOT NULL DEFAULT false
);

CREATE TABLE health_insights (
    account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    scope text NOT NULL CHECK (scope IN ('overall','food','workout','sleep','wellbeing','measurements','plans')),
    period text NOT NULL CHECK (period IN ('day','week')),
    start_day date NOT NULL,
    snapshot text NOT NULL,
    advice text NOT NULL,
    request_id bigint NOT NULL REFERENCES ai_requests(id) ON DELETE CASCADE,
    PRIMARY KEY (account_id, scope, period, start_day)
);
