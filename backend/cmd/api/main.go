package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	_ "time/tzdata"
)

//go:embed migrations/*.sql
var migrations embed.FS

type app struct {
	push                   pushIdentity
	commentZone            *time.Location
	provider               *http.Client
	weekInFlight           atomic.Int32
	authInFlight           atomic.Int32
	db                     *pgxpool.Pool
	origin, invite, apiKey string
	perekKey               string
	aiPerUser, aiGlobal    int
	peakOnly               bool
	authMu                 sync.Mutex
	authSince              time.Time
	authAttempts           int
}

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func limit(name string, fallback int) (int, error) {
	value, err := strconv.Atoi(env(name, strconv.Itoa(fallback)))
	if err != nil || value < 1 {
		return 0, fmt.Errorf("%s must be a positive integer", name)
	}
	return value, nil
}

func main() {
	if err := run(); err != nil {
		slog.Error("server stopped", "error", err)
		os.Exit(1)
	}
}

func run() error {
	commentZone, err := time.LoadLocation(commentTimeZone)
	if err != nil {
		return fmt.Errorf("load comment time zone: %w", err)
	}
	origin := strings.TrimRight(env("PUBLIC_ORIGIN", "http://localhost:3000"), "/")
	address, err := url.Parse(origin)
	if err != nil || (address.Scheme != "https" && address.Scheme != "http") || address.Hostname() == "" || address.Path != "" || address.User != nil || address.RawQuery != "" || address.Fragment != "" {
		return errors.New("invalid PUBLIC_ORIGIN")
	}
	if address.Scheme == "http" && address.Hostname() != "localhost" && address.Hostname() != "127.0.0.1" {
		return errors.New("PUBLIC_ORIGIN requires HTTPS for public hosts")
	}
	userLimit, err := limit("AI_REQUESTS_PER_USER_DAY", 12)
	if err != nil {
		return err
	}
	globalLimit, err := limit("AI_REQUESTS_GLOBAL_DAY", 40)
	if err != nil {
		return err
	}

	cfg, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil || os.Getenv("DATABASE_URL") == "" {
		return errors.New("configure DATABASE_URL")
	}
	cfg.MaxConns = 8
	cfg.MinConns = 0

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return fmt.Errorf("open postgres: %w", err)
	}
	defer db.Close()
	if err := migrate(ctx, db); err != nil {
		return fmt.Errorf("migrate postgres: %w", err)
	}

	api := &app{db: db, commentZone: commentZone, provider: newProviderClient(), origin: origin, invite: os.Getenv("REGISTRATION_CODE"), apiKey: os.Getenv("DEEPSEEK_API_KEY"), perekKey: strings.TrimSpace(os.Getenv("PEREK_API_KEY")), aiPerUser: userLimit, aiGlobal: globalLimit, peakOnly: os.Getenv("DEEPSEEK_PEAK_ONLY") == "true"}
	if err := api.loadPushIdentity(ctx); err != nil {
		return fmt.Errorf("prepare web push: %w", err)
	}
	server := &http.Server{Addr: env("LISTEN_ADDR", "127.0.0.1:8080"), Handler: api.routes(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 25 * time.Second, WriteTimeout: 65 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}
	signals, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	workerCtx, cancelWorker := context.WithCancel(signals)
	workerDone := make(chan struct{})
	go func() {
		defer close(workerDone)
		api.cleanComments(workerCtx)
	}()
	pushDone := make(chan struct{})
	go func() { defer close(pushDone); api.remind(workerCtx) }()
	defer func() {
		cancelWorker()
		<-pushDone
		<-workerDone
	}()
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		<-signals.Done()
		shutdown, done := context.WithTimeout(context.Background(), 50*time.Second)
		defer done()
		if err := server.Shutdown(shutdown); err != nil {
			slog.Error("shutdown", "error", err)
		}
	}()
	slog.Info("api listening", "address", server.Addr)
	err = server.ListenAndServe()
	if !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	<-stopped
	return nil
}

