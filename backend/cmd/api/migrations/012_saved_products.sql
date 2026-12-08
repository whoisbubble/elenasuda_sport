CREATE TABLE saved_products (
    account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    product_key text NOT NULL,
    name text NOT NULL,
    card jsonb NOT NULL,
    PRIMARY KEY (account_id, product_key)
);
CREATE INDEX saved_products_name ON saved_products (account_id, lower(name));
