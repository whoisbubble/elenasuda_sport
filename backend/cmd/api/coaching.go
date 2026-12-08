package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
)

const coachPrompt = `Ты поддерживаешь взрослого пользователя дневника питания. Тебе передали уже рассчитанный ориентир по Миффлину — Сан Жеору и выбранную цель. Опирайся на принципы NIDDK и USDA DRI: потребности индивидуальны, ориентир приблизительный, активность влияет на расход. Не меняй цифры и не повторяй их. Предложи один посильный шаг по ведению дневника или планированию обычного питания на ближайшие дни, без ограничения отдельных продуктов. Подбодри спокойно и конкретно. Никаких диет, медицинских советов, добавок, цифр, ссылок или Markdown. До 65 слов по-русски.`

var errGoalOnce = errors.New("daily goal request already used")
var aimLabels = map[string]string{"maintain": "поддерживать вес", "lose": "плавно снижать вес", "gain": "плавно набирать вес", "performance": "поддерживать тренировки"}
var activityFactors = map[string]float64{"low": 1.4, "light": 1.6, "moderate": 1.8, "high": 2}

type coachingProfile struct {
	Aim      string  `json:"aim"`
	Routine  string  `json:"routine"`
	Age      int     `json:"age"`
	Height   int     `json:"height"`
	Weight   float64 `json:"weight"`
	Formula  string  `json:"formula"`
	Activity string  `json:"activity"`
}

type goalSuggestion struct {
	Goals   goals    `json:"goals"`
	Advice  string   `json:"advice"`
	FromAI  bool     `json:"fromAi"`
	Receipt *receipt `json:"receipt"`
}

type coachState struct {
	Attempted  bool            `json:"attempted"`
	Suggestion *goalSuggestion `json:"suggestion"`
}

func (a *app) loadCoaching(ctx context.Context, user account) (coachingProfile, error) {
	var p coachingProfile
	err := a.db.QueryRow(ctx, `
  SELECT coalesce(p.aim,'maintain'),coalesce(p.routine,''),coalesce(p.age,0),
         coalesce((SELECT m.height_cm FROM health_measurements m WHERE m.account_id=a.id AND m.height_cm IS NOT NULL ORDER BY m.day DESC LIMIT 1),p.height_cm,0),
         coalesce((SELECT m.weight_kg FROM health_measurements m WHERE m.account_id=a.id AND m.weight_kg IS NOT NULL ORDER BY m.day DESC LIMIT 1),p.weight_kg,0),
         coalesce(p.formula,''),coalesce(p.activity,'light')
  FROM accounts a LEFT JOIN coaching_profiles p ON p.account_id=a.id WHERE a.id=$1
 `, user.ID).Scan(&p.Aim, &p.Routine, &p.Age, &p.Height, &p.Weight, &p.Formula, &p.Activity)
	if errors.Is(err, pgx.ErrNoRows) {
		return coachingProfile{Aim: "maintain", Activity: "light"}, nil
	}
	return p, err
}

func (a *app) coaching(w http.ResponseWriter, r *http.Request, user account) {
	p, err := a.loadCoaching(r.Context(), user)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, p)
}

func (a *app) saveCoaching(w http.ResponseWriter, r *http.Request, user account) {
	var p coachingProfile
	if !decode(w, r, 4096, &p) {
		return
	}
	p.Routine = strings.TrimSpace(strings.ReplaceAll(p.Routine, "\r\n", "\n"))
	if aimLabels[p.Aim] == "" || activityFactors[p.Activity] == 0 || !validText(p.Routine, 240) ||
		(p.Formula != "" && p.Formula != "male" && p.Formula != "female") ||
		(p.Age != 0 && (p.Age < 18 || p.Age > 90)) || (p.Height != 0 && (p.Height < 120 || p.Height > 235)) ||
		(p.Weight != 0 && (p.Weight < 35 || p.Weight > 350)) {
		fail(w, 400, "Проверь цель, уровень активности и значения возраста, роста и веса.")
		return
	}
	p.Weight = math.Round(p.Weight*10) / 10
	_, err := a.db.Exec(r.Context(), `
  INSERT INTO coaching_profiles(account_id,aim,routine,age,height_cm,weight_kg,formula,activity)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8)
  ON CONFLICT(account_id) DO UPDATE SET aim=excluded.aim,routine=excluded.routine,age=excluded.age,
   height_cm=excluded.height_cm,weight_kg=excluded.weight_kg,formula=excluded.formula,activity=excluded.activity
 `, user.ID, p.Aim, p.Routine, p.Age, p.Height, p.Weight, p.Formula, p.Activity)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, p)
}

func calculateGoals(p coachingProfile) (goals, string) {
	if p.Age < 18 || p.Height == 0 || p.Weight == 0 || p.Formula == "" {
		return goals{}, "Сохрани возраст, рост, вес и вариант формулы в настройках."
	}
	heightMeters := float64(p.Height) / 100
	if p.Weight/(heightMeters*heightMeters) < 18.5 {
		return goals{}, "По этим данным приложение не рассчитает норму. Обсуди индивидуальный ориентир со специалистом."
	}
	offset := -161.0
	if p.Formula == "male" {
		offset = 5
	}
	resting := 10*p.Weight + 6.25*float64(p.Height) - 5*float64(p.Age) + offset
	energy := resting * activityFactors[p.Activity]
	switch p.Aim {
	case "lose":
		energy -= 200
	case "gain":
		energy += 200
	}
	kcal := int(math.Round(energy/50) * 50)
	if kcal < 1500 || kcal > 5000 {
		return goals{}, "Расчёт вышел за пределы, которые поддерживает приложение. Обсуди личный ориентир со специалистом."
	}
	proteinRatio := 0.20
	if p.Aim == "gain" || p.Aim == "performance" {
		proteinRatio = 0.25
	}
	protein := int(math.Round(float64(kcal) * proteinRatio / 4))
	fat := int(math.Round(float64(kcal) * 0.30 / 9))
	carbs := int(math.Round(float64(kcal-4*protein-9*fat) / 4))
	return goals{Kcal: kcal, Protein: protein, Fat: fat, Carbs: carbs}, ""
}

