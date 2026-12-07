package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestAssistantDraftValidation(t *testing.T) {
	now := time.Date(2026, 12, 7, 17, 0, 0, 0, time.UTC)
	choices := []assistantCandidate{{ID: "8", Ref: 1, Title: "Сделать презентацию", Kind: "task", Version: now}}
	tests := []struct {
		name, mode, response string
		want                 bool
	}{
		{"food with implausible calories", "food", `{"answer":"Совет", "meals":[{"name":"А","portion":"50 г","kcal":500,"protein":3,"fat":4,"carbs":6},{"name":"Б","portion":"100 г","kcal":400,"protein":30,"fat":12,"carbs":43}]}`, false},
		{"invalid exercise", "workout", `{"answer":"Совет","workout":{"title":"Занятие","minutes":30,"steps":[{"name":"Разминка","dose":"5 мин"},{"name":"Приседания"}]}}`, false},
		{"invented task", "day", `{"answer":"Совет","plan":[{"ref":2,"time":"18:00"}]}`, false},
		{"duplicated task", "day", `{"answer":"Совет","plan":[{"ref":1,"time":"18:00"},{"ref":1,"time":"19:00"}]}`, false},
		{"invalid clock", "day", `{"answer":"Совет","plan":[{"ref":1,"time":"25:00"}]}`, false},
		{"valid timeline", "day", `{"answer":"Совет","plan":[{"ref":0,"time":"16:00","title":"Устаревший блок"},{"ref":0,"time":"19:40","title":"Ужин"},{"ref":1,"time":"18:00","title":"Подмена названия"}]}`, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			result, ok := parseAssistantResult(tc.response, tc.mode, now, now, choices)
			if ok != tc.want {
				t.Fatalf("valid=%v, expected %v", ok, tc.want)
			}
			if tc.name == "valid timeline" && (len(result.Plan) != 2 || result.Plan[0].ID != "8" ||
				result.Plan[0].Title != choices[0].Title || result.Plan[1].Title != "Ужин" || result.Plan[1].ID != "") {
				t.Fatalf("draft includes unowned data or wrong order: %+v", result.Plan)
			}
		})
	}
}

