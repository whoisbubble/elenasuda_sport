package main

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
)

type assistantMemoryState struct {
	Summary   string  `json:"summary"`
	WeekStart *string `json:"weekStart"`
}

func (a *app) loadAssistantMemory(ctx context.Context, user account) (assistantMemoryState, error) {
	var memory assistantMemoryState
	err := a.db.QueryRow(ctx, `
		SELECT summary,to_char(week_start,'YYYY-MM-DD') FROM assistant_memory WHERE account_id=$1
	`, user.ID).Scan(&memory.Summary, &memory.WeekStart)
	if errors.Is(err, pgx.ErrNoRows) {
		return assistantMemoryState{}, nil
	}
	return memory, err
}

func (a *app) assistantMemory(w http.ResponseWriter, r *http.Request, user account) {
	if r.Method == http.MethodDelete {
		// Record when the user cleared memory so in-flight analysis cannot restore it.
		_, err := a.db.Exec(r.Context(), `
			INSERT INTO assistant_memory(account_id) VALUES($1)
			ON CONFLICT (account_id) DO UPDATE SET summary='',week_start=NULL,updated_at=clock_timestamp()
		`, user.ID)
		if err != nil {
			unexpected(w, err)
			return
		}
		send(w, 200, assistantMemoryState{})
		return
	}
	memory, err := a.loadAssistantMemory(r.Context(), user)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, memory)
}
