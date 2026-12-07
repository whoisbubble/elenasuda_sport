package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/jackc/pgx/v5"
)

type pushIdentity struct{ public, private string }

func (a *app) loadPushIdentity(ctx context.Context) error {
	const query = "SELECT public_key,private_key FROM push_identity WHERE singleton"
	err := a.db.QueryRow(ctx, query).Scan(&a.push.public, &a.push.private)
	if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	private, public, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		return err
	}
	if _, err := a.db.Exec(ctx, "INSERT INTO push_identity (public_key,private_key) VALUES ($1,$2) ON CONFLICT DO NOTHING", public, private); err != nil {
		return err
	}
	return a.db.QueryRow(ctx, query).Scan(&a.push.public, &a.push.private)
}

func (a *app) pushKey(w http.ResponseWriter, r *http.Request, _ account) {
	digest, _ := sessionDigest(r)
	var active bool
	err := a.db.QueryRow(r.Context(), "SELECT EXISTS(SELECT 1 FROM push_subscriptions WHERE session_token=$1)", digest).Scan(&active)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, map[string]any{"key": a.push.public, "active": active})
}

func pushEndpoint(value string) bool {
	endpoint, err := url.Parse(value)
	if err != nil || len(value) > 2048 || endpoint.Scheme != "https" || endpoint.User != nil ||
		endpoint.Fragment != "" || endpoint.Port() != "" || endpoint.Path == "" {
		return false
	}
	host := strings.ToLower(endpoint.Hostname())
	return host == "fcm.googleapis.com" || strings.HasSuffix(host, ".push.apple.com") ||
		strings.HasSuffix(host, ".push.services.mozilla.com") || strings.HasSuffix(host, ".notify.windows.com")
}

func keyLength(value string, length int) bool {
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	return err == nil && len(decoded) == length
}

func (a *app) savePush(w http.ResponseWriter, r *http.Request, _ account) {
	digest, _ := sessionDigest(r)
	var input struct {
		Endpoint string       `json:"endpoint"`
		Keys     webpush.Keys `json:"keys"`
	}
	if !decode(w, r, 4096, &input) {
		return
	}
	if !pushEndpoint(input.Endpoint) {
		fail(w, 400, "Этот браузер не поддерживается для уведомлений.")
		return
	}
	ctx := r.Context()
	if r.Method == http.MethodDelete {
		if _, err := a.db.Exec(ctx, "DELETE FROM push_subscriptions WHERE session_token=$1 AND endpoint=$2", digest, input.Endpoint); err != nil {
			unexpected(w, err)
			return
		}
	} else {
		if !keyLength(input.Keys.P256dh, 65) || !keyLength(input.Keys.Auth, 16) {
			fail(w, 400, "Не удалось проверить подписку. Попробуйте включить уведомления снова.")
			return
		}
		// Moving a browser subscription to a new login must also discard its old deliveries.
		err := pgx.BeginFunc(ctx, a.db, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `INSERT INTO push_subscriptions (session_token,endpoint,p256dh,auth) VALUES ($1,$2,$3,$4)
				ON CONFLICT (endpoint) DO UPDATE SET session_token=excluded.session_token,p256dh=excluded.p256dh,auth=excluded.auth
				WHERE push_subscriptions.session_token=excluded.session_token`, digest, input.Endpoint, input.Keys.P256dh, input.Keys.Auth); err != nil {
				return err
			}
			var bound bool
			if err := tx.QueryRow(ctx, `SELECT session_token=$1 FROM push_subscriptions WHERE endpoint=$2 FOR UPDATE`, digest, input.Endpoint).Scan(&bound); err != nil {
				return err
			}
			if !bound {
				if _, err := tx.Exec(ctx, "DELETE FROM push_subscriptions WHERE endpoint=$1", input.Endpoint); err != nil {
					return err
				}
				_, err := tx.Exec(ctx, "INSERT INTO push_subscriptions (session_token,endpoint,p256dh,auth) VALUES ($1,$2,$3,$4)", digest, input.Endpoint, input.Keys.P256dh, input.Keys.Auth)
				return err
			}
			return nil
		})
		if err != nil {
			unexpected(w, err)
			return
		}
	}
	send(w, 200, map[string]bool{"ok": true})
}

type duePush struct {
	subID, itemID, version int64
	kind                   string
	sub                    webpush.Subscription
}

