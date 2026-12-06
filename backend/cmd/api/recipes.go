package main

import (
	"errors"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

type recipe struct {
	ID           int64  `json:"id"`
	Ingredients  string `json:"ingredients"`
	Method       string `json:"method"`
	Source       string `json:"source"`
	Servings     int    `json:"servings"`
	HasNutrition bool   `json:"hasNutrition"`
	portion
}

func (a *app) recipes(w http.ResponseWriter, r *http.Request, user account) {
	rows, err := a.db.Query(r.Context(), `
  SELECT id,name,ingredients,method,source,servings,has_nutrition,grams,kcal,protein,fat,carbs
  FROM recipes WHERE account_id=$1 ORDER BY id DESC
 `, user.ID)
	if err != nil {
		unexpected(w, err)
		return
	}
	result, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (recipe, error) {
		var item recipe
		err := row.Scan(&item.ID, &item.Name, &item.Ingredients, &item.Method, &item.Source, &item.Servings, &item.HasNutrition,
			&item.Grams, &item.Kcal, &item.Protein, &item.Fat, &item.Carbs)
		return item, err
	})
	if err != nil {
		unexpected(w, err)
		return
	}
	if result == nil {
		result = []recipe{}
	}
	send(w, 200, result)
}

func (a *app) saveRecipe(w http.ResponseWriter, r *http.Request, user account) {
	var item recipe
	if !decode(w, r, 80<<10, &item) {
		return
	}
	item.Name = strings.TrimSpace(item.Name)
	item.Ingredients = strings.TrimSpace(item.Ingredients)
	item.Method = strings.TrimSpace(item.Method)
	item.Source = strings.TrimSpace(item.Source)
	if !validPortion(item.portion) || item.Ingredients == "" || !validText(item.Ingredients, 3000) ||
		(item.Method != "" && !validText(item.Method, 5000)) || item.Servings < 1 || item.Servings > 100 {
		fail(w, 400, "Проверьте название, ингредиенты, число порций и КБЖУ рецепта.")
		return
	}
	if item.Source != "" {
		link, err := url.Parse(item.Source)
		if err != nil || (link.Scheme != "https" && link.Scheme != "http") || link.Hostname() == "" || link.User != nil || utf8.RuneCountInString(item.Source) > 1000 {
			fail(w, 400, "Укажите полную ссылку на рецепт с http или https.")
			return
		}
	}
	args := []any{user.ID, item.Name, item.Ingredients, item.Method, item.Source, item.Servings, item.HasNutrition,
		item.Grams, item.Kcal, item.Protein, item.Fat, item.Carbs}
	status := http.StatusCreated
	var row pgx.Row
	if r.Method == http.MethodPost {
		row = a.db.QueryRow(r.Context(), `
   INSERT INTO recipes(account_id,name,ingredients,method,source,servings,has_nutrition,grams,kcal,protein,fat,carbs)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id
  `, args...)
	} else {
		id, ok := entryID(w, r)
		if !ok {
			return
		}
		status = http.StatusOK
		row = a.db.QueryRow(r.Context(), `
   UPDATE recipes SET name=$2,ingredients=$3,method=$4,source=$5,servings=$6,has_nutrition=$7,grams=$8,kcal=$9,protein=$10,fat=$11,carbs=$12
   WHERE account_id=$1 AND id=$13 RETURNING id
  `, append(args, id)...)
	}
	err := row.Scan(&item.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 404, "Рецепт не найден.")
		return
	}
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, status, item)
}

func (a *app) deleteRecipe(w http.ResponseWriter, r *http.Request, user account) {
	id, ok := entryID(w, r)
	if !ok {
		return
	}
	result, err := a.db.Exec(r.Context(), "DELETE FROM recipes WHERE account_id=$1 AND id=$2", user.ID, id)
	if err != nil {
		unexpected(w, err)
		return
	}
	if result.RowsAffected() == 0 {
		fail(w, 404, "Рецепт не найден.")
		return
	}
	w.WriteHeader(204)
}
