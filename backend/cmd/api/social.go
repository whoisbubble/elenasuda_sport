package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"image/jpeg"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

const avatarSize = 192
const maxAvatarBytes = 64 << 10

type profile struct {
	DisplayName string `json:"displayName"`
	ShareDiary  bool   `json:"shareDiary"`
	AvatarURL   string `json:"avatarUrl"`
}

func avatarURL(id, revision int64) string {
	if revision == 0 {
		return ""
	}
	return fmt.Sprintf("/api/avatars/%d?v=%d", id, revision)
}

func (a *app) profile(w http.ResponseWriter, r *http.Request, user account) {
	var p profile
	var avatar int64
	err := a.db.QueryRow(r.Context(), `
  SELECT display_name,share_diary,CASE WHEN avatar_jpeg IS NULL THEN 0 ELSE avatar_revision END
  FROM profiles WHERE account_id=$1
 `, user.ID).Scan(&p.DisplayName, &p.ShareDiary, &avatar)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		unexpected(w, err)
		return
	}
	p.AvatarURL = avatarURL(user.ID, avatar)
	send(w, 200, p)
}

func (a *app) saveProfile(w http.ResponseWriter, r *http.Request, user account) {
	var p struct {
		DisplayName string `json:"displayName"`
		ShareDiary  bool   `json:"shareDiary"`
	}
	if !decode(w, r, 4096, &p) {
		return
	}
	p.DisplayName = strings.TrimSpace(p.DisplayName)
	if utf8.RuneCountInString(p.DisplayName) > 40 || strings.IndexFunc(p.DisplayName, unicode.IsControl) >= 0 ||
		(p.ShareDiary && p.DisplayName == "") {
		fail(w, 400, "Для участия укажите имя длиной до 40 символов.")
		return
	}
	var avatar int64
	err := a.db.QueryRow(r.Context(), `
  INSERT INTO profiles(account_id,display_name,share_diary)
  VALUES($1,$2,$3)
  ON CONFLICT(account_id) DO UPDATE SET display_name=excluded.display_name,share_diary=excluded.share_diary
  RETURNING CASE WHEN avatar_jpeg IS NULL THEN 0 ELSE avatar_revision END
 `, user.ID, p.DisplayName, p.ShareDiary).Scan(&avatar)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, profile{DisplayName: p.DisplayName, ShareDiary: p.ShareDiary, AvatarURL: avatarURL(user.ID, avatar)})
}

func cleanAvatar(data string) ([]byte, error) {
	encoded, ok := strings.CutPrefix(data, "data:image/jpeg;base64,")
	if !ok || len(encoded) > base64.StdEncoding.EncodedLen(maxAvatarBytes) {
		return nil, errors.New("invalid avatar encoding")
	}
	input, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(input) > maxAvatarBytes {
		return nil, errors.New("invalid avatar encoding")
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(input))
	if err != nil || cfg.Width != avatarSize || cfg.Height != avatarSize {
		return nil, errors.New("invalid avatar dimensions")
	}
	photo, err := jpeg.Decode(bytes.NewReader(input))
	if err != nil {
		return nil, fmt.Errorf("decode avatar: %w", err)
	}
	var output bytes.Buffer
	if err := jpeg.Encode(&output, photo, &jpeg.Options{Quality: 82}); err != nil {
		return nil, fmt.Errorf("encode avatar: %w", err)
	}
	if output.Len() > maxAvatarBytes {
		return nil, errors.New("avatar exceeds size limit")
	}
	return output.Bytes(), nil
}

func (a *app) saveAvatar(w http.ResponseWriter, r *http.Request, user account) {
	var input struct {
		Image string `json:"image"`
	}
	if !decode(w, r, 96<<10, &input) {
		return
	}
	photo, err := cleanAvatar(input.Image)
	if err != nil {
		fail(w, 400, "Не удалось обработать фото. Выберите другое изображение.")
		return
	}
	var revision int64
	err = a.db.QueryRow(r.Context(), `
  INSERT INTO profiles(account_id,avatar_jpeg,avatar_revision) VALUES($1,$2,1)
  ON CONFLICT(account_id) DO UPDATE SET avatar_jpeg=excluded.avatar_jpeg,avatar_revision=profiles.avatar_revision+1
  RETURNING avatar_revision
 `, user.ID, photo).Scan(&revision)
	if err != nil {
		unexpected(w, err)
		return
	}
	send(w, 200, map[string]string{"avatarUrl": avatarURL(user.ID, revision)})
}

