package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

const commentTimeZone = "Asia/Vladivostok"
const commentsPerAuthor = 30
const commentsPerThread = 120

var errPrivateThread = errors.New("comment thread is private")
var errCommentLimit = errors.New("weekly comment limit reached")

type foodComment struct {
	ID        int64     `json:"id"`
	Author    string    `json:"author"`
	Body      string    `json:"body"`
	CreatedAt time.Time `json:"createdAt"`
	CanDelete bool      `json:"canDelete"`
}

func commentWeek(now time.Time, zone *time.Location) time.Time {
	local := now.In(zone)
	midnight := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, zone)
	return midnight.AddDate(0, 0, -((int(local.Weekday()) + 6) % 7))
}

func (a *app) purgeComments(ctx context.Context, cutoff time.Time) error {
	_, err := a.db.Exec(ctx, "DELETE FROM comments WHERE created_at < $1", cutoff)
	if err != nil {
		return fmt.Errorf("delete expired comments: %w", err)
	}
	return nil
}

func (a *app) cleanComments(ctx context.Context) {
	for ctx.Err() == nil {
		start := commentWeek(time.Now(), a.commentZone)
		cleanup, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := a.purgeComments(cleanup, start)
		cancel()
		delay := time.Until(start.AddDate(0, 0, 7))
		if err != nil && ctx.Err() == nil {
			slog.Warn("weekly comment cleanup failed", "error", err)
			delay = min(delay, 5*time.Minute)
		}
		timer := time.NewTimer(max(delay, 0))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (a *app) thread(w http.ResponseWriter, r *http.Request, user account) {
	target, ok := entryID(w, r)
	if !ok {
		return
	}
	start := commentWeek(time.Now(), a.commentZone)
	// A single snapshot authorizes both the viewer and the recipient before exposing the list.
	rows, err := a.db.Query(r.Context(), `
  WITH participant AS (
   SELECT account_id FROM profiles WHERE share_diary AND account_id=$1
    AND EXISTS (SELECT 1 FROM profiles viewer WHERE viewer.account_id=$2 AND viewer.share_diary)
  )
  SELECT c.id,c.body,c.created_at,c.author_id,c.display_name
  FROM participant p
  LEFT JOIN LATERAL (
   SELECT c.id,c.body,c.created_at,c.author_id,author.display_name
   FROM comments c JOIN profiles author ON author.account_id=c.author_id AND author.share_diary
   WHERE c.recipient_id=p.account_id AND c.created_at >= $3
  ) c ON true
  ORDER BY c.created_at,c.id
 `, target, user.ID, start)
	if err != nil {
		unexpected(w, err)
		return
	}
	defer rows.Close()
	found := false
	comments := []foodComment{}
	for rows.Next() {
		found = true
		var id, authorID *int64
		var body, author *string
		var createdAt *time.Time
		if err := rows.Scan(&id, &body, &createdAt, &authorID, &author); err != nil {
			unexpected(w, err)
			return
		}
		if id != nil {
			comments = append(comments, foodComment{ID: *id, Author: *author, Body: *body, CreatedAt: *createdAt, CanDelete: user.ID == *authorID || user.ID == target})
		}
	}
	if err := rows.Err(); err != nil {
		unexpected(w, err)
		return
	}
	if !found {
		fail(w, 404, "Эта ветка комментариев недоступна.")
		return
	}
	send(w, 200, struct {
		ClearsAt time.Time     `json:"clearsAt"`
		Comments []foodComment `json:"comments"`
	}{start.AddDate(0, 0, 7), comments})
}

func (a *app) addComment(w http.ResponseWriter, r *http.Request, user account) {
	target, ok := entryID(w, r)
	if !ok {
		return
	}
	var input struct {
		Body string `json:"body"`
	}
	if !decode(w, r, 4096, &input) {
		return
	}
	input.Body = strings.TrimSpace(strings.ReplaceAll(input.Body, "\r\n", "\n"))
	size := utf8.RuneCountInString(input.Body)
	if size == 0 || size > 500 || strings.IndexFunc(input.Body, func(r rune) bool { return r != '\n' && unicode.IsControl(r) }) >= 0 {
		fail(w, 400, "Введи комментарий длиной до 500 символов.")
		return
	}

	ctx := r.Context()
	err := pgx.BeginFunc(ctx, a.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(1749300104)"); err != nil {
			return err
		}
		now := time.Now()
		start := commentWeek(now, a.commentZone)
		var allowed bool
		var byAuthor, forThread int
		if err := tx.QueryRow(ctx, `
   SELECT EXISTS (SELECT 1 FROM profiles WHERE account_id=$1 AND share_diary)
       AND EXISTS (SELECT 1 FROM profiles WHERE account_id=$2 AND share_diary),
   (SELECT count(*) FROM comments WHERE author_id=$2 AND created_at >= $3),
   (SELECT count(*) FROM comments WHERE recipient_id=$1 AND created_at >= $3)
  `, target, user.ID, start).Scan(&allowed, &byAuthor, &forThread); err != nil {
			return err
		}
		if !allowed {
			return errPrivateThread
		}
		if byAuthor >= commentsPerAuthor || forThread >= commentsPerThread {
			return errCommentLimit
		}
		var comment int64
		if err := tx.QueryRow(ctx, "INSERT INTO comments(recipient_id,author_id,created_at,body) VALUES($1,$2,$3,$4) RETURNING id", target, user.ID, now, input.Body).Scan(&comment); err != nil {
			return err
		}
		if target == user.ID {
			return nil
		}
		return enqueueSocialPush(ctx, tx, target, nil, &comment)
	})
	switch {
	case errors.Is(err, errPrivateThread):
		fail(w, 404, "Эта ветка комментариев недоступна.")
	case errors.Is(err, errCommentLimit):
		fail(w, 429, "Лимит комментариев на эту неделю исчерпан.")
	case err != nil:
		unexpected(w, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a *app) deleteComment(w http.ResponseWriter, r *http.Request, user account) {
	target, ok := entryID(w, r)
	if !ok {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("comment"), 10, 64)
	if err != nil || id < 1 {
		fail(w, 404, "Комментарий не найден.")
		return
	}
	start := commentWeek(time.Now(), a.commentZone)
	result, err := a.db.Exec(r.Context(), `
  DELETE FROM comments
  WHERE id=$1 AND recipient_id=$2 AND created_at >= $4
   AND (author_id=$3 OR recipient_id=$3)
   AND EXISTS(SELECT 1 FROM profiles WHERE account_id=$2 AND share_diary)
   AND EXISTS(SELECT 1 FROM profiles WHERE account_id=$3 AND share_diary)
 `, id, target, user.ID, start)
	if err != nil {
		unexpected(w, err)
		return
	}
	if result.RowsAffected() == 0 {
		fail(w, 404, "Комментарий не найден.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
