package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

var errIncompleteProduct = errors.New("incomplete product nutrition")

type productView struct {
	Saved    bool    `json:"saved,omitempty"`
	Barcode  string  `json:"barcode,omitempty"`
	Note     string  `json:"productNote,omitempty"`
	Name     string  `json:"name"`
	Brand    string  `json:"brand"`
	Kcal     float64 `json:"kcal"`
	Protein  float64 `json:"protein"`
	Fat      float64 `json:"fat"`
	Carbs    float64 `json:"carbs"`
	Unit     string  `json:"unit"`
	Provider string  `json:"provider"`
	URL      string  `json:"url,omitempty"`
}

func completeProduct(kcal, protein, fat, carbs *float64, unit string) bool {
	if kcal == nil || protein == nil || fat == nil || carbs == nil {
		return false
	}
	expected := 4*(*protein+*carbs) + 9*(*fat)
	return *kcal >= 0 && *kcal <= 1000 && min(*protein, *fat, *carbs) >= 0 && max(*protein, *fat, *carbs) <= 100 &&
		(unit != "г" || *protein+*fat+*carbs <= 105) && (*kcal > 0 || expected < 20)
}

type perekFood struct {
	Name  string `json:"name"`
	Brand struct {
		Name string `json:"name"`
	} `json:"brand"`
	Barcodes []string `json:"barcodes"`
	Unit     string   `json:"unit"`
	URL      string   `json:"url"`
	Per100   struct {
		Kcal    *float64 `json:"kcal"`
		Protein *float64 `json:"protein"`
		Fat     *float64 `json:"fat"`
		Carbs   *float64 `json:"carbs"`
	} `json:"per100"`
}

func (a *app) perekRequest(ctx context.Context, path string, result any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://perek.us/api/v1/foods"+path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("X-Api-Key", a.perekKey)
	req.Header.Set("Accept", "application/json")
	response, err := a.provider.Do(req)
	if err != nil {
		var connection *url.Error
		if errors.As(err, &connection) {
			return fmt.Errorf("connect to perek.us: %w", connection.Err)
		}
		return err
	}
	defer response.Body.Close()
	if response.StatusCode == 404 {
		return errUnknownProduct
	}
	if response.StatusCode != 200 {
		return fmt.Errorf("perek.us returned HTTP %d", response.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 512<<10)).Decode(result); err != nil {
		return fmt.Errorf("read perek.us response: %w", err)
	}
	return nil
}

func (p perekFood) view() (productView, bool) {
	p.Name = strings.TrimSpace(p.Name)
	link, err := url.Parse(p.URL)
	n := p.Per100
	if p.Name == "" || (p.Unit != "г" && p.Unit != "мл") || !completeProduct(n.Kcal, n.Protein, n.Fat, n.Carbs, p.Unit) ||
		err != nil || link.Scheme != "https" || link.Host != "perek.us" || link.User != nil || !strings.HasPrefix(link.Path, "/food/") {
		return productView{}, false
	}
	barcode := ""
	if len(p.Barcodes) == 1 && validGTIN(p.Barcodes[0]) {
		barcode = p.Barcodes[0]
	}
	return productView{Barcode: barcode, Name: p.Name, Brand: p.Brand.Name, Kcal: *n.Kcal, Protein: *n.Protein, Fat: *n.Fat, Carbs: *n.Carbs, Unit: p.Unit, Provider: "perek", URL: p.URL}, true
}

func (a *app) perekBarcode(ctx context.Context, code string) (productView, error) {
	// perek.us documents EAN-13 and EAN-8. Normalize an equivalent leading-zero code before lookup.
	if len(code) != 8 && len(code) != 13 {
		normalized := ""
		for _, candidate := range productCodes(code) {
			if len(candidate) == 13 || len(candidate) == 8 {
				normalized = candidate
				break
			}
		}
		if normalized == "" {
			return productView{}, errUnknownProduct
		}
		code = normalized
	}
	var result struct {
		Food perekFood `json:"food"`
	}
	if err := a.perekRequest(ctx, "/barcode/"+code, &result); err != nil {
		return productView{}, err
	}
	for _, barcode := range result.Food.Barcodes {
		if validGTIN(barcode) && strings.TrimLeft(barcode, "0") == strings.TrimLeft(code, "0") {
			if product, ok := result.Food.view(); ok {
				return product, nil
			}
			return productView{}, errIncompleteProduct
		}
	}
	return productView{}, errUnknownProduct
}

func (a *app) searchProducts(w http.ResponseWriter, r *http.Request, user account) {
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if utf8.RuneCountInString(query) < 2 || !validText(query, 100) {
		fail(w, 400, "Введи название товара от 2 до 100 символов.")
		return
	}
	rows, err := a.db.Query(r.Context(), `SELECT card FROM (
        SELECT product_key,card FROM saved_products WHERE account_id=$1 AND product_key LIKE 'name:%' AND lower(name)=lower($2)
        UNION ALL
        SELECT barcode,card FROM barcode_products WHERE lower(name)=lower($2)
    ) AS matches ORDER BY product_key LIMIT 8`, user.ID, query)
	if err != nil {
		unexpected(w, err)
		return
	}
	saved, err := pgx.CollectRows(rows, pgx.RowTo[productView])
	if err != nil {
		unexpected(w, err)
		return
	}
	if len(saved) > 0 {
		send(w, 200, map[string]any{"items": saved, "similar": false})
		return
	}
	if a.perekKey == "" {
		fail(w, 503, "Поиск по названию пока не настроен. Можно использовать этикетку.")
		return
	}
	params := url.Values{"q": {query}, "limit": {"8"}}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	var result struct {
		Similar bool        `json:"similar"`
		Foods   []perekFood `json:"foods"`
	}
	err = a.perekRequest(ctx, "/search?"+params.Encode(), &result)
	if err != nil && !errors.Is(err, errUnknownProduct) {
		slog.Warn("product name lookup failed", "error", err)
		fail(w, 502, "Поиск по названию сейчас недоступен. Попробуй считать этикетку.")
		return
	}
	items := []productView{}
	for _, food := range result.Foods {
		if p, ok := food.view(); ok {
			items = append(items, p)
		}
	}
	send(w, 200, struct {
		Items   []productView `json:"items"`
		Similar bool          `json:"similar"`
	}{items, result.Similar})
}