func (a *app) currentCoach(ctx context.Context, user account) (coachState, error) {
	var kcal, protein, fat, carbs *int
	var advice *string
	var fromAI *bool
	var usd *float64
	var input, cached, output *int64
	err := a.db.QueryRow(ctx, `
  SELECT g.kcal,g.protein,g.fat,g.carbs,g.advice,g.from_ai,
   r.input_tokens,r.cached_tokens,r.output_tokens,r.usd_nanos/1000000000.0
  FROM ai_requests r LEFT JOIN goal_suggestions g ON g.request_id=r.id
  WHERE r.account_id=$1 AND r.goal_day=(now() AT TIME ZONE $2::text)::date
 `, user.ID, commentTimeZone).Scan(&kcal, &protein, &fat, &carbs, &advice, &fromAI, &input, &cached, &output, &usd)
	if errors.Is(err, pgx.ErrNoRows) {
		return coachState{}, nil
	}
	if err != nil {
		return coachState{}, err
	}
	state := coachState{Attempted: true}
	if kcal != nil {
		result := goalSuggestion{Goals: goals{Kcal: *kcal, Protein: *protein, Fat: *fat, Carbs: *carbs}, Advice: *advice, FromAI: *fromAI}
		if usd != nil {
			result.Receipt = &receipt{Input: *input, Cached: *cached, Output: *output, USD: *usd}
		}
		state.Suggestion = &result
	}
	return state, nil
}

func (a *app) coach(w http.ResponseWriter, r *http.Request, user account) {
	state, err := a.currentCoach(r.Context(), user)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, state)
}

func (a *app) askCoach(w http.ResponseWriter, r *http.Request, user account) {
	var input struct {
		Confirmed bool `json:"confirmed"`
	}
	if !decode(w, r, 4096, &input) {
		return
	}
	state, err := a.currentCoach(r.Context(), user)
	if err != nil {
		unexpected(w, err)
		return
	}
	if state.Suggestion != nil {
		send(w, 200, state)
		return
	}
	if state.Attempted {
		aiError(w, errGoalOnce)
		return
	}
	if !input.Confirmed {
		fail(w, 400, "Подтверди, что тебе подходит базовый расчёт для взрослых.")
		return
	}
	p, err := a.loadCoaching(r.Context(), user)
	if err != nil {
		unexpected(w, err)
		return
	}
	estimate, reason := calculateGoals(p)
	if reason != "" {
		fail(w, 422, reason)
		return
	}
	briefing := fmt.Sprintf("Цель: %s. Выбранный коэффициент активности: %.1f. Рассчитанный суточный ориентир: %d ккал, белки %d г, жиры %d г, углеводы %d г.",
		aimLabels[p.Aim], activityFactors[p.Activity], estimate.Kcal, estimate.Protein, estimate.Fat, estimate.Carbs)
	advice, _, _, id, err := a.askAI(r.Context(), user, "goal", coachPrompt, []aiPart{{Type: "input_text", Text: briefing}}, false)
	if id == 0 {
		aiError(w, err)
		return
	}
	fromAI := err == nil && strings.IndexFunc(advice, unicode.IsDigit) < 0 && !strings.Contains(advice, "://")
	if !fromAI {
		if err != nil {
			slog.Warn("nutrition coach did not return advice", "error", err)
		}
		advice = "Попробуй несколько дней записывать еду и активность. Даже пара полных дней поможет заметить закономерности и подобрать удобный режим."
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
	defer cancel()
	_, err = a.db.Exec(ctx, `
  INSERT INTO goal_suggestions(request_id,kcal,protein,fat,carbs,advice,from_ai) VALUES($1,$2,$3,$4,$5,$6,$7)
 `, id, estimate.Kcal, estimate.Protein, estimate.Fat, estimate.Carbs, advice, fromAI)
	if err != nil {
		unexpected(w, err)
		return
	}
	state, err = a.currentCoach(ctx, user)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, state)
}

func (a *app) coachingSnapshot(ctx context.Context, user account, start time.Time, base string) (string, string, bool, error) {
	activities, err := a.activityContext(ctx, user, start)
	if err != nil {
		return "", "", false, err
	}
	p, err := a.loadCoaching(ctx, user)
	if err != nil {
		return "", "", false, err
	}
	if activities == "" && p.Routine == "" && p.Aim == "maintain" {
		return base, base, false, nil
	}
	prompt := base + "\nЦель: " + aimLabels[p.Aim] + "."
	if p.Routine != "" {
		prompt += "\nОбычная активность (заметка): " + p.Routine
	}
	if activities != "" {
		prompt += "\nАктивность по дням:\n" + activities
	}
	digest := sha256.Sum256([]byte(prompt))
	return prompt, fmt.Sprintf("v3:%x", digest), activities != "", nil
}