func TestAssistantContextsAndAtomicApply(t *testing.T) {
	database := os.Getenv("TEST_DATABASE_URL")
	if database == "" {
		t.Skip("set TEST_DATABASE_URL to run with PostgreSQL")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	admin, err := pgxpool.New(ctx, database)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	var suffix [8]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		t.Fatal(err)
	}
	schema := "assistant_test_" + hex.EncodeToString(suffix[:])
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+pgx.Identifier{schema}.Sanitize()); err != nil {
		t.Fatal(err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if _, err := admin.Exec(ctx, "DROP SCHEMA "+pgx.Identifier{schema}.Sanitize()+" CASCADE"); err != nil {
			t.Error(err)
		}
	}()
	cfg, err := pgxpool.ParseConfig(database)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := migrate(ctx, db); err != nil {
		t.Fatal(err)
	}

	loc, err := time.LoadLocation("Asia/Vladivostok")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().In(loc)
	if now.Hour() >= 22 {
		loc = time.UTC
		now = now.In(loc)
	}
	day := now.Format(time.DateOnly)
	tomorrow := now.AddDate(0, 0, 1).Format(time.DateOnly)
	_, err = db.Exec(ctx, `
		INSERT INTO accounts(email,password_hash) VALUES ('owner@example.test','test'),('other@example.test','test');
		INSERT INTO tracker_items(account_id,kind,title,planned_time) VALUES
		  (1,'task','Prepare slides','08:30'),(1,'note','Private note',NULL),(2,'task','Secret other plan',NULL);
		INSERT INTO assistant_memory(account_id,summary,week_start) VALUES
		  (1,'Owner memory','2026-11-30'),(2,'Secret other memory','2026-11-30');
	`, pgx.QueryExecModeSimpleProtocol)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(ctx, `
		INSERT INTO meals(account_id,eaten_at,kind,name,grams,kcal,protein,fat,carbs)
		VALUES (1,$1,'breakfast','Breakfast oats',200,400,20,12,53),
		       (2,$1,'breakfast','Secret other breakfast',200,400,20,12,53)
	`, now)
	if err != nil {
		t.Fatal(err)
	}

	calls := 0
	provider := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		var request struct {
			Instructions string `json:"instructions"`
			Input        []struct {
				Content []aiPart `json:"content"`
			} `json:"input"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || len(request.Input) != 1 || len(request.Input[0].Content) != 1 {
			return nil, fmt.Errorf("unexpected assistant provider request: %v", err)
		}
		input := request.Input[0].Content[0].Text
		if !strings.Contains(input, "Owner memory") || strings.Contains(input, "Secret other") || strings.Contains(input, "Private note") {
			return nil, fmt.Errorf("wrong assistant context: %q", input)
		}
		var reply string
		switch {
		case strings.HasSuffix(request.Instructions, assistantFood):
			if !strings.Contains(input, "Breakfast oats") || !strings.Contains(input, `"remaining":{"kcal":1600`) || !strings.Contains(input, "Prefers rice") {
				return nil, fmt.Errorf("missing meal context: %q", input)
			}
			reply = `{"answer":"Выберите порцию по голоду.","meals":[{"name":"Рис с рыбой","portion":"Рис 150 г, рыба 120 г","kcal":400,"protein":30,"fat":12,"carbs":43},{"name":"Овощи с курицей","portion":"Овощи 200 г, курица 120 г","kcal":316,"protein":30,"fat":8,"carbs":31}]}`
		case strings.HasSuffix(request.Instructions, assistantWorkout):
			if !strings.Contains(input, "Only dumbbells") {
				return nil, fmt.Errorf("missing exercise request: %q", input)
			}
			reply = `{"answer":"Подготовьте гантели.","workout":{"title":"Дома","minutes":20,"steps":[{"name":"Разминка","dose":"5 мин"},{"name":"Тяга гантелей","dose":"2 × 8","rest":"45 сек"}]}}`
		case strings.HasSuffix(request.Instructions, assistantDay):
			if !strings.Contains(input, "Prepare slides") || !strings.Contains(input, "08:30") || !strings.Contains(input, `"previousAnswer":"Earlier reply"`) {
				return nil, fmt.Errorf("missing calendar or follow-up: %q", input)
			}
			reply = `{"answer":"Сначала доделайте слайды.","plan":[{"ref":1,"time":"23:58"},{"ref":0,"time":"23:59","title":"Перерыв"}]}`
		default:
			return nil, fmt.Errorf("unexpected mode")
		}
		result := fmt.Sprintf(`{"status":"completed","usage":{"input_tokens":800,"output_tokens":250},"output":[{"type":"message","content":[{"type":"output_text","text":%q}]}]}`, reply)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(result))}, nil
	})}
	a := &app{db: db, apiKey: "test-assistant", provider: provider, aiPerUser: 3, aiGlobal: 3}
	owner := account{ID: 1, Goals: goals{Kcal: 2000, Protein: 100, Fat: 65, Carbs: 250}}
	request := func(handler func(http.ResponseWriter, *http.Request, account), path string, body any, status int) *httptest.ResponseRecorder {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		out := httptest.NewRecorder()
		handler(out, httptest.NewRequest(http.MethodPost, path+"?date="+day+"&tz="+loc.String(), bytes.NewReader(data)), owner)
		if out.Code != status {
			t.Fatalf("%s: HTTP %d, want %d: %s", path, out.Code, status, out.Body)
		}
		return out
	}

	food := request(a.assistant, "/api/assistant", map[string]string{"mode": "food", "question": "Prefers rice"}, 200)
	if !strings.Contains(food.Body.String(), "Рис с рыбой") || !strings.Contains(food.Body.String(), `"input":800`) {
		t.Fatal(food.Body.String())
	}
	workout := request(a.assistant, "/api/assistant", map[string]string{"mode": "workout", "question": "Only dumbbells"}, 200)
	if !strings.Contains(workout.Body.String(), "Тяга гантелей") {
		t.Fatal(workout.Body.String())
	}
	draft := request(a.assistant, "/api/assistant", map[string]string{"mode": "day", "followUp": "Earlier reply"}, 200)
	var plan assistantResult
	if err := json.Unmarshal(draft.Body.Bytes(), &plan); err != nil || len(plan.Plan) != 2 || plan.Plan[0].ID != "1" || plan.Plan[0].Version == nil {
		t.Fatalf("invalid draft %s: %v", draft.Body, err)
	}
	request(a.assistant, "/api/assistant", map[string]string{"mode": "food"}, 429)
	if calls != 3 {
		t.Fatalf("assistant did not honor daily budget, provider calls=%d", calls)
	}

	var unrelatedVersion time.Time
	if err := db.QueryRow(ctx, "SELECT updated_at FROM tracker_items WHERE id=3").Scan(&unrelatedVersion); err != nil {
		t.Fatal(err)
	}
	apply := func(status int, changes ...map[string]any) {
		t.Helper()
		request(a.applyAssistantPlan, "/api/assistant/apply", map[string]any{"changes": changes}, status)
	}
	change := map[string]any{"id": plan.Plan[0].ID, "day": tomorrow, "time": "10:15", "version": plan.Plan[0].Version}
	apply(409, change, map[string]any{"id": "3", "day": tomorrow, "time": "11:00", "version": unrelatedVersion})
	var scheduledDay, clock string
	if err := db.QueryRow(ctx, "SELECT coalesce(scheduled_day::text,''), planned_time::text FROM tracker_items WHERE id=1").Scan(&scheduledDay, &clock); err != nil ||
		scheduledDay != "" || clock != "08:30:00" {
		t.Fatalf("unauthorized draft was partially saved: %s %s (%v)", scheduledDay, clock, err)
	}
	apply(200, change)
	apply(409, change)
	if err := db.QueryRow(ctx, "SELECT scheduled_day::text,planned_time::text FROM tracker_items WHERE id=1").Scan(&scheduledDay, &clock); err != nil ||
		scheduledDay != tomorrow || clock != "10:15:00" {
		t.Fatalf("confirmed draft did not persist: %s %s (%v)", scheduledDay, clock, err)
	}
}
