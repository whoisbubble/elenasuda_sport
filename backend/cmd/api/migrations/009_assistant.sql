ALTER TABLE ai_requests DROP CONSTRAINT ai_requests_kind_check,
    ADD CONSTRAINT ai_requests_kind_check CHECK (kind IN ('meal','week','goal','assistant'));

ALTER TABLE tracker_items ADD COLUMN planned_time time without time zone;
