package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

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

func (a *app) product(w http.ResponseWriter, r *http.Request, _ account) {
	code := r.PathValue("code")
	if !validGTIN(code) {
		fail(w, 400, "Проверьте цифры под штрихкодом упаковки.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	address := "https://world.openfoodfacts.org/api/v2/product/" + code + ".json?fields=product_name,product_name_ru,brands,nutriments,nutrition_data_per,product_quantity_unit"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		unexpected(w, err)
		return
	}
	req.Header.Set("User-Agent", "Portsiya/1.0 (https://github.com/whoisbubble/elenasuda_sport)")
	response, err := a.provider.Do(req)
	if err != nil {
		fail(w, 502, "Open Food Facts не ответил. Попробуйте ещё раз или сфотографируйте этикетку для DeepSeek.")
		return
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		fail(w, 404, "Продукта нет в Open Food Facts. Сфотографируйте таблицу КБЖУ или введите значения вручную.")
		return
	}
	var result struct {
		Status  int `json:"status"`
		Product struct {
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
		} `json:"product"`
	}
	if response.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(response.Body, 512<<10)).Decode(&result) != nil {
		fail(w, 502, "Не удалось получить данные из Open Food Facts. Попробуйте ещё раз.")
		return
	}
	p := result.Product
	name := strings.TrimSpace(p.LocalName)
	if name == "" {
		name = strings.TrimSpace(p.Name)
	}
	kcal, protein, fat, carbs := p.Values.Kcal, p.Values.Protein, p.Values.Fat, p.Values.Carbs
	if kcal == nil && p.Values.KJ != nil {
		converted := *p.Values.KJ / 4.184
		kcal = &converted
	}
	if result.Status != 1 || name == "" || kcal == nil || protein == nil || fat == nil || carbs == nil ||
		*kcal < 0 || *kcal > 1000 || *protein < 0 || *protein > 100 || *fat < 0 || *fat > 100 || *carbs < 0 || *carbs > 100 {
		fail(w, 422, "В базе нет полных данных КБЖУ. Сверьтесь с этикеткой или введите значения вручную.")
		return
	}
	unit := "г"
	switch strings.ToLower(strings.TrimSpace(p.Unit)) {
	case "ml", "cl", "dl", "l":
		unit = "мл"
	}
	if strings.EqualFold(p.Basis, "100ml") {
		unit = "мл"
	}
	send(w, 200, map[string]any{"name": name, "brand": p.Brands, "kcal": *kcal, "protein": *protein,
		"fat": *fat, "carbs": *carbs, "unit": unit, "url": "https://world.openfoodfacts.org/product/" + code})
}
