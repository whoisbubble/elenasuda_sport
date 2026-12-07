package main

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

const chatPageSize = 40

var errChatMissing = errors.New("chat peer does not exist")
var errChatLimit = errors.New("chat sender limit reached")
var errChatRequest = errors.New("chat request was already used")

var chatRequestID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

type chatPeer struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type chatSummary struct {
	chatPeer
	Last   string    `json:"last"`
	LastAt time.Time `json:"lastAt"`
	Unread int       `json:"unread"`
}

type chatMessage struct {
	ID        string    `json:"id"`
	Body      string    `json:"body"`
	CreatedAt time.Time `json:"createdAt"`
	Mine      bool      `json:"mine"`
}

type chatPage struct {
	Peer     chatPeer      `json:"peer"`
	Messages []chatMessage `json:"messages"`
	More     bool          `json:"more"`
}

func findChatPeer(ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, me, peer int64) (chatPeer, error) {
	var person chatPeer
	err := db.QueryRow(ctx, `
		SELECT p.account_id::text, coalesce(nullif(p.display_name,''), 'Участник')
		FROM profiles p WHERE p.account_id=$2 AND $1<>$2
		  AND ((p.share_diary AND EXISTS (SELECT 1 FROM profiles me WHERE me.account_id=$1 AND me.share_diary))
		  OR EXISTS (SELECT 1 FROM direct_messages WHERE least(sender_id,recipient_id)=least($1::bigint,$2::bigint)
		  AND greatest(sender_id,recipient_id)=greatest($1::bigint,$2::bigint)))
	`, me, peer).Scan(&person.ID, &person.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		err = errChatMissing
	}
	return person, err
}

func (a *app) chatsUnread(w http.ResponseWriter, r *http.Request, user account) {
	var count int
	if err := a.db.QueryRow(r.Context(), "SELECT count(*) FROM direct_messages WHERE recipient_id=$1 AND read_at IS NULL", user.ID).Scan(&count); err != nil {
		unexpected(w, err)
		return
	}
	send(w, http.StatusOK, map[string]int{"unread": count})
}

func (a *app) chats(w http.ResponseWriter, r *http.Request, user account) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if utf8.RuneCountInString(q) > 40 || strings.ContainsRune(q, 0) {
		fail(w, 400, "Введите имя длиной до 40 символов.")
		return
	}
	ctx := r.Context()
	rows, err := a.db.Query(ctx, `
		WITH last_message AS (
			SELECT peer, max(id) AS id FROM (
				SELECT sender_id AS peer, id FROM direct_messages WHERE recipient_id=$1
				UNION ALL SELECT recipient_id, id FROM direct_messages WHERE sender_id=$1
			) pairs GROUP BY peer
		), unread AS (
			SELECT sender_id, count(*) AS total FROM direct_messages WHERE recipient_id=$1 AND read_at IS NULL GROUP BY sender_id
		)
		SELECT p.account_id::text, coalesce(nullif(p.display_name,''),'Участник'), left(m.body,120), m.created_at, coalesce(u.total,0)
		FROM last_message h JOIN direct_messages m ON m.id=h.id JOIN profiles p ON p.account_id=h.peer
		LEFT JOIN unread u ON u.sender_id=h.peer
		WHERE strpos(lower(coalesce(nullif(p.display_name,''),'Участник')), lower($2))>0
		ORDER BY m.id DESC LIMIT 50
	`, user.ID, q)
	if err != nil {
		unexpected(w, err)
		return
	}
	conversations, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (chatSummary, error) {
		var item chatSummary
		err := row.Scan(&item.ID, &item.Name, &item.Last, &item.LastAt, &item.Unread)
		return item, err
	})
	if err != nil {
		unexpected(w, err)
		return
	}
	rows, err = a.db.Query(ctx, `
		SELECT p.account_id::text, p.display_name FROM profiles p
		WHERE p.account_id<>$1 AND p.share_diary AND strpos(lower(p.display_name), lower($2))>0
		  AND EXISTS (SELECT 1 FROM profiles me WHERE me.account_id=$1 AND me.share_diary)
		  AND NOT EXISTS (SELECT 1 FROM direct_messages WHERE least(sender_id,recipient_id)=least($1,p.account_id)
		    AND greatest(sender_id,recipient_id)=greatest($1,p.account_id))
		ORDER BY p.display_name,p.account_id LIMIT 40
	`, user.ID, q)
	if err != nil {
		unexpected(w, err)
		return
	}
	contacts, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (chatPeer, error) {
		var item chatPeer
		err := row.Scan(&item.ID, &item.Name)
		return item, err
	})
	if err != nil {
		unexpected(w, err)
		return
	}
	if conversations == nil {
		conversations = []chatSummary{}
	}
	if contacts == nil {
		contacts = []chatPeer{}
	}
	send(w, http.StatusOK, map[string]any{"conversations": conversations, "contacts": contacts})
}

