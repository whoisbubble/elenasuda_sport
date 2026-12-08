package main

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

func mealTable(r *http.Request) string {
	if r.URL.Path == "/api/plan" || strings.HasPrefix(r.URL.Path, "/api/plan/") {
		return "planned_meals"
	}
	return "meals"
}

type nutrition struct {
	Kcal    int     `json:"kcal"`
	Protein float64 `json:"protein"`
	Fat     float64 `json:"fat"`
	Carbs   float64 `json:"carbs"`
}

type portion struct {
	Name  string  `json:"name"`
	Grams float64 `json:"grams"`
	nutrition
}

type meal struct {
	ID      int64     `json:"id"`
	Kind    string    `json:"kind"`
	EatenAt time.Time `json:"eatenAt"`
	portion
}

type day struct {
	Date  string `json:"date"`
	Count int    `json:"count"`
	nutrition
}

func validPortion(p portion) bool {
	return utf8.RuneCountInString(p.Name) >= 1 && utf8.RuneCountInString(p.Name) <= 160 &&
		p.Grams >= 0 && p.Grams <= 10000 && p.Kcal >= 0 && p.Kcal <= 10000 &&
		p.Protein >= 0 && p.Protein <= 1000 && p.Fat >= 0 && p.Fat <= 1000 && p.Carbs >= 0 && p.Carbs <= 2000
}

func parseDay(w http.ResponseWriter, r *http.Request, week bool) (time.Time, bool) {
	zone := r.URL.Query().Get("tz")
	if zone == "" {
		zone = "UTC"
	}
	if zone == "Local" || len(zone) > 64 {
		fail(w, 400, "Некорректный часовой пояс.")
		return time.Time{}, false
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		fail(w, 400, "Некорректный часовой пояс.")
		return time.Time{}, false
	}
	date, err := time.ParseInLocation(time.DateOnly, r.URL.Query().Get("date"), loc)
	if err != nil || (date.Year() < 2000 && (!week || date.Format(time.DateOnly) != "1999-12-27")) || date.Year() > 2100 || (week && date.Weekday() != time.Monday) {
		fail(w, 400, "Проверьте выбранную дату.")
		return time.Time{}, false
	}
	return date, true
}

func (a *app) meals(w http.ResponseWriter, r *http.Request, user account) {
	date, ok := parseDay(w, r, false)
	if !ok {
		return
	}
	rows, err := a.db.Query(r.Context(), `
  SELECT id,kind,eaten_at,name,grams,kcal,protein,fat,carbs FROM `+mealTable(r)+`
  WHERE account_id=$1 AND eaten_at >= $2 AND eaten_at < $3 ORDER BY eaten_at,id
 `, user.ID, date, date.AddDate(0, 0, 1))
	if err != nil {
		unexpected(w, err)
		return
	}
	result, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (meal, error) {
		var m meal
		err := row.Scan(&m.ID, &m.Kind, &m.EatenAt, &m.Name, &m.Grams, &m.Kcal, &m.Protein, &m.Fat, &m.Carbs)
		return m, err
	})
	if err != nil {
		unexpected(w, err)
		return
	}
	if result == nil {
		result = []meal{}
	}
	send(w, 200, result)
}

func (a *app) recentMeals(w http.ResponseWriter, r *http.Request, user account) {
	rows, err := a.db.Query(r.Context(), `
  WITH recent AS (
   SELECT id,eaten_at,name,grams,kcal,protein,fat,carbs FROM meals
   WHERE account_id=$1 ORDER BY eaten_at DESC,id DESC LIMIT 100
  ), unique_names AS (
   SELECT DISTINCT ON (lower(name)) * FROM recent ORDER BY lower(name),eaten_at DESC,id DESC
  )
  SELECT name,grams,kcal,protein,fat,carbs FROM unique_names ORDER BY eaten_at DESC,id DESC LIMIT 8
 `, user.ID)
	if err != nil {
		unexpected(w, err)
		return
	}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (portion, error) {
		var p portion
		err := row.Scan(&p.Name, &p.Grams, &p.Kcal, &p.Protein, &p.Fat, &p.Carbs)
		return p, err
	})
	if err != nil {
		unexpected(w, err)
		return
	}
	if items == nil {
		items = []portion{}
	}
	send(w, 200, items)
}

