package main

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

type activityNote struct {
	ID      int64  `json:"id"`
	Body    string `json:"body"`
	Minutes int    `json:"minutes"`
}

func validText(text string, maxLength int) bool {
	return utf8.RuneCountInString(text) <= maxLength &&
		strings.IndexFunc(text, func(r rune) bool { return r != '\n' && unicode.IsControl(r) }) < 0
}

func (a *app) activities(w http.ResponseWriter, r *http.Request, user account) {
	date, ok := parseDay(w, r, false)
	if !ok {
		return
	}
	rows, err := a.db.Query(r.Context(), `
  SELECT id,body,minutes FROM activity_notes WHERE account_id=$1 AND activity_date=$2::date ORDER BY id
 `, user.ID, date.Format(time.DateOnly))
	if err != nil {
		unexpected(w, err)
		return
	}
	notes, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (activityNote, error) {
		var note activityNote
		err := row.Scan(&note.ID, &note.Body, &note.Minutes)
		return note, err
	})
	if err != nil {
		unexpected(w, err)
		return
	}
	if notes == nil {
		notes = []activityNote{}
	}
	send(w, 200, notes)
}

func (a *app) saveActivity(w http.ResponseWriter, r *http.Request, user account) {
	date, ok := parseDay(w, r, false)
	if !ok {
		return
	}
	var note activityNote
	if !decode(w, r, 4096, &note) {
		return
	}
	note.Body = strings.TrimSpace(strings.ReplaceAll(note.Body, "\r\n", "\n"))
	if note.Body == "" || !validText(note.Body, 360) || note.Minutes < 0 || note.Minutes > 1440 {
		fail(w, 400, "Введи заметку до 360 символов и, если нужно, время в минутах.")
		return
	}
	args := []any{user.ID, date.Format(time.DateOnly), note.Body, note.Minutes}
	if r.Method == http.MethodPost {
		err := a.db.QueryRow(r.Context(), `
   INSERT INTO activity_notes(account_id,activity_date,body,minutes) VALUES($1,$2::date,$3,$4) RETURNING id
  `, args...).Scan(&note.ID)
		if err != nil {
			unexpected(w, err)
			return
		}
		send(w, 201, note)
		return
	}
	id, ok := entryID(w, r)
	if !ok {
		return
	}
	result, err := a.db.Exec(r.Context(), `
  UPDATE activity_notes SET body=$3,minutes=$4 WHERE account_id=$1 AND activity_date=$2::date AND id=$5
 `, append(args, id)...)
	if err != nil {
		unexpected(w, err)
		return
	}
	if result.RowsAffected() == 0 {
		fail(w, 404, "Заметка не найдена.")
		return
	}
	note.ID = id
	send(w, 200, note)
}

func (a *app) deleteActivity(w http.ResponseWriter, r *http.Request, user account) {
	id, ok := entryID(w, r)
	if !ok {
		return
	}
	result, err := a.db.Exec(r.Context(), "DELETE FROM activity_notes WHERE account_id=$1 AND id=$2", user.ID, id)
	if err != nil {
		unexpected(w, err)
		return
	}
	if result.RowsAffected() == 0 {
		fail(w, 404, "Заметка не найдена.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) activityContext(ctx context.Context, user account, start time.Time) (string, error) {
	rows, err := a.db.Query(ctx, `
  SELECT activity_date-$2::date+1,count(*),sum(minutes),
   coalesce(string_agg(left(regexp_replace(body,'[[:space:]]+',' ','g'),90),' / ' ORDER BY id DESC)
    FILTER (WHERE position <= 2),'')
  FROM (
   SELECT id,activity_date,body,minutes,row_number() OVER (PARTITION BY activity_date ORDER BY id DESC) AS position
   FROM activity_notes WHERE account_id=$1 AND activity_date >= $2::date AND activity_date < $3::date
  ) entries
  GROUP BY activity_date ORDER BY activity_date
 `, user.ID, start.Format(time.DateOnly), start.AddDate(0, 0, 7).Format(time.DateOnly))
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var contextText strings.Builder
	for rows.Next() {
		var day, entries, minutes int
		var excerpt string
		if err := rows.Scan(&day, &entries, &minutes, &excerpt); err != nil {
			return "", err
		}
		fmt.Fprintf(&contextText, "%d: %d заметок, %d указанных минут, %s.\n", day, entries, minutes, excerpt)
	}
	if err := rows.Err(); err != nil {
		return "", err
	}
	workouts, err := a.db.Query(ctx, `
  SELECT (done_at AT TIME ZONE $4)::date-$2::date+1 AS day,count(*),sum(minutes)
  FROM tracker_items WHERE account_id=$1 AND kind='workout' AND done_at >= $5 AND done_at < $3
  GROUP BY day ORDER BY day
 `, user.ID, start.Format(time.DateOnly), start.AddDate(0, 0, 7), start.Location().String(), start)
	if err != nil {
		return "", err
	}
	defer workouts.Close()
	for workouts.Next() {
		var day, count, minutes int
		if err := workouts.Scan(&day, &count, &minutes); err != nil {
			return "", err
		}
		fmt.Fprintf(&contextText, "%d: выполнено тренировок: %d, указано минут: %d.\n", day, count, minutes)
	}
	return contextText.String(), workouts.Err()
}
