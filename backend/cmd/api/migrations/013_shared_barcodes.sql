CREATE TABLE barcode_products (
    barcode text PRIMARY KEY CHECK (barcode ~ '^[0-9]{14}$'),
    name text NOT NULL,
    card jsonb NOT NULL
);
CREATE INDEX barcode_products_name ON barcode_products (lower(name));

-- Prefer a label when different accounts have saved conflicting values.
INSERT INTO barcode_products (barcode, name, card)
SELECT DISTINCT ON (product_key) product_key, name, card - 'productNote'
FROM saved_products
WHERE product_key ~ '^[0-9]{14}$'
ORDER BY product_key, CASE card->>'provider' WHEN 'label' THEN 0 WHEN 'web' THEN 2 ELSE 1 END, account_id;
