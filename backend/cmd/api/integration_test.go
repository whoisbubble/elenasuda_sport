package main

import (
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

	"github.com/jackc/pgx/v5/pgxpool"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return fn(req) }

func TestDiaryAndDeepSeekAccounting(t *testing.T) {
	database := os.Getenv("TEST_DATABASE_URL")
	if database == "" {
		t.Skip("set TEST_DATABASE_URL to run with PostgreSQL")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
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
	schema := "portsiya_test_" + hex.EncodeToString(suffix[:])
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer func() {
		drop, done := context.WithTimeout(context.Background(), 3*time.Second)
		defer done()
		if _, err := admin.Exec(drop, "DROP SCHEMA "+schema+" CASCADE"); err != nil {
			t.Error(err)
		}
	}()
	config, err := pgxpool.ParseConfig(database)
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	db, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := migrate(ctx, db); err != nil {
		t.Fatal("second migration run:", err)
	}

	calls := 0
	provider := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.String() != "https://api.deepseek.com/responses" || r.Header.Get("Authorization") != "Bearer test-key" {
			return nil, fmt.Errorf("unexpected provider request")
		}
		var request struct {
			Model        string `json:"model"`
			Instructions string `json:"instructions"`
			Input        []struct {
				Content []aiPart `json:"content"`
			} `json:"input"`
			Tools     []map[string]string `json:"tools"`
			Reasoning map[string]string   `json:"reasoning"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			return nil, err
		}
		if request.Model != "deepseek-flash" || len(request.Input) != 1 || request.Reasoning["effort"] != "none" {
			return nil, fmt.Errorf("unexpected provider payload")
		}
		var reply string
		if request.Instructions == mealPrompt {
			parts := request.Input[0].Content
			if len(parts) != 2 || parts[1].Type != "input_image" || parts[1].Detail != "high" || len(request.Tools) != 1 || request.Tools[0]["type"] != "deepseek_web_search" {
				return nil, fmt.Errorf("photo and permitted search were not passed to provider")
			}
			reply = `{"name":"Яйца","grams":150,"kcal":220,"protein":18.5,"fat":15,"carbs":1,"note":"Проверьте вес."}`
		} else {
			data := request.Input[0].Content[0].Text
			if strings.Contains(data, "a@example.test") || strings.Contains(data, "Яйца") || !strings.Contains(data, "220") {
				return nil, fmt.Errorf("weekly request must only include aggregates")
			}
			reply = "Сравнивайте дни, в которые внесены все приёмы пищи."
		}
		payload := fmt.Sprintf(`{"status":"completed","usage":{"input_tokens":100,"output_tokens":20,"input_tokens_details":{"cached_tokens":30}},"output":[{"type":"message","content":[{"type":"output_text","text":%q}]}]}`, reply)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(payload))}, nil
	})}

	a := &app{db: db, origin: "http://localhost:3000", invite: "test-invite", apiKey: "test-key", provider: provider, aiPerUser: 2, aiGlobal: 4, peakOnly: true}
	handler := a.routes()
	request := func(method, path, body, cookie, origin string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: cookieName, Value: cookie})
		}
		result := httptest.NewRecorder()
		handler.ServeHTTP(result, req)
		if result.Code != status {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, result.Code, status, result.Body)
		}
		return result
	}

	origin := a.origin
	dayURL := "/api/meals?date=2026-12-05&tz=Asia%2FVladivostok"
	weekURL := "/api/week?date=2026-11-30&tz=Asia%2FVladivostok"
	request("GET", dayURL, "", "", "", 401)
	request("POST", "/api/register", `{"email":"a@example.test","password":"correct-password","code":"bad"}`, "", origin, 403)
	credentials := `{"email":"a@example.test","password":"correct-password","code":"test-invite"}`
	first := request("POST", "/api/register", credentials, "", origin, 200).Result().Cookies()[0]
	if !first.HttpOnly || first.SameSite != http.SameSiteLaxMode {
		t.Fatal("missing session cookie attributes")
	}
	second := request("POST", "/api/register", strings.Replace(credentials, "a@example", "b@example", 1), "", origin, 200).Result().Cookies()[0]
	session := first.Value

	entry := `{"kind":"breakfast","eatenAt":"2026-12-04T22:00:00Z","name":"Яйца","grams":150,"kcal":220,"protein":18.5,"fat":15,"carbs":1}`
	request("POST", "/api/meals", entry, session, "https://other.example.test", 403)
	request("POST", "/api/meals", entry, session, origin, 201)
	request("DELETE", "/api/meals/1", "", second.Value, origin, 404)
	if got := strings.TrimSpace(request("GET", dayURL, "", second.Value, "", 200).Body.String()); got != "[]" {
		t.Fatal("one account can see another account's meals")
	}
	var meals []meal
	body := request("GET", dayURL, "", session, "", 200).Body.Bytes()
	if err := json.Unmarshal(body, &meals); err != nil || len(meals) != 1 || meals[0].Protein != 18.5 {
		t.Fatalf("unexpected day data %s (%v)", body, err)
	}
	stats := request("GET", weekURL, "", session, "", 200)
	if !strings.Contains(stats.Body.String(), `"kcal":220`) {
		t.Fatalf("no week total: %s", stats.Body)
	}

	estimate := `{"description":"Яйца, 3 шт.","image":"data:image/jpeg;base64,/9j/4AAQ","search":true}`
	request("POST", "/api/estimate", estimate, session, origin, 200)
	request("POST", weekURL, "", session, origin, 200)
	request("POST", weekURL, "", session, origin, 200)
	if calls != 2 {
		t.Fatalf("expected 2 provider calls, got %d", calls)
	}
	request("POST", "/api/estimate", estimate, session, origin, 429)
	var usage struct {
		Total   receipt `json:"total"`
		Unknown int     `json:"unknown"`
	}
	usageBody := request("GET", "/api/usage", "", session, "", 200).Body.Bytes()
	if err := json.Unmarshal(usageBody, &usage); err != nil || usage.Total.Input != 200 || usage.Total.Cached != 60 || usage.Total.Output != 40 || usage.Total.USD != 0.00009036 || usage.Unknown != 0 {
		t.Fatalf("incorrect ledger %s (%v)", usageBody, err)
	}

	updated := strings.Replace(entry, `"kcal":220`, `"kcal":240`, 1)
	request("PUT", "/api/meals/1", updated, session, origin, 200)
	if stats := request("GET", weekURL, "", session, "", 200); !strings.Contains(stats.Body.String(), `"insight":null`) {
		t.Fatal("changed meals should invalidate the insight")
	}
	request("DELETE", "/api/meals/1", "", session, origin, 204)
	request("POST", "/api/logout", "", session, origin, 204)
	request("GET", dayURL, "", session, "", 401)
	request("POST", "/api/login", credentials, "", origin, 200)
}

func TestTokenCost(t *testing.T) {
	usage := aiUsage{Input: 100, Output: 20}
	usage.Details.Cached = 30
	for _, test := range []struct {
		date  string
		nanos int64
	}{
		{"2026-12-04T03:59:59Z", 45180},
		{"2026-12-04T04:00:00Z", 22590},
		{"2026-12-04T06:00:00Z", 45180},
		{"2026-12-05T08:00:00Z", 22590},
	} {
		moment, err := time.Parse(time.RFC3339, test.date)
		if err != nil {
			t.Fatal(err)
		}
		got, _ := tokenCost(usage, moment, false)
		if got != test.nanos {
			t.Errorf("%s: got %d, want %d nanodollars", test.date, got, test.nanos)
		}
	}
}
