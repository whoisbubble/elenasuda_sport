package main

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/jackc/pgx/v5"
)

type measurementPush struct {
	account, subID int64
	device         []byte
	week           time.Time
	sub            webpush.Subscription
}

func (a *app) deliverMeasurementReminders(ctx context.Context, client webpush.HTTPClient) error {
	rows, err := a.db.Query(ctx, `
		WITH candidates AS (
			SELECT h.account_id, sub.id AS sub_id, sha256(convert_to(sub.endpoint,'UTF8')) AS device,
			       day.due_day - (h.measurement_weekday-1) AS scheduled_week,
			       sub.endpoint,sub.p256dh,sub.auth, due.at AS due_at
			FROM health_preferences h
			JOIN sessions s ON s.account_id=h.account_id AND s.expires_at>now()
			JOIN push_subscriptions sub ON sub.session_token=s.token
			LEFT JOIN push_preferences prefs ON prefs.account_id=h.account_id
			CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE h.measurement_zone)::date AS local_day) local
			CROSS JOIN LATERAL (
				SELECT local.local_day - ((extract(isodow FROM local.local_day)::int - h.measurement_weekday + 7) % 7) AS due_day
			) day
			CROSS JOIN LATERAL (SELECT (day.due_day+h.measurement_time) AT TIME ZONE h.measurement_zone AS at) due
			WHERE h.measurement_enabled AND coalesce(prefs.reminders,true)
			  AND due.at BETWEEN greatest(now()-interval '6 hours',h.reminder_updated_at) AND now()
		), ready AS (
			SELECT c.* FROM candidates c
			LEFT JOIN measurement_push_deliveries d ON d.account_id=c.account_id AND d.device=c.device
			WHERE (
				d.scheduled_week IS NULL OR d.scheduled_week<c.scheduled_week OR
				(d.scheduled_week=c.scheduled_week AND NOT d.finished AND d.attempts<4 AND d.next_attempt<=now())
			) AND NOT EXISTS (
				SELECT 1 FROM health_measurements m WHERE m.account_id=c.account_id
				AND m.day >= c.scheduled_week AND m.day < c.scheduled_week+7
			)
			ORDER BY c.due_at,c.sub_id LIMIT 10
		), leased AS (
			INSERT INTO measurement_push_deliveries(account_id,device,scheduled_week)
			SELECT account_id,device,scheduled_week FROM ready
			ON CONFLICT (account_id,device) DO UPDATE SET scheduled_week=excluded.scheduled_week,
			  attempts=CASE WHEN measurement_push_deliveries.scheduled_week=excluded.scheduled_week
			            THEN measurement_push_deliveries.attempts+1 ELSE 1 END,
			  next_attempt=now()+interval '1 minute',finished=false
			WHERE measurement_push_deliveries.scheduled_week<excluded.scheduled_week
			  OR (measurement_push_deliveries.scheduled_week=excluded.scheduled_week AND NOT measurement_push_deliveries.finished
			     AND measurement_push_deliveries.attempts<4 AND measurement_push_deliveries.next_attempt<=now())
			RETURNING account_id,device,scheduled_week
		)
		SELECT l.account_id,l.device,l.scheduled_week,r.sub_id,r.endpoint,r.p256dh,r.auth
		FROM leased l JOIN ready r USING (account_id,device,scheduled_week)
	`)
	if err != nil {
		return err
	}
	due, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (measurementPush, error) {
		var d measurementPush
		err := row.Scan(&d.account, &d.device, &d.week, &d.subID, &d.sub.Endpoint, &d.sub.Keys.P256dh, &d.sub.Keys.Auth)
		return d, err
	})
	if err != nil {
		return err
	}
	payload, _ := json.Marshal(map[string]string{
		"title": "Как жизнь?", "body": "Время обновить замеры.", "url": "/#health/measure", "tag": "weekly-measurements",
	})
	for _, d := range due {
		status := a.sendWebPush(ctx, client, &d.sub, payload)
		if status == http.StatusNotFound || status == http.StatusGone {
			if _, err := a.db.Exec(ctx, "DELETE FROM push_subscriptions WHERE id=$1", d.subID); err != nil {
				return err
			}
		}
		if pushFinished(status) {
			if _, err := a.db.Exec(ctx, `
				UPDATE measurement_push_deliveries SET finished=true WHERE account_id=$1 AND device=$2 AND scheduled_week=$3
			`, d.account, d.device, d.week); err != nil {
				return err
			}
		}
	}
	return nil
}