func migrate(ctx context.Context, db *pgxpool.Pool) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(1749300101)"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)"); err != nil {
			return err
		}
		entries, err := migrations.ReadDir("migrations")
		if err != nil {
			return err
		}
		for _, entry := range entries {
			var applied bool
			if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE name=$1)", entry.Name()).Scan(&applied); err != nil {
				return err
			}
			if applied {
				continue
			}
			sql, err := migrations.ReadFile("migrations/" + entry.Name())
			if err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, string(sql), pgx.QueryExecModeSimpleProtocol); err != nil {
				return fmt.Errorf("%s: %w", entry.Name(), err)
			}
			if _, err := tx.Exec(ctx, "INSERT INTO schema_migrations VALUES ($1)", entry.Name()); err != nil {
				return err
			}
		}
		return nil
	})
}

func (a *app) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := a.db.Ping(ctx); err != nil {
			fail(w, 503, "База данных недоступна.")
			return
		}
		send(w, 200, map[string]bool{"ok": true})
	})
	mux.HandleFunc("POST /api/login", a.auth(false))
	mux.HandleFunc("POST /api/register", a.auth(true))
	mux.HandleFunc("POST /api/logout", a.session(a.logout))
	mux.HandleFunc("GET /api/tracker", a.session(a.tracker))
	mux.HandleFunc("POST /api/tracker", a.session(a.saveTracker))
	mux.HandleFunc("PUT /api/tracker/{id}", a.session(a.saveTracker))
	mux.HandleFunc("DELETE /api/tracker/{id}", a.session(a.deleteTracker))
	mux.HandleFunc("GET /api/push/key", a.session(a.pushKey))
	mux.HandleFunc("PUT /api/push/subscription", a.session(a.savePush))
	mux.HandleFunc("DELETE /api/push/subscription", a.session(a.savePush))
	mux.HandleFunc("GET /api/chats", a.session(a.chats))
	mux.HandleFunc("GET /api/chats/unread", a.session(a.chatsUnread))
	mux.HandleFunc("GET /api/chats/{id}", a.session(a.chat))
	mux.HandleFunc("POST /api/chats/{id}", a.session(a.sendChat))
	mux.HandleFunc("PUT /api/chats/{id}/read", a.session(a.readChat))
	mux.HandleFunc("GET /api/push/preferences", a.session(a.pushPreferences))
	mux.HandleFunc("PUT /api/push/preferences", a.session(a.savePushPreferences))
	mux.HandleFunc("POST /api/assistant", a.session(a.assistant))
	mux.HandleFunc("POST /api/assistant/apply", a.session(a.applyAssistantPlan))
	mux.HandleFunc("GET /api/assistant/memory", a.session(a.assistantMemory))
	mux.HandleFunc("DELETE /api/assistant/memory", a.session(a.assistantMemory))
	mux.HandleFunc("GET /api/health-log", a.session(a.healthLog))
	mux.HandleFunc("PUT /api/health-log/{kind}", a.session(a.saveHealthLog))
	mux.HandleFunc("GET /api/assistant/profile", a.session(a.assistantProfile))
	mux.HandleFunc("PUT /api/assistant/profile", a.session(a.assistantProfile))
	mux.HandleFunc("DELETE /api/assistant/profile", a.session(a.assistantProfile))
	mux.HandleFunc("GET /api/insights", a.session(a.healthInsights))
	mux.HandleFunc("POST /api/insights", a.session(a.healthInsights))
	mux.HandleFunc("GET /api/me", a.session(a.me))
	mux.HandleFunc("GET /api/profile", a.session(a.profile))
	mux.HandleFunc("PUT /api/profile", a.session(a.saveProfile))
	mux.HandleFunc("PUT /api/profile/avatar", a.session(a.saveAvatar))
	mux.HandleFunc("DELETE /api/profile/avatar", a.session(a.removeAvatar))
	mux.HandleFunc("GET /api/avatars/{id}", a.session(a.avatar))
	mux.HandleFunc("GET /api/table", a.session(a.foodTable))
	mux.HandleFunc("GET /api/comments/{id}", a.session(a.thread))
	mux.HandleFunc("POST /api/comments/{id}", a.session(a.addComment))
	mux.HandleFunc("DELETE /api/comments/{id}/{comment}", a.session(a.deleteComment))
	mux.HandleFunc("PUT /api/goals", a.session(a.saveGoals))
	mux.HandleFunc("GET /api/coaching", a.session(a.coaching))
	mux.HandleFunc("PUT /api/coaching", a.session(a.saveCoaching))
	mux.HandleFunc("GET /api/coach", a.session(a.coach))
	mux.HandleFunc("POST /api/coach", a.session(a.askCoach))
	mux.HandleFunc("GET /api/activity", a.session(a.activities))
	mux.HandleFunc("POST /api/activity", a.session(a.saveActivity))
	mux.HandleFunc("PUT /api/activity/{id}", a.session(a.saveActivity))
	mux.HandleFunc("DELETE /api/activity/{id}", a.session(a.deleteActivity))
	mux.HandleFunc("GET /api/meals", a.session(a.meals))
	mux.HandleFunc("GET /api/meals/recent", a.session(a.recentMeals))
	mux.HandleFunc("POST /api/meals", a.session(a.saveMeal))
	mux.HandleFunc("PUT /api/meals/{id}", a.session(a.saveMeal))
	mux.HandleFunc("DELETE /api/meals/{id}", a.session(a.deleteMeal))
	mux.HandleFunc("GET /api/plan", a.session(a.meals))
	mux.HandleFunc("POST /api/plan", a.session(a.saveMeal))
	mux.HandleFunc("PUT /api/plan/{id}", a.session(a.saveMeal))
	mux.HandleFunc("DELETE /api/plan/{id}", a.session(a.deleteMeal))
	mux.HandleFunc("POST /api/plan/{id}/eat", a.session(a.eatPlannedMeal))
	mux.HandleFunc("GET /api/recipes", a.session(a.recipes))
	mux.HandleFunc("POST /api/recipes", a.session(a.saveRecipe))
	mux.HandleFunc("PUT /api/recipes/{id}", a.session(a.saveRecipe))
	mux.HandleFunc("DELETE /api/recipes/{id}", a.session(a.deleteRecipe))
	mux.HandleFunc("GET /api/products/{code}", a.session(a.product))
	mux.HandleFunc("GET /api/products/search", a.session(a.searchProducts))
	mux.HandleFunc("POST /api/label", a.session(a.readLabel))
	mux.HandleFunc("POST /api/estimate", a.session(a.estimate))
	mux.HandleFunc("GET /api/week", a.session(a.week))
	mux.HandleFunc("POST /api/week", a.session(a.analyzeWeek))
	mux.HandleFunc("GET /api/usage", a.session(a.usage))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get("Origin") != a.origin {
			fail(w, 403, "Откройте приложение по его основному адресу.")
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func send(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		slog.Debug("write response", "error", err)
	}
}

func fail(w http.ResponseWriter, status int, message string) {
	send(w, status, map[string]string{"error": message})
}

func unexpected(w http.ResponseWriter, err error) {
	slog.Error("request failed", "error", err)
	fail(w, 500, "Ошибка сервера. Попробуйте ещё раз.")
}

func decode(w http.ResponseWriter, r *http.Request, max int64, value any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, max)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	err := d.Decode(value)
	if err == nil {
		if err = d.Decode(new(any)); errors.Is(err, io.EOF) {
			return true
		}
	}
	var size *http.MaxBytesError
	if errors.As(err, &size) {
		fail(w, 413, "Слишком большой запрос.")
		return false
	}
	fail(w, 400, "Проверьте данные в форме.")
	return false
}
