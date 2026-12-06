CREATE TABLE planned_meals (LIKE meals INCLUDING ALL);
ALTER TABLE planned_meals ADD FOREIGN KEY (account_id) REFERENCES accounts ON DELETE CASCADE;

CREATE TABLE recipes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES accounts ON DELETE CASCADE,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
    ingredients text NOT NULL CHECK (char_length(ingredients) BETWEEN 1 AND 3000),
    method text NOT NULL CHECK (char_length(method) <= 5000),
    source text NOT NULL CHECK (char_length(source) <= 1000),
    servings smallint NOT NULL CHECK (servings BETWEEN 1 AND 100),
    has_nutrition boolean NOT NULL,
    grams numeric(7,1) NOT NULL CHECK (grams BETWEEN 0 AND 10000),
    kcal smallint NOT NULL CHECK (kcal BETWEEN 0 AND 10000),
    protein numeric(6,1) NOT NULL CHECK (protein BETWEEN 0 AND 1000),
    fat numeric(6,1) NOT NULL CHECK (fat BETWEEN 0 AND 1000),
    carbs numeric(6,1) NOT NULL CHECK (carbs BETWEEN 0 AND 2000)
);
CREATE INDEX recipes_account ON recipes(account_id,id DESC);
