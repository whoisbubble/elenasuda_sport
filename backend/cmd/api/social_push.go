package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/jackc/pgx/v5"
)

type pushPreferences struct {
	Chats     bool `json:"chats"`
	Comments  bool `json:"comments"`
	Reminders bool `json:"reminders"`
}

func (a *app) pushPreferences(w http.ResponseWriter, r *http.Request, user account) {
	var prefs pushPreferences
	err := a.db.QueryRow(r.Context(), `
		SELECT coalesce(p.chats,false),coalesce(p.comments,false),coalesce(p.reminders,true)
		FROM accounts a LEFT JOIN push_preferences p ON p.account_id=a.id WHERE a.id=$1
	`, user.ID).Scan(&prefs.Chats, &prefs.Comments, &prefs.Reminders)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, prefs)
}

func (a *app) savePushPreferences(w http.ResponseWriter, r *http.Request, user account) {
	var input struct {
		Chats     *bool `json:"chats"`
		Comments  *bool `json:"comments"`
		Reminders *bool `json:"reminders"`
	}
	if !decode(w, r, 1024, &input) {
		return
	}
	if input.Chats == nil || input.Comments == nil || input.Reminders == nil {
		fail(w, 400, "Проверьте настройки уведомлений.")
		return
	}
	_, err := a.db.Exec(r.Context(), `
		INSERT INTO push_preferences(account_id,chats,comments,reminders) VALUES($1,$2,$3,$4)
		ON CONFLICT (account_id) DO UPDATE SET chats=excluded.chats,comments=excluded.comments,reminders=excluded.reminders
	`, user.ID, *input.Chats, *input.Comments, *input.Reminders)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, pushPreferences{Chats: *input.Chats, Comments: *input.Comments, Reminders: *input.Reminders})
}

func enqueueSocialPush(ctx context.Context, tx pgx.Tx, recipient int64, message, comment *int64) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO social_push_outbox(subscription_id,message_id,comment_id)
		SELECT sub.id,$2::bigint,$3::bigint FROM push_preferences p
		JOIN sessions s ON s.account_id=p.account_id AND s.expires_at>now()
		JOIN push_subscriptions sub ON sub.session_token=s.token
		WHERE p.account_id=$1 AND (($2 IS NOT NULL AND p.chats) OR ($3 IS NOT NULL AND p.comments))
	`, recipient, message, comment)
	return err
}

type socialPush struct {
	id, subID, actorID, recipientID, sourceID int64
	chat, active                              bool
	sender                                    string
	sub                                       webpush.Subscription
}

func (a *app) deliverSocialPush(ctx context.Context, client webpush.HTTPClient) error {
	if _, err := a.db.Exec(ctx, `
		DELETE FROM social_push_outbox WHERE created_at<now()-interval '2 hours'
		OR (attempts>=4 AND next_attempt<=now())
	`); err != nil {
		return err
	}
	rows, err := a.db.Query(ctx, `
		WITH waiting AS (
			SELECT id FROM social_push_outbox WHERE attempts<4 AND next_attempt<=now()
			ORDER BY next_attempt,id LIMIT 10 FOR UPDATE SKIP LOCKED
		), leased AS (
			UPDATE social_push_outbox q SET attempts=q.attempts+1,next_attempt=now()+interval '1 minute'
			FROM waiting WHERE q.id=waiting.id RETURNING q.*
		)
		SELECT q.id,p.id,coalesce(m.sender_id,c.author_id),s.account_id,coalesce(q.message_id,q.comment_id),
			q.message_id IS NOT NULL,
			s.expires_at>now() AND coalesce(CASE WHEN q.message_id IS NOT NULL THEN
				prefs.chats AND m.read_at IS NULL AND m.recipient_id=s.account_id
				ELSE prefs.comments AND c.recipient_id=s.account_id AND author.share_diary AND recipient.share_diary
			END,false),
			coalesce(nullif(author.display_name,''),'Участник'),p.endpoint,p.p256dh,p.auth
		FROM leased q JOIN push_subscriptions p ON p.id=q.subscription_id
		JOIN sessions s ON s.token=p.session_token
		LEFT JOIN push_preferences prefs ON prefs.account_id=s.account_id
		LEFT JOIN direct_messages m ON m.id=q.message_id
		LEFT JOIN comments c ON c.id=q.comment_id
		LEFT JOIN profiles author ON author.account_id=coalesce(m.sender_id,c.author_id)
		LEFT JOIN profiles recipient ON recipient.account_id=s.account_id
	`)
	if err != nil {
		return err
	}
	jobs, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (socialPush, error) {
		var d socialPush
		err := row.Scan(&d.id, &d.subID, &d.actorID, &d.recipientID, &d.sourceID, &d.chat, &d.active, &d.sender, &d.sub.Endpoint, &d.sub.Keys.P256dh, &d.sub.Keys.Auth)
		return d, err
	})
	if err != nil {
		return err
	}
	for _, d := range jobs {
		if err := a.deliverSocialNotice(ctx, client, d); err != nil {
			return err
		}
	}
	return nil
}

func (a *app) deliverSocialNotice(ctx context.Context, client webpush.HTTPClient, d socialPush) error {
	if d.active {
		payload := d.payload()
		status := a.sendWebPush(ctx, client, &d.sub, payload)
		if status == http.StatusNotFound || status == http.StatusGone {
			_, err := a.db.Exec(ctx, "DELETE FROM push_subscriptions WHERE id=$1", d.subID)
			return err
		}
		if !pushFinished(status) {
			return nil
		}
	}
	_, err := a.db.Exec(ctx, "DELETE FROM social_push_outbox WHERE id=$1", d.id)
	return err
}

func (d socialPush) payload() []byte {
	id := strconv.FormatInt(d.sourceID, 10)
	target := "/#table/" + strconv.FormatInt(d.recipientID, 10) + "/" + id
	body, tag := "Новый комментарий к дневнику", "comment-"+id
	if d.chat {
		peer := strconv.FormatInt(d.actorID, 10)
		target, body, tag = "/#chats/"+peer, "Новое личное сообщение", "chat-"+peer
	}
	payload, _ := json.Marshal(map[string]string{"title": d.sender, "body": body, "url": target, "tag": tag})
	return payload
}
