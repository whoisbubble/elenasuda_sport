package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func testPersonalHealthAnalysis(t *testing.T, a *app, request func(string, string, string, string, string, int) *httptest.ResponseRecorder, session, other string) {
	t.Helper()
	now := time.Now().UTC()
	date := now.Format(time.DateOnly)
	params := "?date=" + date + "&tz=UTC"
	request("PUT", "/api/health-log/sleep"+params, `{"bed":"23:00","wake":"07:00"}`, session, a.origin, 200)
	request("PUT", "/api/health-log/wellbeing"+params, `{"note":"private-wellbeing-test"}`, session, a.origin, 200)
	request("PUT", "/api/assistant/profile", `{"context":"prefers morning routines","shareWellbeing":false}`, session, a.origin, 200)
	if raw := request("GET", "/api/assistant/profile", "", other, "", 200).Body.String(); strings.Contains(raw, "morning routines") {
		t.Fatalf("private assistant profile crossed accounts: %s", raw)
	}
	sessionProvider, userBudget, globalBudget := a.provider, a.aiPerUser, a.aiGlobal
	defer func() { a.provider, a.aiPerUser, a.aiGlobal = sessionProvider, userBudget, globalBudget }()
	a.aiPerUser, a.aiGlobal = 20, 40
	calls := 0
	a.provider = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		var data struct {
			Instructions string `json:"instructions"`
			Input        []struct {
				Content []aiPart `json:"content"`
			} `json:"input"`
		}
		if err := json.NewDecoder(r.Body).Decode(&data); err != nil || len(data.Input) != 1 || len(data.Input[0].Content) != 1 {
			t.Fatalf("missing provider context: %+v (%v)", data, err)
		}
		body := data.Input[0].Content[0].Text
		want := []string{"\"sleep\"", "480"}
		var excluded []string
		answer := `{"advice":"Sleep recorded.","summary":"Keeps a sleep diary."}`
		switch calls {
		case 1:
			excluded = []string{"wellbeing", "private-wellbeing-test", "morning routines"}
		case 2:
			want = append(want, "morning routines")
			excluded = []string{"private-wellbeing-test"}
		case 3:
			want = append(want, "Keeps a sleep diary.", "morning routines")
			excluded = []string{"private-wellbeing-test"}
			answer = `{"answer":"You recorded one night."}`
		case 4:
			want = []string{"wellbeing", "private-wellbeing-test"}
		case 5:
			want = append(want, "private-wellbeing-test")
			answer = `{"answer":"You recorded one night and one note."}`
		default:
			t.Fatalf("unexpected additional provider call %d", calls)
		}
		for _, value := range want {
			if !strings.Contains(body, value) {
				t.Errorf("call %d missing %q in %s", calls, value, body)
			}
		}
		for _, value := range excluded {
			if strings.Contains(body, value) {
				t.Errorf("call %d included %q in %s", calls, value, body)
			}
		}
		output := fmt.Sprintf(`{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":%q}]}],"usage":{"input_tokens":100,"output_tokens":30}}`, answer)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(output))}, nil
	})}
	sleep := "/api/insights" + params + "&scope=sleep&period=day"
	overall := "/api/insights" + params + "&scope=overall&period=week"
	get := func(path, token string) string { return request("GET", path, "", token, "", 200).Body.String() }
	if body := get(sleep, session); !strings.Contains(body, `"hasData":true`) || !strings.Contains(body, `"insight":null`) {
		t.Fatalf("overview should show data without running DeepSeek: %s", body)
	}
	if body := get(sleep, other); !strings.Contains(body, `"hasData":false`) {
		t.Fatalf("sleep data crossed accounts: %s", body)
	}
	for i := 0; i < 2; i++ {
		request("POST", sleep, "", session, a.origin, 200)
	}
	if calls != 1 {
		t.Fatalf("sleep analysis charged %d calls", calls)
	}
	request("POST", overall, "", session, a.origin, 200)
	if raw := get("/api/assistant/memory", session); !strings.Contains(raw, "Keeps a sleep diary.") {
		t.Fatalf("overall analysis didn't save memory: %s", raw)
	}
	question := `{"mode":"health","question":"How did I sleep?"}`
	request("POST", "/api/assistant"+params, question, session, a.origin, 200)
	request("POST", "/api/insights"+params+"&scope=wellbeing&period=day", "", session, a.origin, 200)
	request("PUT", "/api/assistant/profile", `{"context":"prefers morning routines","shareWellbeing":true}`, session, a.origin, 200)
	request("POST", "/api/assistant"+params, question, session, a.origin, 200)
	request("DELETE", "/api/assistant/profile", "", session, a.origin, 200)
	if calls != 5 {
		t.Fatalf("expected 5 requests, got %d", calls)
	}
}
