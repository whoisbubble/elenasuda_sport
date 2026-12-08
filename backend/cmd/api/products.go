package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var errUnknownProduct = errors.New("product not found")

func validGTIN(code string) bool {
	switch len(code) {
	case 8, 12, 13, 14:
	default:
		return false
	}
	sum := 0
	for i, digit := range code {
		if digit < '0' || digit > '9' {
			return false
		}
		weight := 1
		if (len(code)-i)%2 == 0 {
			weight = 3
		}
		sum += int(digit-'0') * weight
	}
	return sum > 0 && sum%10 == 0
}

func productCodes(code string) []string {
	padded := strings.Repeat("0", 14-len(code)) + code
	codes := []string{code}
	for _, length := range []int{13, 12, 8} {
		candidate := padded[14-length:]
		if candidate != code && strings.Trim(padded[:14-length], "0") == "" && validGTIN(candidate) {
			codes = append(codes, candidate)
		}
	}
	return codes
}

type catalogProduct struct {
	Name      string `json:"product_name"`
	LocalName string `json:"product_name_ru"`
	Brands    string `json:"brands"`
	Unit      string `json:"product_quantity_unit"`
	Basis     string `json:"nutrition_data_per"`
	Values    struct {
		Kcal    *float64 `json:"energy-kcal_100g"`
		KJ      *float64 `json:"energy-kj_100g"`
		Protein *float64 `json:"proteins_100g"`
		Fat     *float64 `json:"fat_100g"`
		Carbs   *float64 `json:"carbohydrates_100g"`
	} `json:"nutriments"`
}

func (a *app) lookupCatalog(ctx context.Context, code string) (catalogProduct, error) {
	var result struct {
		Status  int            `json:"status"`
		Product catalogProduct `json:"product"`
	}
	address := "https://world.openfoodfacts.org/api/v2/product/" + code + ".json?fields=product_name,product_name_ru,brands,nutriments,nutrition_data_per,product_quantity_unit"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return result.Product, err
	}
	req.Header.Set("User-Agent", "Portsiya/1.0 (https://github.com/whoisbubble/elenasuda_sport)")
	response, err := a.provider.Do(req)
	if err != nil {
		return result.Product, err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		return result.Product, errUnknownProduct
	}
	if response.StatusCode != http.StatusOK {
		return result.Product, fmt.Errorf("Open Food Facts returned HTTP %d", response.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 512<<10)).Decode(&result); err != nil {
		return result.Product, err
	}
	if result.Status != 1 {
		return result.Product, errUnknownProduct
	}
	return result.Product, nil
}

func (a *app) product(w http.ResponseWriter, r *http.Request, user account) {
	code := r.PathValue("code")
	if !validGTIN(code) {
		fail(w, 400, "Проверьте цифры под штрихкодом упаковки.")
		return
	}
	var saved productView
	lookupErr := a.db.QueryRow(r.Context(), "SELECT card FROM saved_products WHERE account_id=$1 AND product_key=$2", user.ID, canonicalBarcode(code)).Scan(&saved)
	if lookupErr == nil {
		send(w, 200, saved)
		return
	}
	if !errors.Is(lookupErr, pgx.ErrNoRows) {
		unexpected(w, lookupErr)
		return
	}
	var perekErr error
	if a.perekKey != "" {
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		product, err := a.perekBarcode(ctx, code)
		cancel()
		if err == nil {
			send(w, 200, product)
			return
		}
		perekErr = err
		if !errors.Is(err, errUnknownProduct) && !errors.Is(err, errIncompleteProduct) {
			slog.Warn("perek.us barcode lookup failed", "error", err)
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	var p catalogProduct
	var err error
	for _, candidate := range productCodes(code) {
		p, err = a.lookupCatalog(ctx, candidate)
		if !errors.Is(err, errUnknownProduct) {
			code = candidate
			break
		}
	}
	switch {
	case errors.Is(err, errUnknownProduct):
		switch {
		case errors.Is(perekErr, errIncompleteProduct):
			fail(w, 422, "Товар есть в каталоге, но КБЖУ неполные. Попробуй поиск по названию или фото этикетки.")
		case perekErr != nil && !errors.Is(perekErr, errUnknownProduct):
			fail(w, 502, "Один из каталогов не ответил. Попробуй поиск по названию или фото этикетки.")
		default:
			fail(w, 404, "Код считан, но товар не найден. Попробуй поиск по названию.")
		}
		return
	case err != nil:
		fail(w, 502, "Open Food Facts сейчас не ответил. Попробуйте позже или используйте этикетку.")
		return
	}
	name := strings.TrimSpace(p.LocalName)
	if name == "" {
		name = strings.TrimSpace(p.Name)
	}
	kcal, protein, fat, carbs := p.Values.Kcal, p.Values.Protein, p.Values.Fat, p.Values.Carbs
	if kcal == nil && p.Values.KJ != nil {
		converted := *p.Values.KJ / 4.184
		kcal = &converted
	}
	unit := "г"
	switch strings.ToLower(strings.TrimSpace(p.Unit)) {
	case "ml", "cl", "dl", "l":
		unit = "мл"
	}
	if strings.EqualFold(p.Basis, "100ml") {
		unit = "мл"
	}
	if name == "" || !completeProduct(kcal, protein, fat, carbs, unit) {
		fail(w, 422, "Товар найден, но КБЖУ в карточке неполные или противоречивые. Сверь значения на этикетке.")
		return
	}
	send(w, 200, productView{Name: name, Brand: p.Brands, Kcal: *kcal, Protein: *protein, Fat: *fat, Carbs: *carbs,
		Unit: unit, Provider: "openfoodfacts", URL: "https://world.openfoodfacts.org/product/" + code})
}
