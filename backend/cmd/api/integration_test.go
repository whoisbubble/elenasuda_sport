package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/jackc/pgx/v5"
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
	// Start with the schema and data from the currently deployed release.
	initial, err := migrations.ReadFile("migrations/001_initial.sql")
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(ctx, string(initial)+`
  CREATE TABLE schema_migrations (name text PRIMARY KEY);
  INSERT INTO schema_migrations VALUES ('001_initial.sql');
  INSERT INTO accounts(id,email,password_hash) OVERRIDING SYSTEM VALUE VALUES (900,'legacy@example.test','test');
  INSERT INTO meals(id,account_id,kind,eaten_at,name,grams,kcal,protein,fat,carbs)
   OVERRIDING SYSTEM VALUE VALUES (900,900,'lunch',now(),'Legacy meal',120,350,18,14,40);
 `, pgx.QueryExecModeSimpleProtocol)
	if err != nil {
		t.Fatal("initialize previous release:", err)
	}
	activitySchema, err := migrations.ReadFile("migrations/004_coaching.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, string(activitySchema)+`
		INSERT INTO schema_migrations VALUES ('004_coaching.sql');
		INSERT INTO activity_notes(account_id,activity_date,body,minutes)
		VALUES (900,'2026-12-04','Legacy activity',15);
	`, pgx.QueryExecModeSimpleProtocol); err != nil {
		t.Fatal("seed legacy activity:", err)
	}
	legacyProducts, err := migrations.ReadFile("migrations/012_saved_products.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, string(legacyProducts)+`
        INSERT INTO schema_migrations VALUES ('012_saved_products.sql');
        INSERT INTO saved_products VALUES
        (900,'00000012345670','Old card','{"name":"Old card","barcode":"12345670","provider":"label","saved":true,"productNote":"personal"}'),
        (900,'name:private','Private','{"name":"Private"}');
    `, pgx.QueryExecModeSimpleProtocol); err != nil {
		t.Fatal(err)
	}
	if err := migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := migrate(ctx, db); err != nil {
		t.Fatal("second migration run:", err)
	}
	var legacyCard string
	if err := db.QueryRow(ctx, "SELECT card::text FROM barcode_products WHERE barcode='00000012345670'").Scan(&legacyCard); err != nil || !strings.Contains(legacyCard, "Old card") || strings.Contains(legacyCard, "personal") {
		t.Fatalf("shared migration: %s (%v)", legacyCard, err)
	}
	var retained string
	if err := db.QueryRow(ctx, "SELECT name FROM meals WHERE account_id=900 AND id=900").Scan(&retained); err != nil || retained != "Legacy meal" {
		t.Fatalf("migration must retain previous meals: %q, %v", retained, err)
	}

	var legacyBody, legacyDay string
	var legacyMinutes int
	err = db.QueryRow(ctx, `
		SELECT body,activity_day::text,minutes FROM tracker_items
		WHERE account_id=900 AND kind='workout' AND done_at IS NOT NULL
	`).Scan(&legacyBody, &legacyDay, &legacyMinutes)
	if err != nil || legacyBody != "Legacy activity" || legacyDay != "2026-12-04" || legacyMinutes != 15 {
		t.Fatalf("migration must preserve legacy activity: %q, %q, %d (%v)", legacyBody, legacyDay, legacyMinutes, err)
	}

	calls := 0
	provider := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host == "perek.us" {
			if r.Header.Get("Authorization") != "" || r.Header.Get("X-Api-Key") != "test-catalog-key" {
				return nil, fmt.Errorf("wrong credentials sent to perek.us")
			}
			const match = `{"name":"Сайра","brand":{"name":"Вкусные консервы"},"barcodes":["4607175484688"],"unit":"г","url":"https://perek.us/food/vkusnye-konservy/sayra","per100":{"kcal":261,"protein":18,"fat":21,"carbs":0}}`
			status, body := 404, "{}"
			switch r.URL.Path {
			case "/api/v1/foods/barcode/4607175484688":
				status, body = 200, `{"food":`+match+`}`
			case "/api/v1/foods/search":
				if r.URL.Query().Get("q") != "Сайра + соль" || r.URL.Query().Get("limit") != "8" {
					return nil, fmt.Errorf("invalid search parameters")
				}
				status, body = 200, `{"similar":true,"foods":[`+match+`,{"name":"Неполная карточка","unit":"г","url":"https://perek.us/food/no-info","per100":{}}]}`
			}
			return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
		}
		if r.URL.Host == "world.openfoodfacts.org" {
			if r.Header.Get("Authorization") != "" || r.Header.Get("X-Api-Key") != "" {
				return nil, fmt.Errorf("private key sent to product catalog")
			}
			if r.URL.Path == "/api/v2/product/036000291452.json" {
				return &http.Response{StatusCode: 404, Body: io.NopCloser(strings.NewReader("{}"))}, nil
			}
			if r.URL.Path != "/api/v2/product/3017620422003.json" && r.URL.Path != "/api/v2/product/0036000291452.json" {
				return nil, fmt.Errorf("unexpected product lookup: %s", r.URL.Path)
			}
			payload := `{"status":1,"product":{"product_name":"Nutella","product_quantity_unit":"g","nutriments":{"energy-kcal_100g":539,"proteins_100g":6.3,"fat_100g":30.9,"carbohydrates_100g":57.5,"carbohydrates_unit":"g"}}}`
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(payload))}, nil
		}
		calls++
		if r.URL.String() != "https://api.deepseek.com/responses" || r.Header.Get("Authorization") != "Bearer test-key" || r.Header.Get("X-Api-Key") != "" {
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
			reply = `{"status":"ok","name":"Яйца","items":[{"name":"Яйца","basis":"100g","quantity":150,"energy":146.667,"energyUnit":"kcal","protein":12.333,"fat":10,"carbs":0.667,"source":"reference"}],"note":"Проверьте вес."}`
		} else if request.Instructions == labelPrompt {
			parts := request.Input[0].Content
			if len(parts) != 2 || parts[1].Type != "input_image" || len(request.Tools) != 0 {
				return nil, fmt.Errorf("label must use photo only without external search")
			}
			if strings.Contains(parts[0].Text, "Частичная") {
				reply = `{"status":"partial","name":"Кефир","basis":"100ml","note":"На 100 мл видно 3 г белка."}`
			} else if strings.Contains(parts[0].Text, "Нечитаемая") {
				reply = `{"status":"clarify","note":"Пересними нижнюю строку с углеводами."}`
			} else {
				reply = `{"status":"ok","item":{"name":"Напиток","basis":"100ml","quantity":100,"source":"label","energy":167.36,"energyUnit":"kj","protein":0,"fat":0,"carbs":10},"note":"Значения на 100 мл."}`
			}
		} else if request.Instructions == coachPrompt {
			data := request.Input[0].Content[0].Text
			if !strings.Contains(data, "2800 ккал") || strings.Contains(data, "78 кг") || strings.Contains(data, "180 см") ||
				strings.Contains(data, "@example.test") || strings.Contains(data, "Тренируюсь трижды") {
				return nil, fmt.Errorf("coaching request exposed unnecessary details or missed the calculated target")
			}
			reply = "Стабильный режим поможет заметить, как меняется самочувствие. Начни с одного удобного шага."
		} else {
			data := request.Input[0].Content[0].Text
			hasFood := strings.Contains(data, "220")
			hasActivity := strings.Contains(data, "Силовая на ноги") && strings.Contains(data, "выполнено активностей: 1, указано минут: 42") && strings.Contains(data, "Тренируюсь трижды")
			if strings.Contains(data, "@example.test") || strings.Contains(data, "Яйца") || (!hasFood && !hasActivity) {
				return nil, fmt.Errorf("weekly request must only include aggregates")
			}
			summary := "Есть записи о питании."
			if hasActivity {
				summary = "За неделю есть записи о завершённой активности."
			}
			reply = fmt.Sprintf(`{"advice":"Сравнивайте дни, в которые внесены все приёмы пищи.","summary":%q}`, summary)
		}
		payload := fmt.Sprintf(`{"status":"completed","usage":{"input_tokens":100,"output_tokens":20,"input_tokens_details":{"cached_tokens":30}},"output":[{"type":"message","content":[{"type":"output_text","text":%q}]}]}`, reply)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(payload))}, nil
	})}

	a := &app{db: db, commentZone: time.FixedZone(commentTimeZone, 10*60*60), origin: "http://localhost:3000", invite: "test-invite", apiKey: "test-key", provider: provider, perekKey: "test-catalog-key", aiPerUser: 2, aiGlobal: 6, peakOnly: true}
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
	if got := request("GET", "/api/meals/recent", "", session, "", 200).Body.String(); !strings.Contains(got, "Яйца") {
		t.Fatalf("missing own recent meal: %s", got)
	}
	if got := strings.TrimSpace(request("GET", "/api/meals/recent", "", second.Value, "", 200).Body.String()); got != "[]" {
		t.Fatal("recent meals exposed to another account")
	}

	stats := request("GET", weekURL, "", session, "", 200)
	if !strings.Contains(stats.Body.String(), `"kcal":220`) {
		t.Fatalf("no week total: %s", stats.Body)
	}

	estimate := `{"description":"Яйца, 3 шт.","image":"data:image/jpeg;base64,/9j/4AAQ","search":true}`
	estimation := request("POST", "/api/estimate", estimate, session, origin, 200)
	if !strings.Contains(estimation.Body.String(), `"kcal":220`) || !strings.Contains(estimation.Body.String(), `"protein":18.5`) {
		t.Fatalf("estimate not calculated: %s", estimation.Body)
	}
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

	// Only the signed-in owner can read or mutate activity and coaching inputs.
	activityPath := "/api/activity?date=2026-12-05&tz=Asia%2FVladivostok"
	activity := request("POST", activityPath, `{"title":"Тренировка ног","body":"Силовая на ноги","minutes":30}`, second.Value, origin, 201)
	var newActivity activityNote
	if err := json.Unmarshal(activity.Body.Bytes(), &newActivity); err != nil || newActivity.ID < 1 || !newActivity.FromDiary {
		t.Fatalf("activity did not create a completed workout: %s (%v)", activity.Body, err)
	}
	activityItem := "/api/activity/" + strconv.FormatInt(newActivity.ID, 10)
	activityEdit := activityItem + "?date=2026-12-05&tz=Asia%2FVladivostok"
	if tracked := request("GET", "/api/tracker", "", second.Value, "", 200).Body.String(); !strings.Contains(tracked, "Тренировка ног") || !strings.Contains(tracked, `"done":true`) {
		t.Fatalf("activity did not appear in workout history: %s", tracked)
	}
	request("PUT", activityEdit, `{"body":"Чужие данные","minutes":12}`, session, origin, 404)
	request("DELETE", activityItem, "", session, origin, 404)
	if body := request("GET", activityPath, "", session, "", 200).Body.String(); strings.Contains(body, "Силовая") {
		t.Fatal("private activity was exposed")
	}
	request("PUT", activityEdit, `{"body":"Силовая на ноги","minutes":42}`, second.Value, origin, 200)
	request("PUT", "/api/coaching", `{"aim":"maintain","routine":"Тренируюсь трижды","age":32,"weight":78,"height":180,"formula":"male","activity":"light"}`, second.Value, origin, 200)
	request("POST", "/api/coach", `{"confirmed":false}`, second.Value, origin, 400)
	result := request("POST", "/api/coach", `{"confirmed":true}`, second.Value, origin, 200)
	if !strings.Contains(result.Body.String(), `"kcal":2800`) || !strings.Contains(result.Body.String(), `"fromAi":true`) {
		t.Fatalf("coach did not return the checked estimate: %s", result.Body)
	}
	request("POST", "/api/coach", `{"confirmed":true}`, second.Value, origin, 200)
	if calls != 3 {
		t.Fatalf("daily coaching request was charged twice: %d", calls)
	}
	if got := request("GET", "/api/me", "", second.Value, "", 200).Body.String(); !strings.Contains(got, `"kcal":2000`) {
		t.Fatal("coaching changed targets without confirmation")
	}
	if got := request("GET", weekURL, "", second.Value, "", 200).Body.String(); !strings.Contains(got, `"hasActivity":true`) {
		t.Fatalf("week does not expose activity-only state: %s", got)
	}
	request("POST", weekURL, "", second.Value, origin, 200)
	if calls != 4 {
		t.Fatalf("activity-only week was not analyzed: %d", calls)
	}
	memoryPath := "/api/assistant/memory"
	request("GET", memoryPath, "", "", "", 401)
	if got := request("GET", memoryPath, "", second.Value, "", 200).Body.String(); !strings.Contains(got, "завершённой активности") || !strings.Contains(got, "2026-11-30") {
		t.Fatalf("weekly analysis did not save its memory: %s", got)
	}
	if got := request("GET", memoryPath, "", session, "", 200).Body.String(); !strings.Contains(got, "записи о питании") || strings.Contains(got, "завершённой активности") {
		t.Fatalf("accounts must have separate assistant memories: %s", got)
	}
	request("DELETE", memoryPath, "", second.Value, origin, 200)
	request("POST", weekURL, "", second.Value, origin, 200)
	if got := request("GET", memoryPath, "", second.Value, "", 200).Body.String(); !strings.Contains(got, `"summary":""`) || calls != 4 {
		t.Fatalf("a cached analysis restored cleared memory or triggered a new provider call: %s", got)
	}
	request("DELETE", activityItem, "", second.Value, origin, 204)
	if got := request("GET", weekURL, "", second.Value, "", 200).Body.String(); !strings.Contains(got, `"insight":null`) {
		t.Fatal("activity change did not invalidate the weekly insight")
	}

	{
		table := "/api/table?date=2026-12-05&tz=Asia%2FVladivostok"
		avatar1 := "/api/avatars/1"
		private := request("GET", table, "", session, "", 200)
		if !strings.Contains(private.Body.String(), `"participating":false`) || strings.Contains(private.Body.String(), "Яйца") {
			t.Fatal("private account showed a meal")
		}
		request("GET", table, "", "", "", 401)
		request("PUT", "/api/profile", `{"displayName":" ","shareDiary":true}`, session, origin, 400)

		var pixels bytes.Buffer
		if err := jpeg.Encode(&pixels, image.NewRGBA(image.Rect(0, 0, avatarSize, avatarSize)), nil); err != nil {
			t.Fatal(err)
		}
		avatarForm := `{"image":"data:image/jpeg;base64,` + base64.StdEncoding.EncodeToString(pixels.Bytes()) + `"}`
		request("PUT", "/api/profile/avatar", `{"image":"data:image/svg+xml;base64,AAAA"}`, session, origin, 400)
		request("PUT", "/api/profile/avatar", avatarForm, session, origin, 200)
		ownPhoto := request("GET", avatar1, "", session, "", 200)
		if ownPhoto.Header().Get("Content-Type") != "image/jpeg" || ownPhoto.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("private JPEG headers missing")
		}
		request("GET", avatar1, "", "", "", 401)
		request("GET", avatar1, "", second.Value, "", 404)

		firstProfile := request("PUT", "/api/profile", `{"displayName":"Повар","shareDiary":true}`, session, origin, 200)
		if !strings.Contains(firstProfile.Body.String(), avatar1+"?v=1") {
			t.Fatal("profile update lost existing avatar")
		}
		request("GET", avatar1, "", second.Value, "", 404)
		request("GET", "/api/comments/1", "", second.Value, "", 404)
		request("PUT", "/api/profile", `{"displayName":"Гость","shareDiary":true}`, second.Value, origin, 200)
		request("GET", avatar1, "", second.Value, "", 200)
		light := strings.NewReplacer(`"name":"Яйца"`, `"name":"Йогурт"`, `"kcal":220`, `"kcal":60`).Replace(entry)
		request("POST", "/api/meals", light, second.Value, origin, 201)
		request("POST", "/api/meals", strings.Replace(light, "2026-12-04T22:00:00Z", "2026-12-03T22:00:00Z", 1), second.Value, origin, 201)

		shared := request("GET", table, "", session, "", 200).Body.Bytes()
		var board struct {
			Participating bool
			Members       []tableMember
		}
		if err := json.Unmarshal(shared, &board); err != nil {
			t.Fatal(err)
		}
		if !board.Participating || len(board.Members) != 2 || board.Members[0].Name != "Гость" ||
			board.Members[0].Rank != 1 || board.Members[0].Days != 2 || board.Members[0].Kcal != 60 ||
			len(board.Members[0].Meals) != 1 || board.Members[0].Meals[0].Name != "Йогурт" ||
			board.Members[1].Rank != 2 || board.Members[1].Kcal != 220 || !board.Members[1].Own ||
			strings.Contains(string(shared), "@example.test") {
			t.Fatalf("incorrect table: %s", shared)
		}
		const commentPath = "/api/comments/1"
		request("GET", commentPath, "", "", "", 401)
		request("POST", commentPath, `{"body":"   "}`, second.Value, origin, 400)
		request("POST", commentPath, `{"body":"Выглядит вкусно!"}`, second.Value, origin, 204)
		request("POST", commentPath, `{"body":"Добавь рецепт"}`, second.Value, origin, 204)
		start := commentWeek(time.Now(), a.commentZone)
		var expired int64
		if err := db.QueryRow(ctx, `
         INSERT INTO comments(recipient_id,author_id,created_at,body) VALUES(1,2,$1,'Вчерашняя неделя') RETURNING id
        `, start.Add(-time.Second)).Scan(&expired); err != nil {
			t.Fatal(err)
		}
		thread := request("GET", commentPath, "", session, "", 200).Body.Bytes()
		var replies struct {
			ClearsAt time.Time
			Comments []foodComment
		}
		if err := json.Unmarshal(thread, &replies); err != nil {
			t.Fatal(err)
		}
		if len(replies.Comments) != 2 || replies.Comments[0].Author != "Гость" || replies.Comments[0].Body != "Выглядит вкусно!" ||
			!replies.Comments[0].CanDelete || !replies.ClearsAt.Equal(start.AddDate(0, 0, 7)) {
			t.Fatalf("unexpected current comment thread: %s", thread)
		}
		request("DELETE", fmt.Sprintf("%s/%d", commentPath, expired), "", session, origin, 404)
		if err := a.purgeComments(ctx, start); err != nil {
			t.Fatal(err)
		}
		var remaining int
		if err := db.QueryRow(ctx, "SELECT count(*) FROM comments").Scan(&remaining); err != nil || remaining != 2 {
			t.Fatalf("purge removed the wrong rows: %d, %v", remaining, err)
		}
		other := request("POST", "/api/register", strings.Replace(credentials, "a@example", "c@example", 1), "", origin, 200).Result().Cookies()[0]
		request("PUT", "/api/profile", `{"displayName":"Читатель","shareDiary":true}`, other.Value, origin, 200)
		request("GET", commentPath, "", other.Value, "", 200)
		firstReply := fmt.Sprintf("%s/%d", commentPath, replies.Comments[0].ID)
		secondReply := fmt.Sprintf("%s/%d", commentPath, replies.Comments[1].ID)
		request("DELETE", firstReply, "", other.Value, origin, 404)
		request("DELETE", firstReply, "", second.Value, origin, 204)
		request("DELETE", secondReply, "", session, origin, 204)
		request("POST", commentPath, `{"body":"До следующей недели"}`, second.Value, origin, 204)
		request("PUT", "/api/profile", `{"displayName":"Повар","shareDiary":false}`, session, origin, 200)
		request("GET", avatar1, "", second.Value, "", 404)
		request("GET", commentPath, "", second.Value, "", 404)
		request("POST", commentPath, `{"body":"Закрытый дневник"}`, second.Value, origin, 404)
		after := request("GET", table, "", second.Value, "", 200).Body.String()
		if strings.Contains(after, "Яйца") || strings.Contains(after, "Повар") {
			t.Fatal("opted-out account remains visible")
		}
		request("GET", avatar1, "", session, "", 200)
		request("DELETE", "/api/profile/avatar", "", session, origin, 204)
		request("GET", avatar1, "", session, "", 404)
		request("PUT", "/api/profile/avatar", avatarForm, session, origin, 200)
		if p := request("GET", "/api/profile", "", session, "", 200).Body.String(); !strings.Contains(p, avatar1+"?v=2") {
			t.Fatalf("updating the avatar must change its URL: %s", p)
		}
	}

	updated := strings.Replace(entry, `"kcal":220`, `"kcal":240`, 1)
	request("PUT", "/api/meals/1", updated, session, origin, 200)
	if stats := request("GET", weekURL, "", session, "", 200); !strings.Contains(stats.Body.String(), `"insight":null`) {
		t.Fatal("changed meals should invalidate the insight")
	}
	request("DELETE", "/api/meals/1", "", session, origin, 204)
	t.Run("recipes and planned meals", func(t *testing.T) {
		product := request("GET", "/api/products/3017620422003", "", session, "", 200)
		if !strings.Contains(product.Body.String(), `"kcal":539`) || !strings.Contains(product.Body.String(), `"carbs":57.5`) {
			t.Fatalf("incorrect nutrition from product database: %s", product.Body)
		}
		if got := request("GET", "/api/products/036000291452", "", session, "", 200).Body.String(); !strings.Contains(got, "0036000291452") {
			t.Fatalf("UPC-A was not matched to its padded equivalent: %s", got)
		}
		request("GET", "/api/products/3017620422004", "", session, "", 400)
		request("GET", "/api/products/3017620422003", "", "", "", 401)

		recipe := `{"name":"Каша","ingredients":"100 г овсянки","method":"Сварить","source":"https://example.test/recipe","servings":2,"hasNutrition":true,"grams":400,"kcal":380,"protein":12,"fat":7,"carbs":65}`
		request("POST", "/api/recipes", strings.Replace(recipe, "100 г овсянки", "", 1), session, origin, 400)
		request("POST", "/api/recipes", recipe, session, origin, 201)
		request("PUT", "/api/recipes/1", recipe, second.Value, origin, 404)
		request("PUT", "/api/recipes/1", strings.Replace(recipe, "380", "390", 1), session, origin, 200)
		if got := strings.TrimSpace(request("GET", "/api/recipes", "", second.Value, "", 200).Body.String()); got != "[]" {
			t.Fatalf("one account can see another account's recipes: %s", got)
		}

		planned := `{"kind":"lunch","eatenAt":"2027-01-19T02:00:00Z","name":"Каша","grams":200,"kcal":195,"protein":6,"fat":3.5,"carbs":32.5}`
		day := "?date=2027-01-19&tz=Asia%2FVladivostok"
		request("POST", "/api/plan", planned, session, origin, 201)
		request("PUT", "/api/plan/1", planned, session, origin, 200)
		request("DELETE", "/api/recipes/1", "", session, origin, 204)
		if got := request("GET", "/api/plan"+day, "", session, "", 200).Body.String(); !strings.Contains(got, `"kcal":195`) {
			t.Fatalf("planned portion should survive recipe deletion: %s", got)
		}
		if got := strings.TrimSpace(request("GET", "/api/meals"+day, "", session, "", 200).Body.String()); got != "[]" {
			t.Fatalf("planned meal was counted as eaten: %s", got)
		}
		request("POST", "/api/plan/1/eat", "", second.Value, origin, 404)
		request("POST", "/api/plan/1/eat", "", session, origin, 201)
		request("POST", "/api/plan/1/eat", "", session, origin, 404)
		var result []meal
		if err := json.Unmarshal(request("GET", "/api/meals"+day, "", session, "", 200).Body.Bytes(), &result); err != nil || len(result) != 1 || result[0].Kcal != 195 {
			t.Fatalf("expected one transferred meal, got %+v (%v)", result, err)
		}
	})
	chosen := request("GET", "/api/products/4607175484688", "", session, "", 200)
	if body := chosen.Body.String(); !strings.Contains(body, `"provider":"perek"`) || !strings.Contains(body, `"carbs":0`) || strings.Contains(body, "test-catalog-key") {
		t.Fatalf("unexpected barcode result: %s", body)
	}
	byName := request("GET", "/api/products/search?q=%D0%A1%D0%B0%D0%B9%D1%80%D0%B0+%2B+%D1%81%D0%BE%D0%BB%D1%8C", "", session, "", 200)
	if body := byName.Body.String(); !strings.Contains(body, `"similar":true`) || !strings.Contains(body, "Сайра") || strings.Contains(body, "Неполная карточка") {
		t.Fatalf("name search should show complete cards only: %s", body)
	}
	request("GET", "/api/products/search?q=a", "", session, "", 400)
	request("GET", "/api/products/search?q=nutella", "", "", "", 401)
	labelUser := request("POST", "/api/register", strings.Replace(credentials, "a@example", "d@example", 1), "", origin, 200).Result().Cookies()[0]
	request("POST", "/api/label", `{"name":"Товар","image":"invalid"}`, labelUser.Value, origin, 400)
	label := request("POST", "/api/label", `{"name":"Товар","image":"data:image/jpeg;base64,/9j/4AAQ"}`, labelUser.Value, origin, 200)
	if body := label.Body.String(); !strings.Contains(body, `"unit":"мл"`) || !strings.Contains(body, `"kcal":40`) || !strings.Contains(body, `"receipt"`) {
		t.Fatalf("label did not convert kJ to kcal: %s", body)
	}
	request("POST", "/api/label", `{"name":"Нечитаемая","image":"data:image/jpeg;base64,/9j/4AAQ"}`, labelUser.Value, origin, 422)
	// Allow one additional billed fixture after the existing quota checks.
	a.aiPerUser++
	a.aiGlobal++
	partial := request("POST", "/api/label", `{"name":"Частичная","image":"data:image/jpeg;base64,/9j/4AAQ"}`, labelUser.Value, origin, 200)
	var partialData map[string]any
	if err := json.Unmarshal(partial.Body.Bytes(), &partialData); err != nil || partialData["status"] != "partial" || partialData["note"] != "На 100 мл видно 3 г белка." || partialData["name"] != "Кефир" || partialData["receipt"] == nil || partialData["kcal"] != nil {
		t.Fatalf("incomplete label lost its evidence or fabricated totals: %s", partial.Body)
	}

	t.Run("saved product uses local nutrition across equivalent scans", func(t *testing.T) {
		const cardMeal = `{"kind":"snack","eatenAt":"2026-02-01T10:00:00Z","name":"Кефир","grams":0,"kcal":125,"fat":5,"protein":7.5,"carbs":12.5,"product":{"barcode":"036000291452","name":"Кефир","unit":"мл","provider":"web","kcal":50,"protein":3,"fat":2,"carbs":5}}`
		request("POST", "/api/meals", cardMeal, session, origin, 201)
		request("POST", "/api/meals", cardMeal, session, origin, 201)
		original := a.provider
		a.provider = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
			t.Error("saved lookup contacted external provider")
			return nil, fmt.Errorf("unexpected external call")
		})}
		func() {
			defer func() { a.provider = original }()
			var product productView
			result := request("GET", "/api/products/00036000291452", "", second.Value, "", 200)
			if err := json.Unmarshal(result.Body.Bytes(), &product); err != nil || !product.Saved || product.Unit != "мл" || product.Kcal != 50 {
				t.Fatalf("unexpected saved card: %s", result.Body)
			}
			found := request("GET", "/api/products/search?q=Кефир", "", second.Value, "", 200)
			if strings.Count(found.Body.String(), `"saved":true`) != 1 {
				t.Fatalf("expected one personal card: %s", found.Body)
			}
		}()
		request("POST", "/api/meals", cardMeal, second.Value, origin, 201)
		request("POST", "/api/meals", strings.Replace(cardMeal, "036000291452", "036000291453", 1), session, origin, 400)
	})
	testTrackerAndPush(t, ctx, a, request, session, second.Value)
	testHealthLog(t, ctx, a, request, session, second.Value)
	testPrivateChats(t, ctx, a, request, session, second.Value, labelUser.Value)
	testPersonalHealthAnalysis(t, a, request, second.Value, labelUser.Value)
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

func TestCommentWeekBoundary(t *testing.T) {
	zone := time.FixedZone(commentTimeZone, 10*60*60)
	monday := time.Date(2026, time.December, 7, 0, 0, 0, 0, zone)
	if got := commentWeek(monday.Add(-time.Second), zone); !got.Equal(monday.AddDate(0, 0, -7)) {
		t.Fatalf("Sunday goes to the previous week: %s", got)
	}
	if got := commentWeek(monday, zone); !got.Equal(monday) {
		t.Fatalf("Monday midnight starts a new week: %s", got)
	}
}

func TestGoalCalculation(t *testing.T) {
	p := coachingProfile{Aim: "maintain", Age: 32, Weight: 78, Height: 180, Formula: "male", Activity: "light"}
	target, reason := calculateGoals(p)
	if reason != "" || target != (goals{Kcal: 2800, Protein: 140, Fat: 93, Carbs: 351}) {
		t.Fatalf("bad estimate: %+v %s", target, reason)
	}
	p.Aim = "lose"
	lighter, reason := calculateGoals(p)
	if reason != "" || lighter.Kcal != 2600 {
		t.Fatalf("unexpected cautious loss estimate: %+v %s", lighter, reason)
	}
	p.Weight = 51
	if _, reason := calculateGoals(p); reason == "" {
		t.Fatal("underweight calculation should be unavailable")
	}
	p.Weight = 78
	p.Age = 17
	if _, reason := calculateGoals(p); reason == "" {
		t.Fatal("minor must not receive a suggestion")
	}
}

func testTrackerAndPush(t *testing.T, ctx context.Context, a *app, request func(string, string, string, string, string, int) *httptest.ResponseRecorder, session, other string) {
	t.Helper()
	if err := a.loadPushIdentity(ctx); err != nil {
		t.Fatal(err)
	}
	firstKey := a.push.public
	if err := a.loadPushIdentity(ctx); err != nil || firstKey == "" || firstKey != a.push.public {
		t.Fatalf("VAPID identity must survive reload: %v", err)
	}

	origin := a.origin
	request("GET", "/api/tracker", "", "", "", 401)
	request("POST", "/api/tracker", `{"kind":"note","title":"Private","day":"2026-12-01"}`, session, origin, 400)
	note := request("POST", "/api/tracker", `{"kind":"note","title":"Private","body":"Personal text"}`, session, origin, 201)
	var item trackerItem
	if err := json.Unmarshal(note.Body.Bytes(), &item); err != nil || item.ID == "" || item.Day != nil || item.Steps == nil {
		t.Fatalf("unexpected note: %s (%v)", note.Body, err)
	}
	request("PUT", "/api/tracker/"+item.ID, `{"kind":"note","title":"Someone else's note"}`, other, origin, 404)
	request("DELETE", "/api/tracker/"+item.ID, "", other, origin, 404)
	if got := strings.TrimSpace(request("GET", "/api/tracker", "", other, "", 200).Body.String()); got != "[]" {
		t.Fatalf("private records leaked: %s", got)
	}
	request("DELETE", "/api/tracker/"+item.ID, "", session, origin, 200)

	_, browserKey, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		t.Fatal(err)
	}
	request("PUT", "/api/push/subscription", `{"endpoint":"https://127.0.0.1/token"}`, session, origin, 400)
	subscription := fmt.Sprintf(`{"endpoint":"https://fcm.googleapis.com/fcm/send/testing","keys":{"p256dh":%q,"auth":"AAECAwQFBgcICQoLDA0ODw"}}`, browserKey)
	request("PUT", "/api/push/subscription", subscription, session, origin, 200)

	const workout = `{"kind":"workout","title":"Private workout","day":"2026-12-03","minutes":35,"steps":[{"label":"Squats","done":true}]`
	old := time.Now().Add(-time.Minute).UTC()
	payload := workout + fmt.Sprintf(`,"reminder":%q}`, old.Format(time.RFC3339))
	result := request("POST", "/api/tracker", payload, session, origin, 201)
	if err := json.Unmarshal(result.Body.Bytes(), &item); err != nil || item.Day == nil || *item.Day != "2026-12-03" || len(item.Steps) != 1 || !item.Steps[0].Done {
		t.Fatalf("bad workout round-trip: %s (%v)", result.Body, err)
	}
	completed := request("POST", "/api/tracker", workout+fmt.Sprintf(`,"reminder":%q,"done":true,"body":"Note to delete"}`, old.Format(time.RFC3339)), session, origin, 201)
	var completedItem trackerItem
	if err := json.Unmarshal(completed.Body.Bytes(), &completedItem); err != nil || completedItem.CompletedAt == nil {
		t.Fatalf("completed workout is missing: %s (%v)", completed.Body, err)
	}
	foodActivityPath := "/api/activity?date=" + completedItem.CompletedAt.UTC().Format(time.DateOnly)
	if got := request("GET", foodActivityPath, "", session, "", 200).Body.String(); !strings.Contains(got, "Note to delete") || !strings.Contains(got, `"fromDiary":false`) {
		t.Fatalf("completed tracker workout missing from food diary: %s", got)
	}
	request("DELETE", "/api/activity/"+completedItem.ID, "", session, origin, 204)
	if got := request("GET", foodActivityPath, "", session, "", 200).Body.String(); strings.Contains(got, "Note to delete") || !strings.Contains(got, "Private workout") {
		t.Fatalf("deleting an attached note must preserve the workout: %s", got)
	}
	request("POST", "/api/tracker", workout+fmt.Sprintf(`,"reminder":%q}`, old.Format(time.RFC3339)), other, origin, 201)

	calls := 0
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.Host != "fcm.googleapis.com" || r.Header.Get("Authorization") == "" || r.Header.Get("Content-Encoding") != "aes128gcm" {
			t.Errorf("wrong push request: %s", r.URL.Host)
		}
		return &http.Response{StatusCode: 201, Body: io.NopCloser(strings.NewReader(""))}, nil
	})}
	deliver := func(want int) {
		t.Helper()
		if err := a.deliverReminders(ctx, client); err != nil || calls != want {
			t.Fatalf("sent %d push requests, want %d (%v)", calls, want, err)
		}
	}
	deliver(1)
	deliver(1)
	request("PUT", "/api/tracker/"+item.ID, workout+fmt.Sprintf(`,"reminder":%q}`, old.Add(-time.Minute).Format(time.RFC3339)), session, origin, 200)
	deliver(2)
	request("DELETE", "/api/push/subscription", subscription, session, origin, 200)
	deliver(2)
	var owner account
	if err := a.db.QueryRow(ctx, "SELECT id FROM accounts WHERE email='a@example.test'").Scan(&owner.ID); err != nil {
		t.Fatal(err)
	}
	weekStart := completedItem.CompletedAt.UTC().Truncate(24 * time.Hour)
	workouts, err := a.activityContext(ctx, owner, weekStart)
	if err != nil || !strings.Contains(workouts, "выполнено активностей: 1, указано минут: 35") || strings.Contains(workouts, "Private") {
		t.Fatalf("weekly context must use only aggregates for workouts: %q (%v)", workouts, err)
	}
}