func (a *app) removeAvatar(w http.ResponseWriter, r *http.Request, user account) {
	if _, err := a.db.Exec(r.Context(), "UPDATE profiles SET avatar_jpeg=NULL WHERE account_id=$1", user.ID); err != nil {
		unexpected(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) avatar(w http.ResponseWriter, r *http.Request, user account) {
	id, ok := entryID(w, r)
	if !ok {
		return
	}
	var photo []byte
	err := a.db.QueryRow(r.Context(), `
  SELECT target.avatar_jpeg FROM profiles target WHERE target.account_id=$1 AND target.avatar_jpeg IS NOT NULL
  AND (target.account_id=$2 OR (target.share_diary AND EXISTS(
    SELECT 1 FROM profiles viewer WHERE viewer.account_id=$2 AND viewer.share_diary
  )))
 `, id, user.ID).Scan(&photo)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 404, "Аватарка не найдена.")
		return
	}
	if err != nil {
		unexpected(w, err)
		return
	}

	w.Header().Set("Content-Type", "image/jpeg")
	if _, err := w.Write(photo); err != nil {
		slog.Debug("write avatar", "error", err)
	}
}

type tableMember struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	AvatarURL string `json:"avatarUrl"`
	Rank      int    `json:"rank"`
	Days      int    `json:"days"`
	Kcal      int    `json:"kcal"`
	Own       bool   `json:"own"`
	Meals     []meal `json:"meals"`
}

func (a *app) foodTable(w http.ResponseWriter, r *http.Request, user account) {
	date, ok := parseDay(w, r, false)
	if !ok {
		return
	}
	start := date.AddDate(0, 0, -((int(date.Weekday()) + 6) % 7))
	rows, err := a.db.Query(r.Context(), `
  WITH members AS (
   SELECT p.account_id,p.display_name,
          CASE WHEN p.avatar_jpeg IS NULL THEN 0 ELSE p.avatar_revision END AS avatar,
          p.account_id=$1 AS own
   FROM profiles p WHERE p.share_diary
    AND EXISTS (SELECT 1 FROM profiles viewer WHERE viewer.account_id=$1 AND viewer.share_diary)
  ), weekly AS (
   SELECT m.account_id,count(DISTINCT (m.eaten_at AT TIME ZONE $6::text)::date) AS days
   FROM members p JOIN meals m ON m.account_id=p.account_id
   WHERE m.eaten_at >= $4 AND m.eaten_at < $5
   GROUP BY m.account_id
  )
  SELECT p.account_id,p.display_name,p.avatar,p.own,
         CASE WHEN weekly.days > 0 THEN rank() OVER (ORDER BY weekly.days DESC NULLS LAST) ELSE 0 END,
         coalesce(weekly.days,0),daily.kcal,daily.entries
  FROM members p LEFT JOIN weekly USING (account_id)
  CROSS JOIN LATERAL (
   SELECT coalesce(sum(m.kcal),0) AS kcal,
    coalesce(jsonb_agg(jsonb_build_object(
     'id',m.id,'kind',m.kind,'eatenAt',m.eaten_at,'name',m.name,'grams',m.grams,
     'kcal',m.kcal,'protein',m.protein,'fat',m.fat,'carbs',m.carbs
    ) ORDER BY m.eaten_at,m.id),'[]'::jsonb) AS entries
   FROM meals m WHERE m.account_id=p.account_id AND m.eaten_at >= $2 AND m.eaten_at < $3
  ) daily
  ORDER BY weekly.days DESC NULLS LAST,p.display_name,p.account_id
 `, user.ID, date, date.AddDate(0, 0, 1), start, start.AddDate(0, 0, 7), date.Location().String())
	if err != nil {
		unexpected(w, err)
		return
	}
	members, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (tableMember, error) {
		var member tableMember
		var revision int64
		err := row.Scan(&member.ID, &member.Name, &revision, &member.Own, &member.Rank, &member.Days, &member.Kcal, &member.Meals)
		member.AvatarURL = avatarURL(member.ID, revision)
		return member, err
	})
	if err != nil {
		unexpected(w, err)
		return
	}
	if members == nil {
		members = []tableMember{}
	}
	send(w, 200, struct {
		Participating bool          `json:"participating"`
		Start         string        `json:"weekStart"`
		End           string        `json:"weekEnd"`
		Members       []tableMember `json:"members"`
	}{len(members) > 0, start.Format(time.DateOnly), start.AddDate(0, 0, 6).Format(time.DateOnly), members})
}
