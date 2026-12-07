package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

type activityNote struct {
	ID        int64  `json:"id"`
	Title     string `json:"title"`
	Body      string `json:"body"`
	Minutes   int    `json:"minutes"`
	FromDiary bool   `json:"fromDiary"`
}

const activityFields = "id,title,body,minutes,activity_day IS NOT NULL"
const activityOnDay = `account_id=$1 AND kind='workout' AND done_at IS NOT NULL AND
	(activity_day=$2::date OR (activity_day IS NULL AND done_at >= $3 AND done_at < $4))`

func validText(text string, maxLength int) bool {
	return utf8.RuneCountInString(text) <= maxLength &&
		strings.IndexFunc(text, func(r rune) bool { return r != '\n' && unicode.IsControl(r) }) < 0
}

func readActivity(row interface{ Scan(...any) error }) (activityNote, error) {
	var note activityNote
	err := row.Scan(&note.ID, &note.Title, &note.Body, &note.Minutes, &note.FromDiary)
	return note, err
}

func (a *app) activities(w http.ResponseWriter, r *http.Request, user account) {
	date, ok := parseDay(w, r, false)
	if !ok {
		return
	}
	rows, err := a.db.Query(r.Context(), "SELECT "+activityFields+" FROM tracker_items WHERE "+activityOnDay+" ORDER BY done_at,id",
		user.ID, date.Format(time.DateOnly), date, date.AddDate(0, 0, 1))
	if err != nil {
		unexpected(w, err)
		return
	}
	notes, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (activityNote, error) { return readActivity(row) })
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
	var input struct {
		Title   *string `json:"title"`
		Body    string  `json:"body"`
		Minutes int     `json:"minutes"`
	}
	if !decode(w, r, 20<<10, &input) {
		return
	}
	if input.Title != nil {
		title := strings.Join(strings.Fields(*input.Title), " ")
		input.Title = &title
	}
	input.Body = strings.TrimSpace(strings.ReplaceAll(input.Body, "\r\n", "\n"))
	if (input.Title != nil && (*input.Title == "" || !validText(*input.Title, 140))) ||
		!validText(input.Body, 4000) || input.Minutes < 0 || input.Minutes > 1440 ||
		(r.Method == http.MethodPost && input.Title == nil && input.Body == "") {
		fail(w, 400, "Проверь название, текст заметки и длительность активности.")
		return
	}
	if r.Method == http.MethodPost {
		title := "Активность"
		if input.Title != nil {
			title = *input.Title
		}
		note, err := readActivity(a.db.QueryRow(r.Context(), `
			INSERT INTO tracker_items(account_id,kind,title,body,scheduled_day,done_at,minutes,activity_day)
			VALUES($1,'workout',$2,$3,$4::date,$5,$6,$4::date) RETURNING `+activityFields,
			user.ID, title, input.Body, date.Format(time.DateOnly), date.Add(12*time.Hour), input.Minutes))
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
	note, err := readActivity(a.db.QueryRow(r.Context(), `
		UPDATE tracker_items SET body=$5,minutes=$6,updated_at=now(),
			title=CASE WHEN activity_day IS NOT NULL THEN coalesce($7,title) ELSE title END
		WHERE `+activityOnDay+` AND id=$8 RETURNING `+activityFields,
		user.ID, date.Format(time.DateOnly), date, date.AddDate(0, 0, 1), input.Body, input.Minutes, input.Title, id))
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 404, "Активность не найдена.")
		return
	}
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, note)
}

func (a *app) deleteActivity(w http.ResponseWriter, r *http.Request, user account) {
	id, ok := entryID(w, r)
	if !ok {
		return
	}
	// Older food diary clients use DELETE for both cases. A workout from the planner
	// keeps its title, duration, and checklist when its note is removed.
	var changed bool
	err := a.db.QueryRow(r.Context(), `
		WITH removed AS (
			DELETE FROM tracker_items WHERE account_id=$1 AND id=$2 AND kind='workout'
				AND done_at IS NOT NULL AND activity_day IS NOT NULL RETURNING id
		), cleared AS (
			UPDATE tracker_items SET body='',updated_at=now() WHERE account_id=$1 AND id=$2
				AND kind='workout' AND done_at IS NOT NULL AND activity_day IS NULL RETURNING id
		)
		SELECT EXISTS(SELECT 1 FROM removed UNION ALL SELECT 1 FROM cleared)
	`, user.ID, id).Scan(&changed)
	if err != nil {
		unexpected(w, err)
		return
	}
	if !changed {
		fail(w, 404, "Активность не найдена.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) activityContext(ctx context.Context, user account, start time.Time) (string, error) {
	end := start.AddDate(0, 0, 7)
	rows, err := a.db.Query(ctx, `
		WITH entries AS (
			SELECT id,coalesce(activity_day,(done_at AT TIME ZONE $6)::date) AS day,minutes,
			       CASE WHEN activity_day IS NOT NULL THEN
			         nullif(left(regexp_replace(coalesce(nullif(body,''),nullif(title,'Активность')),'[[:space:]]+',' ','g'),90),'')
			       END AS description
			FROM tracker_items
			WHERE account_id=$1 AND kind='workout' AND done_at IS NOT NULL AND
				(activity_day >= $2::date AND activity_day < $3::date OR
				(activity_day IS NULL AND done_at >= $4 AND done_at < $5))
		), ranked AS (
			SELECT *,row_number() OVER (PARTITION BY day ORDER BY description IS NULL,id DESC) AS position
			FROM entries
		)
		SELECT day-$2::date+1,count(*),sum(minutes),
		       coalesce(string_agg(description,' / ' ORDER BY id DESC) FILTER (WHERE position <= 2),'')
		FROM ranked GROUP BY day ORDER BY day
	`, user.ID, start.Format(time.DateOnly), end.Format(time.DateOnly), start, end, start.Location().String())
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var contextText strings.Builder
	for rows.Next() {
		var day, count, minutes int
		var excerpt string
		if err := rows.Scan(&day, &count, &minutes, &excerpt); err != nil {
			return "", err
		}
		fmt.Fprintf(&contextText, "%d: выполнено активностей: %d, указано минут: %d.", day, count, minutes)
		if excerpt != "" {
			fmt.Fprintf(&contextText, " Описание: %s.", excerpt)
		}
		contextText.WriteByte('\n')
	}
	return contextText.String(), rows.Err()
}
