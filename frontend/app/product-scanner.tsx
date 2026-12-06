"use client";

import { Camera, ScanBarcode } from "lucide-react";
import { useState } from "react";
import { barcodeFromPhoto, productCode } from "./barcode";
import { LiveBarcode } from "./live-barcode";
import { api, macros, message, number, RequestError, type Nutrition, type Portion, type Source } from "./model";

type Product = Nutrition & { name: string; brand: string; unit: "г" | "мл"; url: string };

export function ProductScanner({ disabled, onBusy, onApply }: {
  disabled: boolean; onBusy: (busy: boolean) => void; onApply: (portion: Portion, note: string, source: Source) => void;
}) {
  const [live, setLive] = useState(false);
  const [code, setCode] = useState("");
  const [product, setProduct] = useState<Product>();
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  async function lookup(raw: string) {
    const digits = productCode(raw);
    if (!digits) throw new Error("Проверьте цифры с упаковки. Приложение принимает товарные коды с правильной контрольной цифрой.");
    setCode(digits);
    setStatus("Ищем продукт…");
    setProduct(await api<Product>("products/" + digits));
  }

  async function find(raw: string | File = code) {
    setLive(false);
    setError("");
    setProduct(undefined);
    setAmount("");
    onBusy(true);
    try {
      if (typeof raw === "string") {
        await lookup(raw);
        return;
      }
      if (raw.size > 20_000_000) throw new Error("Выберите фото размером до 20 МБ.");
      setStatus("Читаем код с фото…");
      const url = URL.createObjectURL(raw);
      try { await lookup(await barcodeFromPhoto(url)); }
      finally { URL.revokeObjectURL(url); }
    } catch (error) {
      setError(error instanceof RequestError ? message(error) : error instanceof Error ? error.message : message(error));
    } finally { setStatus(""); onBusy(false); }
  }

  const normalizedAmount = amount.trim().replace(",", ".");
  const quantity = /^\d+(?:\.\d)?$/.test(normalizedAmount) ? Number(normalizedAmount) : 0;
  const portion = product && quantity >= 0.1 && quantity <= 10000 ? {
    name: Array.from(product.name).slice(0, 160).join(""),
    grams: product.unit === "г" ? quantity : 0,
    kcal: Math.round(product.kcal * quantity / 100),
    protein: Math.round(product.protein * quantity / 10) / 10,
    fat: Math.round(product.fat * quantity / 10) / 10,
    carbs: Math.round(product.carbs * quantity / 10) / 10,
  } : undefined;
  const tooLarge = portion && (portion.kcal > 10000 || portion.protein > 1000 || portion.fat > 1000 || portion.carbs > 2000);

  return <fieldset className="estimate-box" disabled={disabled}>
    <legend><ScanBarcode size={17} aria-hidden="true" /> Поиск по коду упаковки</legend>
    {live ? <LiveBarcode onCode={(value) => void find(value)} onClose={() => setLive(false)} /> :
      <div className="barcode-actions">
        <button className="primary" type="button" onClick={() => {setError("");setLive(true);}}>
          <Camera size={18} aria-hidden="true" /> Сканировать камерой
        </button>
        <label className="upload">Читать с фото<input name="barcode-photo" type="file" accept="image/*" onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void find(file);
        }} /></label>
      </div>}
    <div className="inline-fields">
      <label>Цифры под штрихкодом<input inputMode="numeric" value={code} maxLength={23} onChange={(event) => {
        setCode(event.target.value); setProduct(undefined); setError("");
      }} /></label>
      <button type="button" className="secondary" disabled={!code.trim()} onClick={() => void find()}>Найти продукт</button>
    </div>
    {status && <p role="status">{status}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {product && <div className="product-result">
      <strong>{product.name}{product.brand && " · " + product.brand}</strong>
      <p className="field-note">На 100 {product.unit} · {number.format(product.kcal)} ккал · {macros.map(({key, short}) => short + " " + number.format(product[key])).join(" · ")}</p>
      <a href={product.url} target="_blank" rel="noreferrer">Карточка Open Food Facts</a>
      <div className="inline-fields">
        <label>{product.unit === "г" ? "Вес порции, г" : "Объём порции, мл"}<input inputMode="decimal" maxLength={7} value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
        <button type="button" className="secondary" disabled={!portion || tooLarge} onClick={() => {
          if (portion) onApply(portion, `По Open Food Facts для ${number.format(quantity)} ${product.unit}. Сверьте продукт с упаковкой.`, {title: "Open Food Facts", url: product.url});
        }}>Подставить КБЖУ</button>
      </div>
      {tooLarge && <p className="error" role="alert">КБЖУ порции выше допустимых значений дневника.</p>}
      {amount && !portion && <p className="field-note">Введите количество от 0,1 до 10 000 с точностью до одного знака.</p>}
    </div>}
  </fieldset>;
}