func (a *app) remind(ctx context.Context) {
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	client := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for {
		if err := a.deliverReminders(ctx, client); err != nil && ctx.Err() == nil {
			slog.Warn("process reminders", "error", err)
		}
		if err := a.deliverSocialPush(ctx, client); err != nil && ctx.Err() == nil {
			slog.Warn("process social notifications", "error", err)
		}
		if err := a.deliverMeasurementReminders(ctx, client); err != nil && ctx.Err() == nil {
			slog.Warn("process measurement reminders", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (a *app) deliverReminders(ctx context.Context, client webpush.HTTPClient) error {
	rows, err := a.db.Query(ctx, `SELECT p.id,t.id,t.reminder_version,t.kind,p.endpoint,p.p256dh,p.auth
		FROM tracker_items t JOIN sessions s ON s.account_id=t.account_id AND s.expires_at>now()
		JOIN push_subscriptions p ON p.session_token=s.token
		LEFT JOIN push_deliveries d ON d.subscription_id=p.id AND d.item_id=t.id
		WHERE t.done_at IS NULL AND t.remind_at BETWEEN now()-interval '6 hours' AND now()
		AND NOT EXISTS (SELECT 1 FROM push_preferences pref WHERE pref.account_id=t.account_id AND NOT pref.reminders)
		AND (d.version IS DISTINCT FROM t.reminder_version OR (NOT d.finished AND d.attempts<4 AND d.next_attempt<=now()))
		ORDER BY t.remind_at,t.id,p.id LIMIT 20`)
	if err != nil {
		return err
	}
	batch := make([]duePush, 0, 20)
	for rows.Next() {
		var d duePush
		if err := rows.Scan(&d.subID, &d.itemID, &d.version, &d.kind, &d.sub.Endpoint, &d.sub.Keys.P256dh, &d.sub.Keys.Auth); err != nil {
			rows.Close()
			return err
		}
		batch = append(batch, d)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, d := range batch {
		if err := a.deliverReminder(ctx, client, d); err != nil {
			return err
		}
	}
	return nil
}

func (a *app) deliverReminder(ctx context.Context, client webpush.HTTPClient, d duePush) error {
	tag, err := a.db.Exec(ctx, `INSERT INTO push_deliveries (subscription_id,item_id,version)
		SELECT p.id,t.id,t.reminder_version FROM tracker_items t JOIN sessions s ON s.account_id=t.account_id AND s.expires_at>now()
		JOIN push_subscriptions p ON p.session_token=s.token
		WHERE p.id=$1 AND t.id=$2 AND t.reminder_version=$3 AND t.done_at IS NULL AND t.remind_at<=now()
		AND NOT EXISTS (SELECT 1 FROM push_preferences pref WHERE pref.account_id=t.account_id AND NOT pref.reminders)
		ON CONFLICT (subscription_id,item_id) DO UPDATE SET version=excluded.version,
		attempts=CASE WHEN push_deliveries.version=excluded.version THEN push_deliveries.attempts+1 ELSE 1 END,
		finished=false,next_attempt=now()+interval '1 minute'
		WHERE push_deliveries.version<excluded.version OR (push_deliveries.version=excluded.version AND NOT push_deliveries.finished
		AND push_deliveries.attempts<4 AND push_deliveries.next_attempt<=now())`, d.subID, d.itemID, d.version)
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	target, body := "/#plans", "На это время запланировано дело."
	if d.kind == "workout" {
		target, body = "/#workouts", "На это время запланирована тренировка."
	}
	payload, _ := json.Marshal(map[string]string{"title": "Как жизнь?", "body": body, "url": target, "tag": "tracker-" + strconv.FormatInt(d.itemID, 10)})
	status := a.sendWebPush(ctx, client, &d.sub, payload)
	switch {
	case status == http.StatusNotFound || status == http.StatusGone:
		_, err = a.db.Exec(ctx, "DELETE FROM push_subscriptions WHERE id=$1", d.subID)
	case pushFinished(status):
		_, err = a.db.Exec(ctx, "UPDATE push_deliveries SET finished=true WHERE subscription_id=$1 AND item_id=$2 AND version=$3", d.subID, d.itemID, d.version)
	}
	return err
}

func (a *app) sendWebPush(ctx context.Context, client webpush.HTTPClient, sub *webpush.Subscription, payload []byte) int {
	if !pushEndpoint(sub.Endpoint) {
		return http.StatusGone
	}
	res, err := webpush.SendNotificationWithContext(ctx, payload, sub, &webpush.Options{
		HTTPClient: client, Subscriber: strings.Replace(a.origin, "http://", "https://", 1), VAPIDPublicKey: a.push.public,
		VAPIDPrivateKey: a.push.private, TTL: 1800, Urgency: webpush.UrgencyNormal,
	})
	if err != nil {
		return 0
	}
	res.Body.Close()
	return res.StatusCode
}

func pushFinished(status int) bool {
	return status >= 200 && status < 300 || status >= 400 && status < 500 && status != 429 && status != 408
}
