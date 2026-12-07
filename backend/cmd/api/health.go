package main

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type healthClocks struct {
	Bed  string `json:"bed"`
	Wake string `json:"wake"`
}

type sleepEntry struct {
	healthClocks
	Minutes int `json:"minutes"`
}

type healthMeasurement struct {
	Weight *float64 `json:"weight"`
	Height *int     `json:"height"`
	Waist  *float64 `json:"waist"`
	Day    *string  `json:"day"`
}

type measurementReminder struct {
	Enabled bool   `json:"enabled"`
	Weekday int    `json:"weekday"`
	Time    string `json:"time"`
	Zone    string `json:"zone"`
}

type healthState struct {
	Sleep               *sleepEntry         `json:"sleep"`
	Wellbeing           string              `json:"wellbeing"`
	Measurement         *healthMeasurement  `json:"measurement"`
	RecordedMeasurement *healthMeasurement  `json:"recordedMeasurement"`
	RecentMeasurements  []healthMeasurement `json:"recentMeasurements"`
	Defaults            healthClocks        `json:"defaults"`
	Reminder            measurementReminder `json:"reminder"`
}

func (a *app) loadHealthState(ctx context.Context, user account, date time.Time) (healthState, error) {
	out := healthState{
		Reminder:           measurementReminder{Weekday: 1, Time: "09:00", Zone: date.Location().String()},
		RecentMeasurements: []healthMeasurement{},
	}
	day := date.Format(time.DateOnly)
	var sleep sleepEntry
	err := a.db.QueryRow(ctx, `
		SELECT coalesce(to_char(bed_time,'HH24:MI'),''),coalesce(to_char(wake_time,'HH24:MI'),''),
		       coalesce(sleep_minutes,0),wellbeing
		FROM health_daily WHERE account_id=$1 AND day=$2::date
	`, user.ID, day).Scan(&sleep.Bed, &sleep.Wake, &sleep.Minutes, &out.Wellbeing)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return out, err
	}
	if sleep.Minutes != 0 {
		out.Sleep = &sleep
	}

	err = a.db.QueryRow(ctx, `
		SELECT coalesce(to_char(sleep_bed,'HH24:MI'),''),coalesce(to_char(sleep_wake,'HH24:MI'),''),
		       measurement_enabled,measurement_weekday,to_char(measurement_time,'HH24:MI'),coalesce(measurement_zone,$2)
		FROM health_preferences WHERE account_id=$1
	`, user.ID, date.Location().String()).Scan(&out.Defaults.Bed, &out.Defaults.Wake, &out.Reminder.Enabled, &out.Reminder.Weekday, &out.Reminder.Time, &out.Reminder.Zone)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return out, err
	}

	rows, err := a.db.Query(ctx, `
		SELECT weight_kg,height_cm,waist_cm,to_char(day,'YYYY-MM-DD')
		FROM health_measurements WHERE account_id=$1 AND day<=$2::date ORDER BY day DESC LIMIT 12
	`, user.ID, day)
	if err != nil {
		return out, err
	}
	history, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (healthMeasurement, error) {
		var m healthMeasurement
		err := row.Scan(&m.Weight, &m.Height, &m.Waist, &m.Day)
		return m, err
	})
	if err != nil {
		return out, err
	}
	if len(history) > 0 {
		out.RecentMeasurements = history
		if *history[0].Day == day {
			out.RecordedMeasurement = &history[0]
		}
	}

	var latest healthMeasurement
	// Latest value per field may precede the most recent row, since each measurement is optional.
	err = a.db.QueryRow(ctx, `
		SELECT coalesce((SELECT weight_kg FROM health_measurements WHERE account_id=a.id AND day<=$2::date AND weight_kg IS NOT NULL ORDER BY day DESC LIMIT 1),nullif(p.weight_kg,0)),
		       coalesce((SELECT height_cm FROM health_measurements WHERE account_id=a.id AND day<=$2::date AND height_cm IS NOT NULL ORDER BY day DESC LIMIT 1),nullif(p.height_cm,0)),
		       (SELECT waist_cm FROM health_measurements WHERE account_id=a.id AND day<=$2::date AND waist_cm IS NOT NULL ORDER BY day DESC LIMIT 1)
		FROM accounts a LEFT JOIN coaching_profiles p ON p.account_id=a.id WHERE a.id=$1
	`, user.ID, day).Scan(&latest.Weight, &latest.Height, &latest.Waist)
	if err != nil {
		return out, err
	}
	if len(history) > 0 {
		latest.Day = history[0].Day
	}
	if latest.Weight != nil || latest.Height != nil || latest.Waist != nil {
		out.Measurement = &latest
	}
	return out, nil
}

