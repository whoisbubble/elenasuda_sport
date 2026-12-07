package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	webpush "github.com/SherClockHolmes/webpush-go"
)

func testPrivateChats(t *testing.T, ctx context.Context, a *app, request func(string, string, string, string, string, int) *httptest.ResponseRecorder, first, second, outsider string) {
	t.Helper()
	origin := a.origin
	request("GET", "/api/chats", "", "", "", 401)
	request("PUT", "/api/profile", `{"displayName":"Повар","shareDiary":true}`, first, origin, 200)
	for _, person := range []struct{ cookie, email string }{{second, "b@example.test"}, {outsider, "d@example.test"}} {
		request("PUT", "/api/profile", `{"displayName":"Гость","shareDiary":true}`, person.cookie, origin, 200)
	}
	var one, two int64
	if err := a.db.QueryRow(ctx, "SELECT id FROM accounts WHERE email='a@example.test'").Scan(&one); err != nil {
		t.Fatal(err)
	}
	if err := a.db.QueryRow(ctx, "SELECT id FROM accounts WHERE email='b@example.test'").Scan(&two); err != nil {
		t.Fatal(err)
	}
	threadOne := "/api/chats/" + strconv.FormatInt(one, 10)
	threadTwo := "/api/chats/" + strconv.FormatInt(two, 10)
	if got := request("GET", "/api/chats?q=%D0%93%D0%BE%D1%81", "", first, "", 200).Body.String(); !strings.Contains(got, "Гость") || strings.Contains(got, "@example.test") {
		t.Fatalf("contact search revealed wrong data: %s", got)
	}
	defaults := request("GET", "/api/push/preferences", "", first, "", 200).Body.String()
	if !strings.Contains(defaults, `"chats":false`) || !strings.Contains(defaults, `"reminders":true`) {
		t.Fatalf("existing opt-in should only cover reminders: %s", defaults)
	}

	_, browserKey, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		t.Fatal(err)
	}
	subscription := fmt.Sprintf(`{"endpoint":"https://fcm.googleapis.com/fcm/send/chat-testing","keys":{"p256dh":%q,"auth":"AAECAwQFBgcICQoLDA0ODw"}}`, browserKey)
	request("PUT", "/api/push/subscription", subscription, first, origin, 200)

	socialCalls := 0
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		socialCalls++
		if r.URL.Path != "/fcm/send/chat-testing" || r.Header.Get("Authorization") == "" || r.Header.Get("Content-Encoding") != "aes128gcm" {
			t.Errorf("unexpected social push request: %s", r.URL)
		}
		return &http.Response{StatusCode: http.StatusCreated, Body: io.NopCloser(strings.NewReader(""))}, nil
	})}
	deliver := func(want int) {
		t.Helper()
		if err := a.deliverSocialPush(ctx, client); err != nil || socialCalls != want {
			t.Fatalf("delivered %d social pushes, want %d (%v)", socialCalls, want, err)
		}
	}
	const firstMessage = `{"body":"Private message A","requestId":"bd41a6cb-5e66-4a2d-a72d-9f62e5df0a57"}`
	const secondMessage = `{"body":"Private message B","requestId":"9e439932-5387-4b08-88eb-f9ea379c8fe1"}`
	var firstReply chatMessage
	if err := json.Unmarshal(request("POST", threadOne, firstMessage, second, origin, 201).Body.Bytes(), &firstReply); err != nil {
		t.Fatal(err)
	}
	deliver(0)
	request("PUT", "/api/push/preferences", `{"chats":true,"comments":true,"reminders":false}`, first, origin, 200)
	var secondReply chatMessage
	if err := json.Unmarshal(request("POST", threadOne, secondMessage, second, origin, 201).Body.Bytes(), &secondReply); err != nil {
		t.Fatal(err)
	}
	var retry chatMessage
	if err := json.Unmarshal(request("POST", threadOne, secondMessage, second, origin, 201).Body.Bytes(), &retry); err != nil || secondReply.ID != retry.ID {
		t.Fatalf("network retry created a duplicate: %#v %#v (%v)", secondReply, retry, err)
	}
	request("POST", "/api/comments/"+strconv.FormatInt(one, 10), `{"body":"Public comment"}`, second, origin, 204)
	deliver(2)
	deliver(2)

	if got := request("GET", "/api/chats/unread", "", first, "", 200).Body.String(); !strings.Contains(got, `"unread":2`) {
		t.Fatalf("recipient's unread count missing: %s", got)
	}
	if got := request("GET", threadTwo+"?after="+firstReply.ID, "", first, "", 200).Body.String(); strings.Contains(got, "Private message A") || !strings.Contains(got, "Private message B") {
		t.Fatalf("unexpected incremental message result: %s", got)
	}
	for _, path := range []string{"/api/chats", threadOne, threadTwo} {
		if got := request("GET", path, "", outsider, "", 200).Body.String(); strings.Contains(got, "Private message") {
			t.Fatalf("unrelated account can see a private conversation via %s", path)
		}
	}
	read := fmt.Sprintf(`{"through":%q}`, secondReply.ID)
	if got := request("PUT", threadTwo+"/read", read, outsider, origin, 200).Body.String(); !strings.Contains(got, `"changed":false`) {
		t.Fatalf("unrelated account changed another owner's read state: %s", got)
	}
	request("PUT", threadTwo+"/read", read, first, origin, 200)
	if got := request("GET", "/api/chats/unread", "", first, "", 200).Body.String(); !strings.Contains(got, `"unread":0`) {
		t.Fatalf("unread count after receiving: %s", got)
	}

	request("PUT", "/api/profile", `{"displayName":"Повар","shareDiary":false}`, first, origin, 200)
	if got := request("GET", threadOne, "", second, "", 200).Body.String(); !strings.Contains(got, "Private message A") {
		t.Fatalf("existing private dialog lost when closing food diary: %s", got)
	}
	request("GET", threadOne, "", outsider, "", 404)
}

func TestSocialNotificationsContainOnlyNamesAndRoutes(t *testing.T) {
	for _, test := range []struct {
		chat bool
		url  string
		body string
	}{
		{true, "/#chats/14", "Новое личное сообщение"},
		{false, "/#table/19/72", "Новый комментарий к дневнику"},
	} {
		d := socialPush{chat: test.chat, actorID: 14, recipientID: 19, sourceID: 72, sender: "Повар"}
		var payload map[string]string
		err := json.Unmarshal(d.payload(), &payload)
		if err != nil || payload["title"] != "Повар" || payload["url"] != test.url || payload["body"] != test.body || len(payload) != 4 {
			t.Fatalf("incorrect notification payload %v (%v)", payload, err)
		}
	}
}
