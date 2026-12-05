package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net/http"
	"net/mail"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"golang.org/x/crypto/bcrypt"
)

const cookieName = "portsiya_session"
const sessionAge = 30 * 24 * time.Hour

// A valid bcrypt hash keeps login work comparable when the address is unknown.
const dummyHash = "$2a$12$4.kmcfKlq6bcJ4PyObBt5u1SriEHUpBm3jUnJ7.j08tY/vA86bZyy"

type goals struct {
	Kcal    int `json:"kcal"`
	Protein int `json:"protein"`
	Fat     int `json:"fat"`
	Carbs   int `json:"carbs"`
}

type account struct {
	ID    int64  `json:"-"`
	Email string `json:"email"`
	Goals goals  `json:"goals"`
	AI    bool   `json:"ai"`
}

func (a *app) authAllowed() bool {
	a.authMu.Lock()
	defer a.authMu.Unlock()
	if time.Since(a.authSince) >= time.Minute {
		a.authSince = time.Now()
		a.authAttempts = 0
	}
	if a.authAttempts >= 15 {
		return false
	}
	a.authAttempts++
	return true
}

func (a *app) auth(register bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Email    string `json:"email"`
			Password string `json:"password"`
			Code     string `json:"code"`
		}
		if !decode(w, r, 4096, &input) {
			return
		}
		input.Email = strings.ToLower(strings.TrimSpace(input.Email))
		address, err := mail.ParseAddress(input.Email)
		if err != nil || address.Address != input.Email || len(input.Email) > 254 || len(input.Password) < 10 || len(input.Password) > 72 {
			fail(w, 400, "Введите email и пароль длиной от 10 до 72 байт.")
			return
		}
		if !a.authAllowed() {
			w.Header().Set("Retry-After", "60")
			fail(w, 429, "Слишком много попыток. Попробуйте через минуту.")
			return
		}

		if a.authInFlight.Add(1) > 3 {
			a.authInFlight.Add(-1)
			w.Header().Set("Retry-After", "3")
			fail(w, 429, "Подождите несколько секунд и повторите вход.")
			return
		}
		defer a.authInFlight.Add(-1)

		ctx := r.Context()
		var id int64
		var hash []byte
		if register {
			if a.invite == "" {
				fail(w, 403, "Регистрация закрыта.")
				return
			}
			actual, expected := sha256.Sum256([]byte(input.Code)), sha256.Sum256([]byte(a.invite))
			if subtle.ConstantTimeCompare(actual[:], expected[:]) != 1 {
				fail(w, 403, "Проверьте код приглашения.")
				return
			}
			hash, err = bcrypt.GenerateFromPassword([]byte(input.Password), 12)
			if err != nil {
				unexpected(w, err)
				return
			}
		} else {
			err := a.db.QueryRow(ctx, "SELECT id,password_hash FROM accounts WHERE email=$1", input.Email).Scan(&id, &hash)
			if errors.Is(err, pgx.ErrNoRows) {
				hash = []byte(dummyHash)
			} else if err != nil {
				unexpected(w, err)
				return
			}
			if bcrypt.CompareHashAndPassword(hash, []byte(input.Password)) != nil || id == 0 {
				fail(w, 401, "Проверьте email и пароль.")
				return
			}
		}
		token := make([]byte, 32)
		if _, err := rand.Read(token); err != nil {
			unexpected(w, err)
			return
		}
		digest := sha256.Sum256(token)
		err = pgx.BeginFunc(ctx, a.db, func(tx pgx.Tx) error {
			if register {
				if err := tx.QueryRow(ctx, "INSERT INTO accounts(email,password_hash) VALUES ($1,$2) RETURNING id", input.Email, hash).Scan(&id); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, "DELETE FROM sessions WHERE expires_at <= now()"); err != nil {
				return err
			}
			if old, ok := sessionDigest(r); ok {
				if _, err := tx.Exec(ctx, "DELETE FROM sessions WHERE token=$1", old); err != nil {
					return err
				}
			}
			_, err := tx.Exec(ctx, "INSERT INTO sessions(token,account_id,expires_at) VALUES ($1,$2,$3)", digest[:], id, time.Now().Add(sessionAge))
			return err
		})
		var conflict *pgconn.PgError
		if register && errors.As(err, &conflict) && conflict.Code == "23505" && conflict.ConstraintName == "accounts_email_key" {
			fail(w, 409, "Аккаунт с таким email уже существует.")
			return
		}
		if err != nil {
			unexpected(w, err)
			return
		}
		a.setCookie(w, hex.EncodeToString(token), int(sessionAge.Seconds()))
		send(w, 200, map[string]bool{"ok": true})
	}
}

func (a *app) setCookie(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: value, Path: "/", HttpOnly: true, Secure: strings.HasPrefix(a.origin, "https://"), SameSite: http.SameSiteLaxMode, MaxAge: maxAge})
}

func sessionDigest(r *http.Request) ([]byte, bool) {
	cookie, err := r.Cookie(cookieName)
	if err != nil || len(cookie.Value) != 64 {
		return nil, false
	}
	token, err := hex.DecodeString(cookie.Value)
	if err != nil {
		return nil, false
	}
	hash := sha256.Sum256(token)
	return hash[:], true
}

func (a *app) session(next func(http.ResponseWriter, *http.Request, account)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		digest, ok := sessionDigest(r)
		if !ok {
			fail(w, 401, "Войдите в дневник.")
			return
		}
		user := account{AI: a.apiKey != ""}
		err := a.db.QueryRow(r.Context(), `
   SELECT a.id,a.email,a.kcal,a.protein,a.fat,a.carbs FROM sessions s
   JOIN accounts a ON a.id=s.account_id WHERE s.token=$1 AND s.expires_at>now()
  `, digest).Scan(&user.ID, &user.Email, &user.Goals.Kcal, &user.Goals.Protein, &user.Goals.Fat, &user.Goals.Carbs)
		if errors.Is(err, pgx.ErrNoRows) {
			fail(w, 401, "Войдите в дневник.")
			return
		}
		if err != nil {
			unexpected(w, err)
			return
		}
		next(w, r, user)
	}
}

func (a *app) logout(w http.ResponseWriter, r *http.Request, _ account) {
	digest, _ := sessionDigest(r)
	if _, err := a.db.Exec(r.Context(), "DELETE FROM sessions WHERE token=$1", digest); err != nil {
		unexpected(w, err)
		return
	}
	a.setCookie(w, "", -1)
	w.WriteHeader(204)
}

func (a *app) me(w http.ResponseWriter, _ *http.Request, user account) { send(w, 200, user) }

func (a *app) saveGoals(w http.ResponseWriter, r *http.Request, user account) {
	var g goals
	if !decode(w, r, 4096, &g) {
		return
	}
	if g.Kcal < 1 || g.Kcal > 10000 || g.Protein < 1 || g.Protein > 1000 || g.Fat < 1 || g.Fat > 1000 || g.Carbs < 1 || g.Carbs > 2000 {
		fail(w, 400, "Проверьте значения дневных целей.")
		return
	}
	_, err := a.db.Exec(r.Context(), "UPDATE accounts SET kcal=$1,protein=$2,fat=$3,carbs=$4 WHERE id=$5", g.Kcal, g.Protein, g.Fat, g.Carbs, user.ID)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, g)
}
