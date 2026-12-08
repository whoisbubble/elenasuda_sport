"use client";

import { Camera, ScanBarcode, Search, Sparkles } from "lucide-react";
import { useState } from "react";
import { barcodeFromPhoto, productCode } from "./barcode";
import { LiveBarcode } from "./live-barcode";
import { preparePhoto } from "./photo";
import { api, dollars, macros, message, number, RequestError, type Nutrition, type Portion, type Receipt, type Source } from "./model";

type Product = Nutrition & {
  name: string;
  brand: string;
  unit: "г" | "мл";
  provider: "perek" | "openfoodfacts" | "label";
  url?: string;
  note?: string;
  receipt?: Receipt;
};
type PartialLabel = { status: "partial"; name: string; basis: "" | "100g" | "100ml"; note: string; receipt: Receipt };
type Matches = { items: Product[]; similar: boolean };

function attribution(product: Product): Source | undefined {
  if (!product.url) return undefined;
  return { title: "Данные: " + (product.provider === "perek" ? "perek.us" : "Open Food Facts"), url: product.url };
}

export function ProductScanner({ disabled, ai, onBusy, onApply, onDescribe }: {
  disabled: boolean;
  ai: boolean;
  onBusy: (busy: boolean) => void;
  onApply: (portion: Portion, note: string, source?: Source) => void;
  onDescribe: (description: string, search: boolean) => void;
}) {
  const [live, setLive] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [code, setCode] = useState("");
  const [matches, setMatches] = useState<Matches>();
  const [product, setProduct] = useState<Product>();
  const [labelReceipt, setLabelReceipt] = useState<Receipt>();
  const [partial, setPartial] = useState<PartialLabel>();
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  function select(result: Product) {
    setPartial(undefined);
    setProduct(result);
    setMatches(undefined);
    setAmount("");
    setError("");
  }

  async function run(statusText: string, action: () => Promise<void>) {
    if (disabled) return;
    setLive(false);
    setProduct(undefined);
    setMatches(undefined);
    setLabelReceipt(undefined);
    setError("");
    setStatus(statusText);
    onBusy(true);
    try { await action(); }
    catch (error) {
      setError(error instanceof RequestError ? message(error) : error instanceof Error ? error.message : message(error));
      if (error instanceof RequestError) setLabelReceipt(error.receipt);
      setShowSearch(true);
    } finally { setStatus(""); onBusy(false); }
  }

  async function find(raw: string | File = code) {
    setPartial(undefined);
    await run(typeof raw === "string" ? "Ищем по коду…" : "Читаем код с фото…", async () => {
      let digits: string | undefined;
      if (typeof raw === "string") {
        digits = productCode(raw);
      } else {
        if (raw.size > 20_000_000) throw new Error("Выбери фото размером до 20 МБ.");
        const url = URL.createObjectURL(raw);
        try { digits = await barcodeFromPhoto(url); }
        finally { URL.revokeObjectURL(url); }
      }
      if (!digits) throw new Error("Проверь цифры под штрихкодом или попробуй поиск по названию.");
      setCode(digits);
      setStatus("Ищем по коду…");
      select(await api<Product>("products/" + digits));
    });
  }

  async function search() {
    await run("Ищем по названию…", async () => {
      setMatches(await api<Matches>("products/search?" + new URLSearchParams({ q: query.trim() }).toString()));
    });
  }

  async function readLabel(file: File) {
    setPartial(undefined);
    await run("Читаем таблицу КБЖУ…", async () => {
      const image = await preparePhoto(file, "label");
      const result = await api<Product | PartialLabel>("label", { method:"POST", body:{ image, name:query.trim() } });
      setLabelReceipt(result.receipt);
      if ("status" in result) {
        setPartial(result);
        if (result.name) setQuery(result.name);
      } else {
        select(result);
      }
    });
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
  const source = product ? attribution(product) : undefined;

  return <fieldset className="estimate-box" disabled={disabled}>
    <legend><ScanBarcode size={17} aria-hidden="true" /> Поиск продукта</legend>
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
      <label>Цифры под штрихкодом<input name="barcode" inputMode="numeric" value={code} maxLength={23}
        onChange={(event) => {setCode(event.target.value);setProduct(undefined);setError("");}}
        onKeyDown={(event) => {if (event.key === "Enter") {event.preventDefault();if (code.trim()) void find();}}} /></label>
      <button type="button" className="secondary" disabled={!code.trim()} onClick={() => void find()}>Найти продукт</button>
    </div>
    {!showSearch && <button className="link" type="button" onClick={() => setShowSearch(true)}>Искать по названию</button>}
    {status && <p role="status">{status}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {showSearch && <div className="catalog-fallback">
      <div className="inline-fields">
        <label>Название и бренд<input name="product-name" value={query} maxLength={100} placeholder="Например, сайра Вкусные консервы…"
          onChange={(event) => { setQuery(event.target.value);setPartial(undefined);setMatches(undefined);setError(""); }}
          onKeyDown={(event) => {if (event.key === "Enter") {event.preventDefault();if (query.trim().length >= 2) void search();}}} /></label>
        <button className="secondary" type="button" disabled={query.trim().length < 2} onClick={() => void search()}><Search size={16} aria-hidden="true" /> Искать</button>
      </div>
      {matches?.items.length === 0 && <p className="field-note" role="status">По названию ничего не нашлось. Сними таблицу КБЖУ на упаковке.</p>}
      {!!matches?.items.length && <>
        <p className="field-note">{matches.similar ? "Нашлись похожие товары. Сверь упаковку перед выбором." : "Выбери свой товар и сравни КБЖУ с упаковкой."}</p>
        <ul className="catalog-matches">
          {matches.items.map((item, index) => <li key={(item.url ?? item.name) + index}>
            <button type="button" className="entry" onClick={() => select(item)}>
              <span><b>{item.name}</b>{item.brand && <small>{item.brand}</small>}</span>
              <span>{number.format(item.kcal)} ккал / 100 {item.unit}</span>
            </button>
            {item.url && <a className="field-note" href={item.url} target="_blank" rel="noreferrer">Данные: perek.us</a>}
          </li>)}
        </ul>
      </>}
      {partial && <p role="status">{partial.note}</p>}
      {ai && !product && <div className="catalog-label">
        <p className="field-note">Если товара нет, сфотографируй таблицу КБЖУ на 100 г или 100 мл.</p>
        <label className="upload"><Camera size={18} aria-hidden="true" /> Фото таблицы КБЖУ
          <input type="file" name="label-photo" accept="image/*" onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void readLabel(file);
          }} />
        </label>
        {query.trim() && <button type="button" className="secondary" onClick={() => {
          const basis = partial?.basis === "100ml" ? "100 мл" : partial?.basis === "100g" ? "100 г" : "100 г или 100 мл по упаковке";
          const prefix = query.trim() + ". Расчёт на " + basis + ". ";
          const detail = partial ? "На этикетке: " + partial.note : "";
          onDescribe(Array.from(prefix + detail).slice(0, 400).join(""), true);
        }}><Search size={16} aria-hidden="true" /> Поиск КБЖУ в интернете с DeepSeek</button>}
        <button type="button" className="link" onClick={() => onDescribe(query.trim(), false)}>
          <Sparkles size={16} aria-hidden="true" /> Оценить по описанию
        </button>
      </div>}
    </div>}
    {labelReceipt && <p className="bill" role="status">{dollars.format(labelReceipt.usd)} · {labelReceipt.input + labelReceipt.output} токенов за чтение этикетки</p>}
    {product && <div className="product-result" aria-live="polite">
      <strong>{product.name}{product.brand && " · " + product.brand}</strong>
      <p className="field-note">На 100 {product.unit} · {number.format(product.kcal)} ккал · {macros.map(({key, short}) => short + " " + number.format(product[key])).join(" · ")}</p>
      {source && <a href={source.url} target="_blank" rel="noreferrer">{source.title}</a>}
      {product.provider === "label" && <p className="field-note">{product.note || "Прочитано с этикетки. Сверь цифры на фото."}</p>}
      <div className="inline-fields">
        <label>{product.unit === "г" ? "Вес порции, г" : "Объём порции, мл"}<input name="product-quantity" inputMode="decimal" maxLength={7} value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
        <button type="button" className="secondary" disabled={!portion || tooLarge} onClick={() => {
          if (portion) onApply(portion, `КБЖУ для ${number.format(quantity)} ${product.unit}. Сверь порцию перед сохранением.`, source);
        }}>Подставить КБЖУ</button>
      </div>
      {tooLarge && <p className="error" role="alert">КБЖУ порции выше допустимых значений дневника.</p>}
      {amount && !portion && <p className="field-note">Введи количество от 0,1 до 10 000 с точностью до одного знака.</p>}
    </div>}
  </fieldset>;
}
