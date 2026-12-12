package main

import (
	"strings"
	"testing"
)

func TestMealEstimateConvertsUnitsAndRoundsOnce(t *testing.T) {
	input := `{"status":"ok","name":"Обед","finishedGrams":280,"items":[
  {"name":"Рис","basis":"100g","quantity":125,"energy":544,"energyUnit":"kj","protein":2.7,"fat":0.3,"carbs":28,"source":"label"},
  {"name":"Сок","basis":"100ml","quantity":200,"energy":44,"energyUnit":"kcal","protein":0,"fat":0,"carbs":11,"source":"label"},
  {"name":"Соус","basis":"serving","quantity":0.5,"energy":20,"energyUnit":"kcal","protein":0,"fat":0,"carbs":5,"source":"manufacturer"}]}`
	meal, err := parseMealEstimate(input, false)
	if err != nil {
		t.Fatal(err)
	}
	if meal.Grams != 0 || meal.Kcal != 261 || meal.Protein != 3.4 || meal.Fat != 0.4 || meal.Carbs != 59.5 || len(meal.Items) != 3 {
		t.Fatalf("incorrect portion totals: %+v", meal.portion)
	}
	recipe, err := parseMealEstimate(input, true)
	if err != nil || recipe.Grams != 280 {
		t.Fatalf("confirmed finished weight was lost: %+v, %v", recipe.portion, err)
	}
}

func TestMealEstimateRejectsUnusableNumbers(t *testing.T) {
	const base = `{"status":"ok","name":"Продукт","items":[{"name":"Продукт","basis":"100g","quantity":150,"energy":500,"energyUnit":"kcal","protein":10,"fat":0,"carbs":0,"source":"reference"}]}`
	for _, input := range []string{
		base,
		strings.Replace(base, `"energy":500`, `"energy":0`, 1),
		strings.Replace(base, `"fat":0`, `"fat":null`, 1),
		strings.Replace(base, `"basis":"100g"`, `"basis":"100g_or_100ml"`, 1),
		`{"name":"Продукт","grams":150,"kcal":500,"protein":10,"fat":0,"carbs":0}`,
	} {
		if _, err := parseMealEstimate(input, false); err == nil {
			t.Errorf("accepted unusable estimate: %s", input)
		}
	}
	_, err := parseMealEstimate(`{"status":"clarify","note":"Сколько граммов было в порции?"}`, false)
	if question, ok := err.(clarification); !ok || string(question) != "Сколько граммов было в порции?" {
		t.Fatalf("clarification lost: %v", err)
	}
}

func TestProductCodeKeepsPackagingIndicator(t *testing.T) {
	if got := strings.Join(productCodes("13017620422000"), ","); got != "13017620422000" {
		t.Fatalf("lookup dropped a significant packaging digit: %s", got)
	}
}
