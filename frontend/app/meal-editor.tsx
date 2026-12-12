"use client";

import { Pencil, ScanBarcode, Camera, Check, Plus, ScanLine, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { preparePhoto } from "./photo";
import { EstimateBreakdown } from "./estimate-breakdown";
import { ProductScanner, type ProductCard } from "./product-scanner";
import { RecentMeals } from "./recent-meals";
import { api, dateKey, dollars, kinds, macros, message, RequestError, type Estimate, type EstimateItem, type Kind, type Meal, type Portion, type Receipt, type Source } from "./model";

import { recipePortion, type Recipe } from "./recipes";

export type Editor = { recipe?: Recipe; meal?: Meal; kind?: Kind; preset?: Partial<Portion>; planned?: boolean };

function timeValue(value?: string) {
  const d = value ? new Date(value) : new Date();
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

const inputs = { kcal: "Калории, ккал", protein: "Белки, г", fat: "Жиры, г", carbs: "Углеводы, г" } as const;
const limits = { kcal: 10000, protein: 1000, fat: 1000, carbs: 2000 };
type EntryFields = Record<keyof Portion, string>;
function fields(value?: Partial<Portion>): EntryFields {
  return {
    name: value?.name ?? "",
    grams: value?.grams ? String(value.grams) : "",
    kcal: value?.kcal === undefined ? "" : String(value.kcal),
    protein: value?.protein === undefined ? "" : String(value.protein),
    fat: value?.fat === undefined ? "" : String(value.fat),
    carbs: value?.carbs === undefined ? "" : String(value.carbs),
  };
}

export function MealEditor({ entry, date, ai, onClose, onSaved }: {
  entry: Editor;
  date: string;
  ai: boolean;
  onClose: () => void;
  onSaved: (date: string, notice: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  const [initialValues] = useState(() => fields(entry.meal ?? entry.preset));
  const [productSelected, setProductSelected] = useState(false);
  const [method, setMethod] = useState<"catalog" | "estimate" | "manual">(entry.preset || entry.meal ? "manual" : "catalog");
  const recipe = entry.recipe;
  const [unit, setUnit] = useState<"grams" | "servings">(recipe?.grams ? "grams" : "servings");
  const [amount, setAmount] = useState(recipe?.grams ? "" : "1");
  const [yieldGrams, setYieldGrams] = useState(String(recipe?.grams || ""));
  const factor = recipe ? Number(amount.replace(",", ".")) / (unit === "grams" ? Number(yieldGrams.replace(",", ".")) : recipe.servings) : 0;
  const slice = recipe && Number.isFinite(factor) && factor > 0 ? recipePortion(recipe, factor) : undefined;
  const [values, setValues] = useState(initialValues);
  const [kind, setKind] = useState<Kind>(entry.meal?.kind ?? entry.kind ?? "breakfast");
  const [day, setDay] = useState(entry.meal ? dateKey(new Date(entry.meal.eatenAt)) : date);
  const [initialTime] = useState(() => timeValue(entry.meal?.eatenAt));
  const [time, setTime] = useState(initialTime);
  const [description, setDescription] = useState("");
  const [image, setImage] = useState("");
  const [photoError, setPhotoError] = useState("");
  const [search, setSearch] = useState(false);
  const [pending, setPending] = useState<"photo" | "scan" | "estimate" | "save" | "delete" | null>(null);
  const [question, setQuestion] = useState("");
  const [reply, setReply] = useState("");
  const [estimateError, setEstimateError] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [receipt, setReceipt] = useState<Receipt>();
  const [items, setItems] = useState<EstimateItem[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [productNote, setProductNote] = useState<{ text: string; source?: Source }>();
  const [confirm, setConfirm] = useState(false);
  const endpoint = entry.planned ? "plan" : "meals";

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  const reviewingEstimate = method === "estimate" && items.length > 0;
  const showFields = method === "manual" || reviewingEstimate;
  const dirty = (!!recipe && amount !== (recipe.grams ? "" : "1")) || productSelected || Boolean(description || image) ||
    Object.entries(initialValues).some(([key, value]) => value !== values[key as keyof EntryFields]) ||
    kind !== (entry.meal?.kind ?? entry.kind ?? "breakfast") ||
    day !== (entry.meal ? dateKey(new Date(entry.meal.eatenAt)) : date) ||
    time !== initialTime;

  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function close() {
    if (!pending && (!dirty || window.confirm("Закрыть запись без сохранения?"))) onClose();
  }

  async function photo(file?: File) {
    if (!file) return;
    setPhotoError("");
    setImage("");
    setPending("photo");
    try {
      setImage(await preparePhoto(file, "meal"));
    } catch (error) {
      setPhotoError(error instanceof Error ? error.message : "Не удалось открыть фото.");
    } finally { setPending(null); }
  }

  function clearEstimate() {
    setQuestion(""); setReply(""); setEstimateError(""); setReceipt(undefined); setNote(""); setSources([]); setItems([]);
  }

  async function estimate() {
    setPending("estimate");
    setEstimateError(""); setReceipt(undefined); setNote(""); setSources([]); setItems([]);
    try {
      const result = await api<Estimate>("estimate", { method: "POST", body: { description, image, search, clarification: reply, question } });
      setQuestion(""); setReply("");
      setValues(fields(result));
      setProductNote(undefined);
      setReceipt(result.receipt);
      setNote(search && !result.sources?.length ? [result.note, "Поиск не вернул ссылку на товар. Цифры приблизительные."].filter(Boolean).join(" ") : result.note);
      setItems(result.items ?? []);
      setSources(result.sources ?? []);
      if (window.matchMedia("(pointer: fine)").matches) titleField.current?.focus();
    } catch (error) {
      if (error instanceof RequestError && error.needsReply) { setQuestion(message(error)); setReply(""); }
      else setEstimateError(message(error));
      if (error instanceof RequestError) setReceipt(error.receipt);
    } finally { setPending(null); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (recipe) {
      if (!slice) return;
      void savePortion({ name: recipe.name, grams: unit === "grams" ? Number(amount.replace(",", ".")) : slice.grams ?? 0,
        kcal: slice.kcal ?? Number(values.kcal), protein: slice.protein ?? Number(values.protein), fat: slice.fat ?? Number(values.fat), carbs: slice.carbs ?? Number(values.carbs) });
      return;
    }
    if (!showFields) return;
    void savePortion({ name: values.name.trim(), grams: Number(values.grams), kcal: Number(values.kcal),
      protein: Number(values.protein), fat: Number(values.fat), carbs: Number(values.carbs) });
  }

  async function savePortion(portion: Portion, product?: ProductCard) {
    if (pending) return;
    const local = new Date(day + "T" + time);
    if (!day || day < "2000-01-01" || day > "2100-12-31" || !Number.isFinite(local.getTime()) || timeValue(local.toISOString()) !== time) {
      setError("Выберите действительное местное время.");
      return;
    }
    setPending("save");
    setError("");
    try {
      await api<Meal>(entry.meal ? endpoint + "/" + entry.meal.id : endpoint, {
        method: entry.meal ? "PUT" : "POST",
        body: { kind, eatenAt: local.toISOString(), ...portion, product },
      });
      onSaved(day, entry.meal ? "Изменения сохранены." : entry.planned ? "Блюдо добавлено в план." : "Приём пищи добавлен.");
    } catch (error) {
      setError(message(error));
      setPending(null);
    }
  }

  async function remove() {
    if (!entry.meal) return;
    setPending("delete");
    setError("");
    try {
      await api(endpoint + "/" + entry.meal.id, { method: "DELETE" });
      onSaved(date, "Запись удалена.");
    } catch (error) {
      setError(message(error));
      setPending(null);
    }
  }

  return <dialog className="editor" ref={dialog} aria-labelledby="editor-heading" onCancel={(event) => {
    event.preventDefault();
    close();
  }}>
    <div className="editor-header">
      <h2 id="editor-heading">{recipe ? recipe.name : productSelected ? "Порция продукта" : entry.meal ? "Редактировать запись" : entry.planned ? "Добавить блюдо в план" : "Добавить еду"}</h2>
      <button type="button" className="icon-button" aria-label="Закрыть" onClick={close} disabled={!!pending}><X size={21} aria-hidden="true" /></button>
    </div>
    <form onSubmit={save} className="editor-form" autoComplete="off">
      {recipe && <fieldset className="recipe-portion" disabled={!!pending}>
        <legend>Моя порция</legend>
        <p className="field-note">Всё блюдо{recipe.grams > 0 && " · " + recipe.grams + " г"}{recipe.hasNutrition && " · " + recipe.kcal + " ккал"}</p>
        <div className="entry-methods" role="group" aria-label="Как измерить порцию">
          {(["grams","servings"] as const).map((value) => <button key={value} type="button" aria-pressed={value === unit} onClick={() => {if (unit !== value) {setUnit(value);setAmount(value === "grams" ? "" : "1");}}}>{value === "grams" ? "В граммах" : "В порциях"}</button>)}
        </div>
        {unit === "grams" && !recipe.grams && <label>Вес всего готового блюда, г<input type="number" step="0.1" min="0.1" max="10000" required value={yieldGrams} onChange={(e) => setYieldGrams(e.target.value)} /></label>}
        <label>{unit === "grams" ? "Вес моей порции, г" : "Количество порций"}<input type="number" inputMode="decimal" step={unit === "grams" ? "0.1" : "any"} min={unit === "grams" ? "0.1" : "0.01"} max={unit === "grams" ? 10000 : 100} required value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        {slice && recipe.hasNutrition && <p role="status">В порции · {slice.kcal} ккал · Б {slice.protein} · Ж {slice.fat} · У {slice.carbs} г</p>}
        {!recipe.hasNutrition && <><p className="field-note">В рецепте пока нет КБЖУ. Введи значения для этой порции.</p><div className="numeric-fields">{(["kcal","protein","fat","carbs"] as const).map(key => <label key={key}>{inputs[key]}<input type="number" min="0" max={limits[key]} step={key==="kcal" ? 1 : 0.1} required value={values[key]} onChange={e => setValues({...values,[key]:e.target.value})} /></label>)}</div></>}
      </fieldset>}
      <details className="meal-timing" key={productSelected ? "selected" : "start"}><summary>{kinds[kind]} · {time} · {day}</summary><fieldset disabled={!!pending}>
        <legend className="sr-only">Приём пищи и время</legend>
        <div className="editor-datetime">
          <label>Приём пищи<select name="kind" value={kind} onChange={(event) => setKind(event.target.value as Kind)}>
            {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label>Дата<input name="date" type="date" value={day} min="2000-01-01" max="2100-12-31" required onChange={(event) => setDay(event.target.value)} /></label>
          <label>Время<input name="time" type="time" value={time} required onChange={(event) => setTime(event.target.value)} /></label>
        </div>
      </fieldset></details>
      {!recipe && !productSelected && !reviewingEstimate && (!entry.preset || ai) && <div className="entry-methods" role="group" aria-label="Способ записи">
        {([{key:"catalog",label:"Продукт",icon:ScanBarcode},{key:"estimate",label:"Фото и текст",icon:Camera},{key:"manual",label:"Вручную",icon:Pencil}] as const)
          .filter(({key}) => (!entry.preset || key !== "catalog") && (ai || key !== "estimate")).map(({key,label,icon:Icon}) => <button key={key} type="button" aria-pressed={method === key} disabled={!!pending}
            onClick={() => setMethod(key)}><Icon size={18} aria-hidden="true" />{label}</button>)}
      </div>}
      {!recipe && method === "manual" && !entry.meal && !entry.preset && <RecentMeals disabled={!!pending} onUse={(portion) => {
        setValues(fields(portion)); setMethod("manual"); setProductNote(undefined); clearEstimate();
      }} />}
      {!recipe && !entry.preset && <div hidden={method !== "catalog"}><ProductScanner active={method === "catalog"} onManual={() => setMethod("manual")} ai={ai} disabled={!!pending} saveLabel={entry.meal ? "Сохранить изменения" : entry.planned ? "Добавить в план" : "Добавить в дневник"} onProductSelected={setProductSelected} onSavePortion={savePortion} onDescribe={(text) => {
        if (text) setDescription(text);
        setSearch(false);
        clearEstimate();
        setMethod("estimate");
        requestAnimationFrame(() => descriptionField.current?.focus());
      }} onBusy={(busy) => setPending(busy ? "scan" : null)} onApply={(portion, text, source) => {
        setValues(fields(portion)); setProductNote({ text, source }); clearEstimate();
      }} /></div>}
      {!recipe && ai && method === "estimate" && <fieldset className="estimate-box" disabled={!!pending}>
        <legend><ScanLine size={17} aria-hidden="true" /> Оценка DeepSeek</legend>
        {!reviewingEstimate && <>{!question && <><label>Описание порции<textarea ref={descriptionField} name="description" rows={2} maxLength={400} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Например, 3 варёных яйца или 200 г йогурта с названием бренда…" /></label>
        <p className="field-note">Можно просто сфотографировать тарелку. Получишь примерную порцию и сможешь поправить цифры перед сохранением.</p>
        <label className="upload">
          <Camera size={19} aria-hidden="true" />
          <span>{image ? "Заменить фото" : "Добавить фото"}</span>
          <input name="photo" type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void photo(file); }} />
        </label>
        {image && <div className="photo-row">
          {/* The preview is a local data URL that is discarded when the editor closes. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img width="56" height="56" src={image} alt="Фото для анализа" />
          <button type="button" className="link" onClick={() => setImage("")}>Убрать фото</button>
        </div>}
        {photoError && <p className="error" role="alert">{photoError}</p>}
        <label className="checkbox"><input name="search" type="checkbox" checked={search} onChange={(event) => setSearch(event.target.checked)} /> Поиск по бренду в интернете</label>
        </>}
        {question && <div className="clarify-box"><p>{description || "Фото блюда"}</p><label>{question}<input autoFocus value={reply} maxLength={400} onChange={(e) => setReply(e.target.value)} placeholder="Например, 180 г…" /></label><button className="link" type="button" onClick={() => {setQuestion("");setReply("");}}>Изменить описание</button></div>}
        <button type="button" className="secondary" onClick={estimate} disabled={!!pending || (!description.trim() && !image) || (!!question && !reply.trim())}>
          {pending === "estimate" ? "Считаем КБЖУ…" : pending === "photo" ? "Готовим фото…" : question ? "Учесть уточнение" : search ? "Найти и оценить КБЖУ" : "Оценить КБЖУ"}
        </button>
        <p className="field-note">Описание и фото отправляются в DeepSeek по этой кнопке.</p>
        </>}
        {reviewingEstimate && <button className="link" type="button" onClick={clearEstimate}>← К описанию блюда</button>}
        {estimateError && <p className="error" role="alert">{estimateError}</p>}
        {(note || receipt) && <div className="estimate-note" role="status">
          {note && <p>{note}</p>}
          {receipt && <p>{dollars.format(receipt.usd)} · {receipt.input + receipt.output} токенов</p>}
        </div>}
        <EstimateBreakdown items={items} />
        {sources.length > 0 && <ul className="sources">
          {sources.map((source) => <li key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.title || new URL(source.url).hostname}</a></li>)}
        </ul>}
      </fieldset>}
      {!recipe && showFields && <fieldset disabled={!!pending}>
        <legend>{entry.planned ? "Данные для плана" : "Данные для дневника"}</legend>
        {productNote && <p className="field-note" role="status">{productNote.text} {productNote.source && <a href={productNote.source.url} target="_blank" rel="noreferrer">{productNote.source.title}</a>}</p>}
        <label>Название<input name="meal" ref={titleField} value={values.name} onChange={(event) => setValues({ ...values, name: event.target.value })} maxLength={160} required /></label>
        <label>Вес, г <span className="optional">(если известен)</span><input name="grams" type="number" inputMode="decimal" min={0} max={10000} step="0.1" value={values.grams} onChange={(event) => setValues({ ...values, grams: event.target.value })} /></label>
        <div className="numeric-fields">
          {(["kcal", ...macros.map(({key}) => key)] as const).map((key) => <label key={key}>{inputs[key]}
            <input name={key} type="number" inputMode={key === "kcal" ? "numeric" : "decimal"} value={values[key]} min={0} max={limits[key]} step={key === "kcal" ? 1 : 0.1} required onChange={(event) => setValues({ ...values, [key]: event.target.value })} />
          </label>)}
        </div>
      </fieldset>}
      {error && <p className="error" role="alert">{error}</p>}
      {(recipe || showFields) && <div className="editor-actions">
        <button className="primary" disabled={!!pending}>
          {entry.meal ? <Check size={18} aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}
          {pending === "save" ? "Сохраняем…" : entry.meal ? "Сохранить изменения" : entry.planned ? "Добавить в план" : "Добавить в дневник"}
        </button>
        {entry.meal && <button className="danger" type="button" disabled={!!pending} onClick={() => setConfirm(true)}>
          <Trash2 size={17} aria-hidden="true" /> Удалить запись
        </button>}
      </div>}
      {confirm && <div className="delete-confirm">
        <p>Удалить «{entry.meal?.name}» {entry.planned ? "из плана" : "из дневника"}?</p>
        <button className="danger" type="button" disabled={!!pending} onClick={remove}>{pending === "delete" ? "Удаляем…" : "Удалить"}</button>
        <button className="secondary" type="button" disabled={!!pending} onClick={() => setConfirm(false)}>Отмена</button>
      </div>}
    </form>
  </dialog>;
}
