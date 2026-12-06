"use client";

import { Camera, ScanBarcode } from "lucide-react";
import { useState } from "react";
import { api, macros, message, number, RequestError, type Nutrition, type Portion, type Source } from "./model";

type Product = Nutrition & { name: string; brand: string; unit: "г" | "мл"; url: string };

function productCode(raw: string) {
  const value = raw.trim();
  const digits = /^(?:\d{8}|\d{12,14})$/.test(value) ? value
    : value.match(/^https?:\/\/[^/]+(?:\/[^/?#]+)*\/01\/(\d{14})(?:[/?#]|$)/i)?.[1]
      ?? value.match(/^(?:\]d2)?(?:\(01\)|01)(\d{14})(?:\(21\)|21|\x1d|$)/)?.[1]
      ?? value.match(/^https?:\/\/[\w.-]+\.openfoodfacts\.org\/product\/(\d{8}|\d{12,14})(?:[/?#]|$)/i)?.[1];
  return digits?.replace(/^0{6}(?=\d{8}$)|^0{1,2}(?=\d{12,13}$)/, "");
}

async function decodeCode(url: string) {
  const { BrowserMultiFormatReader } = await import("@zxing/browser");
  const image = new Image();
  image.src = url;
  await image.decode();
  const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Не удалось обработать фото.");
  const reader = new BrowserMultiFormatReader();

  const read = (rotated: boolean) => {
    canvas.width = rotated ? height : width;
    canvas.height = rotated ? width : height;
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (rotated) context.setTransform(0, 1, -1, 0, height, 0);
    context.drawImage(image, 0, 0, width, height);
    return reader.decodeFromCanvas(canvas).getText();
  };

  try { return read(false); }
  catch { return read(true); }
}

export function ProductScanner({ disabled, onBusy, onApply }: {
  disabled: boolean; onBusy: (busy: boolean) => void; onApply: (portion: Portion, note: string, source: Source) => void;
}) {
  const [code, setCode] = useState("");
  const [product, setProduct] = useState<Product>();
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  async function lookup(raw: string) {
    const digits = productCode(raw);
    if (!digits) throw new Error("На QR нужен код товара GTIN. Попробуйте обычный штрихкод или введите цифры с упаковки.");
    setCode(digits);
    setStatus("Ищем продукт…");
    setProduct(await api<Product>("products/" + digits));
  }

  async function find(file?: File) {
    setError("");
    setProduct(undefined);
    setAmount("");
    onBusy(true);
    try {
      if (!file) {
        await lookup(code);
        return;
      }
      if (file.size > 20_000_000) throw new Error("Выберите фото размером до 20 МБ.");
      setStatus("Читаем код с фото…");
      const url = URL.createObjectURL(file);
      let raw: string;
      try {
        raw = await decodeCode(url);
      } catch {
        throw new Error("Код не прочитался. Снимите его крупно при хорошем свете или введите цифры с упаковки.");
      } finally { URL.revokeObjectURL(url); }
      await lookup(raw);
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
    <label className="upload"><Camera size={19} aria-hidden="true" /> Сфотографировать код
      <input type="file" accept="image/*" capture="environment" onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void find(file);
      }} />
    </label>
    <div className="inline-fields">
      <label>Цифры под штрихкодом<input inputMode="numeric" value={code} maxLength={14} onChange={(event) => {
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