func (a *app) healthLog(w http.ResponseWriter, r *http.Request, user account) {
	date, ok := parseDay(w, r, false)
	if !ok {
		return
	}
	out, err := a.loadHealthState(r.Context(), user, date)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, http.StatusOK, out)
}

func sleepDuration(bed, wake string) (int, bool) {
	start, bedErr := time.Parse("15:04", bed)
	end, wakeErr := time.Parse("15:04", wake)
	if len(bed) != 5 || len(wake) != 5 || bedErr != nil || wakeErr != nil || bed == wake {
		return 0, false
	}
	return (int(end.Sub(start)/time.Minute) + 1440) % 1440, true
}

func (a *app) saveHealthLog(w http.ResponseWriter, r *http.Request, user account) {
	date, ok := parseDay(w, r, false)
	if !ok {
		return
	}
	ctx := r.Context()
	day := date.Format(time.DateOnly)
	kind := r.PathValue("kind")
	var err error
	switch kind {
	case "sleep", "defaults":
		var input healthClocks
		if !decode(w, r, 1024, &input) {
			return
		}
		minutes, valid := sleepDuration(input.Bed, input.Wake)
		if !valid && (input.Bed != "" || input.Wake != "") {
			fail(w, 400, "Укажите два разных времени — когда легли и когда проснулись.")
			return
		}
		if kind == "defaults" {
			_, err = a.db.Exec(ctx, `
				INSERT INTO health_preferences(account_id,sleep_bed,sleep_wake)
				VALUES($1,nullif($2,'')::time,nullif($3,'')::time)
				ON CONFLICT (account_id) DO UPDATE SET sleep_bed=excluded.sleep_bed,sleep_wake=excluded.sleep_wake
			`, user.ID, input.Bed, input.Wake)
		} else if minutes == 0 {
			err = a.clearDailyHealth(ctx, user.ID, day, true)
		} else {
			_, err = a.db.Exec(ctx, `
				INSERT INTO health_daily(account_id,day,bed_time,wake_time,sleep_minutes)
				VALUES($1,$2::date,$3::text::time,$4::text::time,$5)
				ON CONFLICT (account_id,day) DO UPDATE
				SET bed_time=excluded.bed_time,wake_time=excluded.wake_time,sleep_minutes=excluded.sleep_minutes
			`, user.ID, day, input.Bed, input.Wake, minutes)
		}
	case "wellbeing":
		var input struct {
			Note string `json:"note"`
		}
		if !decode(w, r, 10<<10, &input) {
			return
		}
		input.Note = strings.TrimSpace(strings.ReplaceAll(input.Note, "\r\n", "\n"))
		if !validText(input.Note, 1500) {
			fail(w, 400, "Сократите заметку о самочувствии до 1500 символов.")
			return
		}
		if input.Note == "" {
			err = a.clearDailyHealth(ctx, user.ID, day, false)
		} else {
			_, err = a.db.Exec(ctx, `
				INSERT INTO health_daily(account_id,day,wellbeing) VALUES($1,$2::date,$3)
				ON CONFLICT (account_id,day) DO UPDATE SET wellbeing=excluded.wellbeing
			`, user.ID, day, input.Note)
		}
	case "measurement":
		if date.Format(time.DateOnly) > time.Now().In(date.Location()).Format(time.DateOnly) {
			fail(w, 400, "Укажите сегодняшнюю или прошедшую дату замера.")
			return
		}
		var input struct {
			Weight *float64 `json:"weight"`
			Height *int     `json:"height"`
			Waist  *float64 `json:"waist"`
		}
		if !decode(w, r, 1024, &input) {
			return
		}
		if !measurementInRange(input.Weight, 35, 350) || !measurementInRange(input.Waist, 30, 300) ||
			(input.Height != nil && (*input.Height < 120 || *input.Height > 235)) {
			fail(w, 400, "Проверьте вес в килограммах, рост и объём талии в сантиметрах.")
			return
		}
		if input.Weight == nil && input.Height == nil && input.Waist == nil {
			_, err = a.db.Exec(ctx, "DELETE FROM health_measurements WHERE account_id=$1 AND day=$2::date", user.ID, day)
		} else {
			_, err = a.db.Exec(ctx, `
				INSERT INTO health_measurements(account_id,day,weight_kg,height_cm,waist_cm)
				VALUES($1,$2::date,$3,$4,$5) ON CONFLICT (account_id,day) DO UPDATE
				SET weight_kg=excluded.weight_kg,height_cm=excluded.height_cm,waist_cm=excluded.waist_cm
			`, user.ID, day, roundMeasurement(input.Weight), input.Height, roundMeasurement(input.Waist))
		}
	case "reminder":
		var input measurementReminder
		if !decode(w, r, 1024, &input) {
			return
		}
		if input.Weekday < 1 || input.Weekday > 7 || !assistantValidClock(input.Time) ||
			input.Zone == "" || input.Zone == "Local" || len(input.Zone) > 64 {
			fail(w, 400, "Проверьте день, время и часовой пояс напоминания.")
			return
		}
		if _, zoneErr := time.LoadLocation(input.Zone); zoneErr != nil {
			fail(w, 400, "Проверьте часовой пояс напоминания.")
			return
		}
		// The worker uses PostgreSQL timezone conversion. Reject a zone if the database locale differs.
		var zoneExists bool
		err = a.db.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=$1)", input.Zone).Scan(&zoneExists)
		if err == nil && !zoneExists {
			fail(w, 400, "Проверьте часовой пояс напоминания.")
			return
		}
		if err == nil {
			_, err = a.db.Exec(ctx, `
				INSERT INTO health_preferences(account_id,measurement_enabled,measurement_weekday,measurement_time,measurement_zone)
				VALUES($1,$2,$3,$4::text::time,$5)
				ON CONFLICT (account_id) DO UPDATE SET measurement_enabled=excluded.measurement_enabled,
					measurement_weekday=excluded.measurement_weekday,measurement_time=excluded.measurement_time,
					measurement_zone=excluded.measurement_zone,reminder_updated_at=now()
				WHERE (health_preferences.measurement_enabled,health_preferences.measurement_weekday,
				       health_preferences.measurement_time,health_preferences.measurement_zone)
				      IS DISTINCT FROM (excluded.measurement_enabled,excluded.measurement_weekday,
				                        excluded.measurement_time,excluded.measurement_zone)
			`, user.ID, input.Enabled, input.Weekday, input.Time, input.Zone)
		}
	default:
		fail(w, 404, "Раздел дневника не найден.")
		return
	}
	if err != nil {
		unexpected(w, err)
		return
	}
	out, err := a.loadHealthState(ctx, user, date)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, http.StatusOK, out)
}

func measurementInRange(value *float64, min, max float64) bool {
	return value == nil || (!math.IsNaN(*value) && *value >= min && *value <= max)
}

func roundMeasurement(value *float64) *float64 {
	if value == nil {
		return nil
	}
	rounded := math.Round(*value*10) / 10
	return &rounded
}

func (a *app) clearDailyHealth(ctx context.Context, id int64, day string, sleep bool) error {
	return pgx.BeginFunc(ctx, a.db, func(tx pgx.Tx) error {
		update := "UPDATE health_daily SET wellbeing='' WHERE account_id=$1 AND day=$2::date"
		if sleep {
			update = "UPDATE health_daily SET bed_time=NULL,wake_time=NULL,sleep_minutes=NULL WHERE account_id=$1 AND day=$2::date"
		}
		if _, err := tx.Exec(ctx, update, id, day); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "DELETE FROM health_daily WHERE account_id=$1 AND day=$2::date AND bed_time IS NULL AND wellbeing=''", id, day)
		return err
	})
}
