package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
)

func TestSleepDuration(t *testing.T) {
	for _, test := range []struct {
		bed, wake string
		want      int
		ok        bool
	}{
		{"23:15", "07:00", 465, true},
		{"06:00", "12:00", 360, true},
		{"00:00", "00:00", 0, false},
		{"8:20", "12:00", 0, false},
		{"22:00", "24:00", 0, false},
	} {
		got, ok := sleepDuration(test.bed, test.wake)
		if got != test.want || ok != test.ok {
			t.Errorf("%s to %s: got %d,%v, want %d,%v", test.bed, test.wake, got, ok, test.want, test.ok)
		}
	}
}

func testHealthLog(t *testing.T, ctx context.Context, a *app, request func(string, string, string, string, string, int) *httptest.ResponseRecorder, session, other string) {
	t.Helper()
	now := time.Now().UTC()
	date := now.Format(time.DateOnly)
	base := "/api/health-log"
	day := "?tz=UTC&date=" + date
	previous := "?tz=UTC&date=" + now.AddDate(0, 0, -1).Format(time.DateOnly)
	state := func(r *httptest.ResponseRecorder) healthState {
		t.Helper()
		var value healthState
		if err := json.Unmarshal(r.Body.Bytes(), &value); err != nil {
			t.Fatalf("invalid health state: %s (%v)", r.Body, err)
		}
		return value
	}
	put := func(path, body string) healthState {
		t.Helper()
		return state(request("PUT", base+path+day, body, session, a.origin, 200))
	}

	request("GET", base+day, "", "", "", 401)
	request("PUT", base+"/sleep"+day, `{"bed":"23:30","wake":"23:30"}`, session, a.origin, 400)
	got := put("/defaults", `{"bed":"23:30","wake":"07:00"}`)
	if got.Sleep != nil || got.Defaults.Wake != "07:00" || got.Reminder.Enabled || got.Reminder.Zone != "UTC" {
		t.Fatalf("unexpected default state: %+v", got)
	}
	got = put("/sleep", `{"bed":"23:30","wake":"07:00"}`)
	if got.Sleep == nil || got.Sleep.Minutes != 450 || got.Sleep.Bed != "23:30" {
		t.Fatalf("overnight sleep did not round-trip: %+v", got.Sleep)
	}
	got = put("/wellbeing", `{"note":"Personal wellbeing note"}`)
	if got.Wellbeing != "Personal wellbeing note" || got.Sleep == nil {
		t.Fatalf("one entry overwrote the other: %+v", got)
	}
	isolation := state(request("GET", base+day, "", other, "", 200))
	if isolation.Wellbeing != "" || isolation.Sleep != nil || isolation.Defaults.Bed != "" {
		t.Fatalf("private health data crossed accounts: %+v", isolation)
	}
	got = put("/sleep", `{"bed":"","wake":""}`)
	if got.Sleep != nil || got.Wellbeing == "" || got.Defaults.Bed != "23:30" {
		t.Fatalf("clearing sleep affected other fields: %+v", got)
	}

	state(request("PUT", base+"/measurement"+previous, `{"weight":82.1,"height":179,"waist":85.5}`, session, a.origin, 200))
	got = put("/measurement", `{"weight":82.03,"height":null,"waist":null}`)
	if m := got.Measurement; m == nil || m.Weight == nil || *m.Weight != 82 || m.Height == nil || *m.Height != 179 ||
		m.Waist == nil || *m.Waist != 85.5 || got.RecordedMeasurement == nil || got.RecordedMeasurement.Height != nil || len(got.RecentMeasurements) != 2 {
		t.Fatalf("latest per-field and dated measurements diverged: %+v", got)
	}
	coaching := request("GET", "/api/coaching", "", session, "", 200)
	if raw := coaching.Body.String(); !strings.Contains(raw, `"height":179`) || !strings.Contains(raw, `"weight":82`) {
		t.Fatalf("coaching did not see diary measurements: %s", raw)
	}
	got = put("/measurement", `{"weight":null,"height":null,"waist":null}`)
	if m := got.Measurement; m == nil || m.Weight == nil || *m.Weight != 82.1 || got.RecordedMeasurement != nil || len(got.RecentMeasurements) != 1 {
		t.Fatalf("deleting latest data didn't restore the previous real measurement: %+v", got)
	}
	state(request("PUT", base+"/measurement"+previous, `{"weight":null,"height":null,"waist":null}`, session, a.origin, 200))

	_, browserKey, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		t.Fatal(err)
	}
	subscription := fmt.Sprintf(`{"endpoint":"https://fcm.googleapis.com/fcm/send/measurement-testing","keys":{"p256dh":%q,"auth":"AAECAwQFBgcICQoLDA0ODw"}}`, browserKey)
	request("PUT", "/api/push/subscription", subscription, session, a.origin, 200)
	due := now.Add(-2 * time.Minute)
	weekday := (int(due.Weekday())+6)%7 + 1
	config := fmt.Sprintf(`{"enabled":true,"weekday":%d,"time":%q,"zone":"UTC"}`, weekday, due.Format("15:04"))
	got = put("/reminder", config)
	if !got.Reminder.Enabled || got.Reminder.Weekday != weekday {
		t.Fatalf("weekly reminder settings missing: %+v", got.Reminder)
	}
	if _, err := a.db.Exec(ctx, "UPDATE health_preferences SET reminder_updated_at=now()-interval '10 minutes'"); err != nil {
		t.Fatal(err)
	}
	calls := 0
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.Path != "/fcm/send/measurement-testing" || r.Header.Get("Content-Encoding") != "aes128gcm" {
			t.Errorf("unexpected measurement push request: %s", r.URL)
		}
		return &http.Response{StatusCode: http.StatusCreated, Body: io.NopCloser(strings.NewReader(""))}, nil
	})}
	deliver := func(want int) {
		t.Helper()
		if err := a.deliverMeasurementReminders(ctx, client); err != nil || calls != want {
			t.Fatalf("delivered %d measurement pushes, want %d (%v)", calls, want, err)
		}
	}
	request("PUT", "/api/push/preferences", `{"chats":false,"comments":false,"reminders":false}`, session, a.origin, 200)
	deliver(0)
	request("PUT", "/api/push/preferences", `{"chats":false,"comments":false,"reminders":true}`, session, a.origin, 200)
	deliver(1)
	deliver(1)
	request("DELETE", "/api/push/subscription", subscription, session, a.origin, 200)
	request("PUT", "/api/push/subscription", subscription, session, a.origin, 200)
	deliver(1)
	request("DELETE", "/api/push/subscription", subscription, session, a.origin, 200)
}
