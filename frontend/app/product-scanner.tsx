"use client";

import { Camera, ScanBarcode, Search, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { barcodeFromPhoto, productCode } from "./barcode";
import { LiveBarcode } from "./live-barcode";
import { preparePhoto } from "./photo";
import { api, dollars, macros, message, number, RequestError, type Estimate, type Nutrition, type Portion, type Receipt, type Source } from "./model";

export type ProductCard = Nutrition & {
  name: string;
  brand: string;
  unit: "г" | "мл";
  provider: "perek" | "openfoodfacts" | "label" | "web";
  barcode?: string;
  productNote?: string;
  saved?: boolean;
  url?: string;
};
type Product = ProductCard & {
  sources?: Source[];
  note?: string;
  receipt?: Receipt;
};
type PartialLabel = { status: "partial"; name: string; basis: "" | "100g" | "100ml"; note: string; receipt: Receipt };
type Matches = { items: Product[]; similar: boolean };

function attribution(product: Product): Source | undefined {
  if (!product.url) return undefined;
  return { title: "Данные: " + (product.provider === "perek" ? "perek.us" : product.provider === "web" ? new URL(product.url).hostname : "Open Food Facts"), url: product.url };
}

export function ProductScanner({ active, onManual, disabled, ai, onBusy, onApply, onDescribe, onSavePortion, saveLabel, onProductSelected }: {
  active: boolean;
  onManual: () => void;
  disabled: boolean;
  ai: boolean;
  onBusy: (busy: boolean) => void;
  onApply: (portion: Portion, note: string, source?: Source) => void;
  onDescribe: (description: string) => void;
  onSavePortion: (portion: Portion, product: ProductCard) => void;
  saveLabel: string;
  onProductSelected: (active: boolean) => void;
}) {
  const [live, setLive] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [code, setCode] = useState("");
  const [matches, setMatches] = useState<Matches>();
  const [product, setProduct] = useState<Product>();
  const [labelReceipt, setLabelReceipt] = useState<Receipt>();
  const [searchReceipt, setSearchReceipt] = useState<Receipt>();
  const [partial, setPartial] = useState<PartialLabel>();
  const [linkCode, setLinkCode] = useState("");
  const [binding, setBinding] = useState(false);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [question, setQuestion] = useState("");
  const [reply, setReply] = useState("");
  const [status, setStatus] = useState("");

  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (product && active) heading.current?.focus();
  }, [product, active]);

  function select(result: Product, scanned = code) {
    setQuestion(""); setReply("");
    setPartial(undefined);
    setProduct(result);
    onProductSelected(true);
    setLinkCode(productCode(scanned) || result.barcode || "");
    setBinding(false);
    setMatches(undefined);
    setAmount("");
    setError("");
  }

  async function run(statusText: string, action: () => Promise<void>, webSearch = false) {
    if (disabled) return;
    setLive(false);
    setProduct(undefined); onProductSelected(false);
    setMatches(undefined);
    if (!webSearch) { setLabelReceipt(undefined); setQuestion(""); setReply(""); }
    setSearchReceipt(undefined);
    setError("");
    setStatus(statusText);
    onBusy(true);
    try { await action(); }
    catch (error) {
      setError(error instanceof RequestError ? message(error) : error instanceof Error ? error.message : message(error));
      if (error instanceof RequestError) {
        if (webSearch) {
          setSearchReceipt(error.receipt);
          if (error.needsReply) { setQuestion(message(error)); setError(""); }
        }
        else setLabelReceipt(error.receipt);
      }
      setShowSearch(true);
    } finally { setStatus(""); onBusy(false); }
  }

  async function find(raw: string | File = code) {
    setPartial(undefined);
    await run(typeof raw === "string" ? "Ищем по коду…" : "Читаем код с фото…", async () => {
      setCode("");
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
      if (digits !== code) setQuery("");
      setCode(digits);
      setStatus("Ищем по коду…");
      select(await api<Product>("products/" + digits), digits);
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

  async function searchNutrition() {
    await run("Ищем КБЖУ в интернете…", async () => {
      const basis = partial?.basis === "100ml" ? "100 мл" : partial?.basis === "100g" ? "100 г" : "100 г или 100 мл по данным товара";
      const description = Array.from(query.trim() + ". На " + basis + ". " + (partial?.note ?? "")).slice(0, 400).join("");
      const result = await api<Estimate>("estimate", { method: "POST", body: { description, search: true, productLookup: true, clarification:reply, question } });
      setSearchReceipt(result.receipt);
      const item = result.items[0];
      if (result.items.length !== 1 || item.quantity !== 100 || item.basis === "serving" ||
          (partial?.basis && item.basis !== partial.basis)) {
        throw new Error("Не удалось сверить единицы на упаковке. Уточни название или вариант продукта.");
      }
      select({ ...result, brand: "", provider: "web", unit: item.basis === "100ml" ? "мл" : "г" });
    }, true);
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
  const barcode = productCode(linkCode);
  const invalidCode = !!linkCode.trim() && !barcode;
  function save() {
    if (!portion || !product || tooLarge || invalidCode) return;
    const { name, brand, unit, provider, kcal, protein, fat, carbs } = product;
    onSavePortion(portion, { name, brand, unit, provider, kcal, protein, fat, carbs, barcode,
      url: product.url ?? product.sources?.[0]?.url, productNote: product.note ?? product.productNote });
  }
  const source = product ? attribution(product) : undefined;

  return <fieldset className="estimate-box" disabled={disabled}>
    <legend className={product ? "sr-only" : undefined}><ScanBarcode size={17} aria-hidden="true" /> Поиск продукта</legend>
    {!product && <>{active && live ? <LiveBarcode onCode={(value) => void find(value)} onClose={() => setLive(false)} /> :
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
        onChange={(event) => {setCode(event.target.value);setProduct(undefined); onProductSelected(false);setError("");}}
        onKeyDown={(event) => {if (event.key === "Enter") {event.preventDefault();if (code.trim()) void find();}}} /></label>
      <button type="button" className="secondary" disabled={!code.trim()} onClick={() => void find()}>Найти продукт</button>
    </div>
    {!showSearch && <button className="link" type="button" onClick={() => setShowSearch(true)}>Искать по названию</button>}
    {status && <p role="status">{status}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {showSearch && <div className="catalog-fallback">
      <div className="inline-fields">
        <label>Название и бренд<input name="product-name" value={query} maxLength={100} placeholder="Например, сайра Вкусные консервы…"
          onChange={(event) => { setQuery(event.target.value);setQuestion("");setReply("");setProduct(undefined); onProductSelected(false);setPartial(undefined);setMatches(undefined);setError(""); }}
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
            {item.url && <a className="field-note" href={item.url} target="_blank" rel="noreferrer">{item.saved ? "Источник продукта" : "Данные: perek.us"}</a>}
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
        {question && <label>{question}<input value={reply} maxLength={400} onChange={(e) => setReply(e.target.value)} /></label>}
        {query.trim() && <button type="button" className="secondary" disabled={!!question && !reply.trim()} onClick={() => void searchNutrition()}>
          <Search size={16} aria-hidden="true" /> {question ? "Учесть уточнение" : "Найти КБЖУ в интернете"}</button>}
        <button type="button" className="link" onClick={() => onDescribe(query.trim())}>
          <Sparkles size={16} aria-hidden="true" /> Оценить по описанию
        </button>
      </div>}
    </div>}
    </>}
    {!product && <>    {labelReceipt && <p className="bill" role="status">{dollars.format(labelReceipt.usd)} · {labelReceipt.input + labelReceipt.output} токенов за чтение этикетки</p>}
    {searchReceipt && <p className="bill" role="status">{dollars.format(searchReceipt.usd)} · {searchReceipt.input + searchReceipt.output} токенов за поиск КБЖУ</p>}
</>}
    {product && <div className="product-result">
      <button type="button" className="link" onClick={() => {setProduct(undefined);onProductSelected(false);}}>← К поиску</button>
      <h3 ref={heading} tabIndex={-1}>{product.name}{product.brand && " · " + product.brand}</h3>
      <p className="field-note">На 100 {product.unit} · {number.format(product.kcal)} ккал · {macros.map(({key, short}) => short + " " + number.format(product[key])).join(" · ")}</p>
      {product.saved && <p className="field-note">{product.barcode ? "Из общего каталога по штрихкоду" : "Из твоих сохранённых продуктов"}</p>}
      <div className="inline-fields">
        <label>{product.unit === "г" ? "Вес порции, г" : "Объём порции, мл"}<input name="product-quantity" inputMode="decimal" maxLength={7} value={amount} onChange={(event) => setAmount(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              save();
            }
          }} /></label>
        <button type="button" className="primary" disabled={!portion || tooLarge || invalidCode} onClick={save}>{saveLabel}</button>
      </div>
      {portion && !tooLarge && <p className="field-note">В порции · {portion.kcal} ккал · {macros.map(({key, short}) => short + " " + number.format(portion[key])).join(" · ")}</p>}
      <details className="product-details"><summary>Штрихкод и источник</summary>
      {linkCode && !binding && <p className="field-note">{product.saved ? "Штрихкод" : "При сохранении добавим в общий каталог ·"} {linkCode}</p>}
      {(!product.saved || !product.barcode || productCode(linkCode) !== productCode(product.barcode)) && <>
        <button type="button" className="link" onClick={() => setBinding(!binding)}>{binding ? "Скрыть ввод штрихкода" : linkCode ? "Изменить штрихкод" : "Привязать штрихкод"}</button>
        {binding && <div>
          <label>Штрихкод продукта<input value={linkCode} maxLength={23} inputMode="numeric" onChange={(event) => setLinkCode(event.target.value)} /></label>
          {active && <LiveBarcode onCode={(value) => {setLinkCode(value);setBinding(false);}} onClose={() => setBinding(false)} />}
        </div>}
      </>}
      {invalidCode && <p className="field-note">Проверь цифры штрихкода или очисти поле.</p>}
      {source && <a href={source.url} target="_blank" rel="noreferrer">{source.title}</a>}
      {product.provider === "web" && <>
        {(product.note || product.productNote) && <p className="field-note">{product.note || product.productNote}</p>}
        {product.sources?.length ? product.sources.map((link) => <a key={link.url} href={link.url} target="_blank" rel="noreferrer">{link.title || new URL(link.url).hostname}</a>)
          : !product.url && <p className="field-note">Поиск не вернул ссылку на товар. КБЖУ приблизительные.</p>}
      </>}
      {product.provider === "label" && <p className="field-note">{product.note || "Прочитано с этикетки. Сверь цифры на фото."}</p>}
    {labelReceipt && <p className="bill" role="status">{dollars.format(labelReceipt.usd)} · {labelReceipt.input + labelReceipt.output} токенов за чтение этикетки</p>}
    {searchReceipt && <p className="bill" role="status">{dollars.format(searchReceipt.usd)} · {searchReceipt.input + searchReceipt.output} токенов за поиск КБЖУ</p>}
      </details>
      <button className="link" type="button" onClick={() => {
        if (portion && !tooLarge) onApply(portion, "КБЖУ рассчитаны для введённой порции.", source);
        setProduct(undefined); onProductSelected(false); onManual();
      }}>Перейти к ручному вводу</button>
      {tooLarge && <p className="error" role="alert">КБЖУ порции выше допустимых значений дневника.</p>}
      {amount && !portion && <p className="field-note">Введи количество от 0,1 до 10 000 с точностью до одного знака.</p>}
    </div>}
  </fieldset>;
}