func (a *app) chat(w http.ResponseWriter, r *http.Request, user account) {
	other, ok := entryID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	peer, err := findChatPeer(ctx, a.db, user.ID, other)
	if errors.Is(err, errChatMissing) {
		fail(w, 404, "Диалог недоступен.")
		return
	}
	if err != nil {
		unexpected(w, err)
		return
	}

	var cursor int64
	var rows pgx.Rows
	before, after := r.URL.Query().Get("before"), r.URL.Query().Get("after")
	const selectThread = `SELECT id::text,body,created_at,sender_id=$1 FROM direct_messages
		WHERE least(sender_id,recipient_id)=least($1::bigint,$2::bigint) AND greatest(sender_id,recipient_id)=greatest($1::bigint,$2::bigint)`
	args := []any{user.ID, other, chatPageSize + 1}
	query := selectThread + " ORDER BY id DESC LIMIT $3"
	if before != "" || after != "" {
		value := before
		if after != "" {
			value = after
		}
		cursor, err = strconv.ParseInt(value, 10, 64)
		if err != nil || cursor < 1 || (before != "" && after != "") {
			fail(w, 400, "Не удалось открыть эту страницу сообщений.")
			return
		}
		args = append(args, cursor)
		if after == "" {
			query = selectThread + " AND id<$4 ORDER BY id DESC LIMIT $3"
		} else {
			query = selectThread + " AND id>$4 ORDER BY id ASC LIMIT $3"
		}
	}
	rows, err = a.db.Query(ctx, query, args...)
	if err != nil {
		unexpected(w, err)
		return
	}
	messages, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (chatMessage, error) {
		var item chatMessage
		err := row.Scan(&item.ID, &item.Body, &item.CreatedAt, &item.Mine)
		return item, err
	})
	if err != nil {
		unexpected(w, err)
		return
	}
	more := len(messages) > chatPageSize
	if more {
		messages = messages[:chatPageSize]
	}
	if after == "" {
		for i, j := 0, len(messages)-1; i < j; i, j = i+1, j-1 {
			messages[i], messages[j] = messages[j], messages[i]
		}
	}
	if messages == nil {
		messages = []chatMessage{}
	}
	send(w, http.StatusOK, chatPage{Peer: peer, Messages: messages, More: more})
}

func (a *app) sendChat(w http.ResponseWriter, r *http.Request, user account) {
	peer, ok := entryID(w, r)
	if !ok {
		return
	}
	var input struct {
		Body      string `json:"body"`
		RequestID string `json:"requestId"`
	}
	if !decode(w, r, 16<<10, &input) {
		return
	}
	input.Body = strings.TrimSpace(strings.ReplaceAll(input.Body, "\r\n", "\n"))
	if input.Body == "" || utf8.RuneCountInString(input.Body) > 2000 ||
		strings.IndexFunc(input.Body, func(r rune) bool { return r != '\n' && r != '\t' && unicode.IsControl(r) }) >= 0 ||
		!chatRequestID.MatchString(input.RequestID) {
		fail(w, 400, "Введите сообщение длиной до 2000 символов.")
		return
	}

	ctx := r.Context()
	var item chatMessage
	err := pgx.BeginFunc(ctx, a.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('chat sender:' || $1::bigint::text,0))", user.ID); err != nil {
			return err
		}
		var recipient int64
		err := tx.QueryRow(ctx, `
			SELECT id::text,body,created_at,recipient_id FROM direct_messages WHERE sender_id=$1 AND request_id=$2::text::uuid
		`, user.ID, input.RequestID).Scan(&item.ID, &item.Body, &item.CreatedAt, &recipient)
		if err == nil {
			if recipient != peer || item.Body != input.Body {
				return errChatRequest
			}
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if _, err := findChatPeer(ctx, tx, user.ID, peer); err != nil {
			return err
		}
		var sends int
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM direct_messages WHERE sender_id=$1 AND created_at>=now()-interval '1 minute'", user.ID).Scan(&sends); err != nil {
			return err
		}
		if sends >= 30 {
			return errChatLimit
		}
		// Commit messages in ID order within each pair so the incremental cursor cannot skip a late commit.
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('chat pair:' || $1::bigint::text || ':' || $2::bigint::text,0))",
			min(user.ID, peer), max(user.ID, peer)); err != nil {
			return err
		}
		var id int64
		if err := tx.QueryRow(ctx, `
			INSERT INTO direct_messages(sender_id,recipient_id,request_id,body) VALUES($1,$2,$3::text::uuid,$4)
			RETURNING id,body,created_at
		`, user.ID, peer, input.RequestID, input.Body).Scan(&id, &item.Body, &item.CreatedAt); err != nil {
			return err
		}
		item.ID = strconv.FormatInt(id, 10)
		return enqueueSocialPush(ctx, tx, peer, &id, nil)
	})

	switch {
	case errors.Is(err, errChatMissing):
		fail(w, 404, "Диалог недоступен.")
	case errors.Is(err, errChatLimit):
		fail(w, 429, "Подождите минуту и попробуйте отправить сообщение ещё раз.")
	case errors.Is(err, errChatRequest):
		fail(w, 409, "Повторите отправку сообщения.")
	case err != nil:
		unexpected(w, err)
	default:
		item.Mine = true
		send(w, http.StatusCreated, item)
	}
}

func (a *app) readChat(w http.ResponseWriter, r *http.Request, user account) {
	peer, ok := entryID(w, r)
	if !ok {
		return
	}
	var input struct {
		Through string `json:"through"`
	}
	if !decode(w, r, 1024, &input) {
		return
	}
	id, err := strconv.ParseInt(input.Through, 10, 64)
	if err != nil || id < 1 || peer == user.ID {
		fail(w, 400, "Не удалось отметить сообщения прочитанными.")
		return
	}
	result, err := a.db.Exec(r.Context(), `
		UPDATE direct_messages SET read_at=now() WHERE sender_id=$1 AND recipient_id=$2 AND id<=$3 AND read_at IS NULL
		AND EXISTS (SELECT 1 FROM direct_messages last WHERE last.sender_id=$1 AND last.recipient_id=$2 AND last.id=$3)
	`, peer, user.ID, id)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, map[string]bool{"changed": result.RowsAffected() > 0})
}