func (a *app) saveMeal(w http.ResponseWriter, r *http.Request, user account) {
	var input struct {
		meal
		Product *productView `json:"product"`
	}
	if !decode(w, r, 16384, &input) {
		return
	}
	m := input.meal
	m.Name = strings.TrimSpace(m.Name)
	switch m.Kind {
	case "breakfast", "lunch", "dinner", "snack":
	default:
		fail(w, 400, "Выберите тип приёма пищи.")
		return
	}
	if !validPortion(m.portion) || m.EatenAt.Year() < 2000 || m.EatenAt.Year() > 2100 {
		fail(w, 400, "Проверьте название, время и значения КБЖУ.")
		return
	}
	args := []any{user.ID, m.Kind, m.EatenAt, m.Name, m.Grams, m.Kcal, m.Protein, m.Fat, m.Carbs}
	if input.Product != nil && !validSavedProduct(input.Product) {
		fail(w, 400, "Проверь штрихкод и КБЖУ продукта на 100 г или 100 мл.")
		return
	}
	tx, err := a.db.Begin(r.Context())
	if err != nil {
		unexpected(w, err)
		return
	}
	defer tx.Rollback(r.Context())
	status := http.StatusCreated
	if r.Method == http.MethodPost {
		err = tx.QueryRow(r.Context(), `INSERT INTO `+mealTable(r)+`(account_id,kind,eaten_at,name,grams,kcal,protein,fat,carbs)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, args...).Scan(&m.ID)
	} else {
		id, ok := entryID(w, r)
		if !ok {
			return
		}
		status = http.StatusOK
		err = tx.QueryRow(r.Context(), `UPDATE `+mealTable(r)+` SET kind=$2,eaten_at=$3,name=$4,grams=$5,kcal=$6,protein=$7,fat=$8,carbs=$9 WHERE account_id=$1 AND id=$10 RETURNING id`, append(args, id)...).Scan(&m.ID)
		if errors.Is(err, pgx.ErrNoRows) {
			fail(w, 404, "Запись не найдена.")
			return
		}
	}
	if err == nil && input.Product != nil {
		err = rememberProduct(r.Context(), tx, user.ID, *input.Product)
	}
	if err == nil {
		err = tx.Commit(r.Context())
	}
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, status, m)
}

func entryID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		fail(w, 404, "Запись не найдена.")
		return 0, false
	}
	return id, true
}

func (a *app) deleteMeal(w http.ResponseWriter, r *http.Request, user account) {
	id, ok := entryID(w, r)
	if !ok {
		return
	}
	result, err := a.db.Exec(r.Context(), "DELETE FROM "+mealTable(r)+" WHERE account_id=$1 AND id=$2", user.ID, id)
	if err != nil {
		unexpected(w, err)
		return
	}
	if result.RowsAffected() == 0 {
		fail(w, 404, "Запись не найдена.")
		return
	}
	w.WriteHeader(204)
}

func (a *app) eatPlannedMeal(w http.ResponseWriter, r *http.Request, user account) {
	id, ok := entryID(w, r)
	if !ok {
		return
	}
	var mealID int64
	err := a.db.QueryRow(r.Context(), `
  WITH moved AS (
    DELETE FROM planned_meals WHERE account_id=$1 AND id=$2
    RETURNING account_id,kind,eaten_at,name,grams,kcal,protein,fat,carbs
  )
  INSERT INTO meals(account_id,kind,eaten_at,name,grams,kcal,protein,fat,carbs)
  SELECT account_id,kind,eaten_at,name,grams,kcal,protein,fat,carbs FROM moved RETURNING id
 `, user.ID, id).Scan(&mealID)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 404, "Запланированное блюдо уже перенесено или удалено.")
		return
	}
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 201, map[string]int64{"id": mealID})
}

func (a *app) weekDays(r *http.Request, user account, start time.Time) ([]day, error) {
	// Time boundaries follow the browser's IANA zone, including DST changes.
	bounds := make([]time.Time, 8)
	for i := range bounds {
		bounds[i] = start.AddDate(0, 0, i)
	}
	rows, err := a.db.Query(r.Context(), `
  SELECT d.ordinality, count(m.id), coalesce(sum(m.kcal),0),
         coalesce(sum(m.protein),0),coalesce(sum(m.fat),0),coalesce(sum(m.carbs),0)
  FROM unnest($2::timestamptz[]) WITH ORDINALITY AS d(at, ordinality)
  JOIN unnest($3::timestamptz[]) WITH ORDINALITY AS e(at, ordinality) USING (ordinality)
  LEFT JOIN meals m ON m.account_id=$1 AND m.eaten_at>=d.at AND m.eaten_at<e.at
  GROUP BY d.ordinality ORDER BY d.ordinality
 `, user.ID, bounds[:7], bounds[1:])
	if err != nil {
		return nil, fmt.Errorf("query week totals: %w", err)
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (day, error) {
		var d day
		var index int
		if err := row.Scan(&index, &d.Count, &d.Kcal, &d.Protein, &d.Fat, &d.Carbs); err != nil {
			return d, err
		}
		d.Date = bounds[index-1].Format(time.DateOnly)
		return d, nil
	})
}

func weeklySnapshot(days []day, targets goals) (string, int) {
	var result strings.Builder
	fmt.Fprintf(&result, "Цели/день: %d ккал, Б%d Ж%d У%d. Дни (ккал, Б, Ж, У; записей):\n", targets.Kcal, targets.Protein, targets.Fat, targets.Carbs)
	registered := 0
	for i, d := range days {
		if d.Count == 0 {
			continue
		}
		registered++
		fmt.Fprintf(&result, "%d: %d, %.1f, %.1f, %.1f; %d\n", i+1, d.Kcal, d.Protein, d.Fat, d.Carbs, d.Count)
	}
	fmt.Fprintf(&result, "Заполнено %d из 7.", registered)
	return result.String(), registered
}
