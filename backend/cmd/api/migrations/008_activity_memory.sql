ALTER TABLE tracker_items ADD COLUMN activity_day date;
CREATE INDEX tracker_workout_activity_day ON tracker_items (account_id, activity_day)
  WHERE kind='workout' AND done_at IS NOT NULL AND activity_day IS NOT NULL;

INSERT INTO tracker_items (account_id, kind, title, body, scheduled_day, done_at, minutes, activity_day)
SELECT account_id, 'workout', 'Активность', body, activity_date,
       (activity_date + time '12:00') AT TIME ZONE 'Asia/Vladivostok', minutes, activity_date
FROM activity_notes ORDER BY id;
DROP TABLE activity_notes;

CREATE TABLE assistant_memory (
  account_id bigint PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  summary text NOT NULL DEFAULT '' CHECK (char_length(summary) <= 360),
  week_start date,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((summary = '') = (week_start IS NULL))
);
