package main

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

type trackerStep struct {
	Label string `json:"label"`
	Done  bool   `json:"done"`
}

type trackerInput struct {
	Kind        string        `json:"kind"`
	Title       string        `json:"title"`
	Body        string        `json:"body"`
	Day         *string       `json:"day"`
	PlannedTime *string       `json:"plannedTime"`
	Reminder    *time.Time    `json:"reminder"`
	Done        bool          `json:"done"`
	Minutes     int           `json:"minutes"`
	Steps       []trackerStep `json:"steps"`
}

type trackerItem struct {
	ActivityDay *string    `json:"activityDay"`
	CompletedAt *time.Time `json:"completedAt"`
	ID          string     `json:"id"`
	trackerInput
}

const trackerFields = "id::text, kind, title, body, to_char(scheduled_day,'YYYY-MM-DD'), remind_at, done_at IS NOT NULL, minutes, steps, done_at, to_char(planned_time,'HH24:MI'), to_char(activity_day,'YYYY-MM-DD')"

func readTracker(row interface{ Scan(...any) error }) (trackerItem, error) {
	var item trackerItem
	err := row.Scan(&item.ID, &item.Kind, &item.Title, &item.Body, &item.Day, &item.Reminder, &item.Done, &item.Minutes, &item.Steps, &item.CompletedAt, &item.PlannedTime, &item.ActivityDay)
	return item, err
}

func (a *app) tracker(w http.ResponseWriter, r *http.Request, user account) {
	rows, err := a.db.Query(r.Context(), "SELECT "+trackerFields+" FROM tracker_items WHERE account_id=$1 ORDER BY updated_at DESC,id DESC", user.ID)
	if err != nil {
		unexpected(w, err)
		return
	}
	defer rows.Close()
	items := make([]trackerItem, 0)
	for rows.Next() {
		item, err := readTracker(rows)
		if err != nil {
			unexpected(w, err)
			return
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, items)
}

func (input *trackerInput) valid() bool {
	input.Title = strings.TrimSpace(input.Title)
	input.Body = strings.TrimSpace(input.Body)
	if input.Title == "" || utf8.RuneCountInString(input.Title) > 140 || utf8.RuneCountInString(input.Body) > 4000 ||
		strings.ContainsRune(input.Title, 0) || strings.ContainsRune(input.Body, 0) {
		return false
	}
	if input.Kind != "task" && input.Kind != "workout" && input.Kind != "note" {
		return false
	}
	if input.Day != nil {
		if _, err := time.Parse(time.DateOnly, *input.Day); err != nil || *input.Day < "2000-01-01" || *input.Day > "2100-12-31" {
			return false
		}
	}
	if input.Reminder != nil && (input.Reminder.Year() < 2000 || input.Reminder.Year() > 2101) {
		return false
	}
	if input.PlannedTime != nil {
		if _, err := time.Parse("15:04", *input.PlannedTime); len(*input.PlannedTime) != 5 || err != nil || input.Day == nil {
			return false
		}
	}
	if input.Kind == "note" && (input.Day != nil || input.Reminder != nil || input.Done) {
		return false
	}
	if input.Minutes < 0 || input.Minutes > 1440 || len(input.Steps) > 24 ||
		(input.Kind != "workout" && (input.Minutes != 0 || len(input.Steps) > 0)) {
		return false
	}
	for i := range input.Steps {
		step := &input.Steps[i]
		step.Label = strings.TrimSpace(step.Label)
		if step.Label == "" || utf8.RuneCountInString(step.Label) > 140 || strings.ContainsRune(step.Label, 0) {
			return false
		}
	}
	if input.Steps == nil {
		input.Steps = []trackerStep{}
	}
	return true
}

func (a *app) saveTracker(w http.ResponseWriter, r *http.Request, user account) {
	var input trackerInput
	if !decode(w, r, 40<<10, &input) {
		return
	}
	if !input.valid() {
		fail(w, 400, "Проверьте название, дату и поля записи.")
		return
	}
	args := []any{user.ID, input.Kind, input.Title, input.Body, input.Day, input.Reminder, input.Done, input.Minutes, input.Steps, input.PlannedTime}
	query := `INSERT INTO tracker_items (account_id,kind,title,body,scheduled_day,remind_at,done_at,minutes,steps,planned_time)
		VALUES ($1,$2,$3,$4,$5::text::date,$6,CASE WHEN $7 THEN now() END,$8,$9,$10::text::time)`
	status := http.StatusCreated
	if r.Method == http.MethodPut {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil || id < 1 {
			fail(w, 404, "Запись не найдена.")
			return
		}
		query = `UPDATE tracker_items SET title=$3,body=$4,scheduled_day=$5::text::date,remind_at=$6,
			done_at=CASE WHEN $7 THEN coalesce(done_at,now()) END,minutes=$8,steps=$9,planned_time=$10::text::time,updated_at=now(),
			reminder_version=reminder_version+CASE WHEN remind_at IS DISTINCT FROM $6 THEN 1 ELSE 0 END
			WHERE account_id=$1 AND kind=$2 AND id=$11`
		args = append(args, id)
		status = http.StatusOK
	}
	item, err := readTracker(a.db.QueryRow(r.Context(), query+" RETURNING "+trackerFields, args...))
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 404, "Запись не найдена.")
		return
	}
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, status, item)
}

func (a *app) deleteTracker(w http.ResponseWriter, r *http.Request, user account) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		fail(w, 404, "Запись не найдена.")
		return
	}
	tag, err := a.db.Exec(r.Context(), "DELETE FROM tracker_items WHERE account_id=$1 AND id=$2", user.ID, id)
	if err != nil {
		unexpected(w, err)
		return
	}
	if tag.RowsAffected() == 0 {
		fail(w, 404, "Запись не найдена.")
		return
	}
	send(w, 200, map[string]bool{"ok": true})
}
