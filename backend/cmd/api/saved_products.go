package main

import (
	"context"
	"net/url"
	"strings"

	"github.com/jackc/pgx/v5"
)

func canonicalBarcode(code string) string { return strings.Repeat("0", 14-len(code)) + code }

func validSavedProduct(p *productView) bool {
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" || !validText(p.Name, 160) || !validText(p.Brand, 160) || !validText(p.Note, 400) ||
		(p.Unit != "мл" && p.Unit != "г") || (p.Barcode != "" && !validGTIN(p.Barcode)) {
		return false
	}
	switch p.Provider {
	case "web", "label", "perek", "openfoodfacts":
	default:
		return false
	}
	if p.URL != "" {
		u, err := url.Parse(p.URL)
		if err != nil || len(p.URL) > 2048 || u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
			p.URL = ""
		}
	}
	return completeProduct(&p.Kcal, &p.Protein, &p.Fat, &p.Carbs, p.Unit)
}

func rememberProduct(ctx context.Context, tx pgx.Tx, userID int64, p productView) error {
	p.Saved = true
	if p.Barcode != "" {
		p.Note = ""
		_, err := tx.Exec(ctx, `INSERT INTO barcode_products(barcode,name,card) VALUES($1,$2,$3)
            ON CONFLICT(barcode) DO NOTHING`, canonicalBarcode(p.Barcode), p.Name, p)
		return err
	}
	key := "name:" + strings.ToLower(p.Name) + "|" + strings.ToLower(p.Brand) + "|" + p.Unit
	_, err := tx.Exec(ctx, `INSERT INTO saved_products(account_id,product_key,name,card) VALUES($1,$2,$3,$4)
        ON CONFLICT(account_id,product_key) DO UPDATE SET name=excluded.name,card=excluded.card
        WHERE saved_products.card IS DISTINCT FROM excluded.card`, userID, key, p.Name, p)
	return err
}
