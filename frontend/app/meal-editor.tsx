"use client";

import { Camera, Check, Plus, ScanLine, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, dateKey, dollars, kinds, macros, message, RequestError, type Estimate, type Kind, type Meal, type Portion, type Receipt, type Source } from "./model";

export type Editor = { meal?: Meal; kind?: Kind };

async function compress(file: File): Promise<string> {
  if (file.size > 20_000_000) throw new Error("Выберите фото размером до 20 МБ.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw new Error("Выберите фото JPEG, PNG или WebP."); });
    const ratio = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Не удалось обработать фото.");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function timeValue(value?: string) {
  const d = value ? new Date(value) : new Date();
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

const inputs = { kcal: "Калории, ккал", protein: "Белки, г", fat: "Жиры, г", carbs: "Углеводы, г" } as const;
const limits = { kcal: 10000, protein: 1000, fat: 1000, carbs: 2000 };
type EntryFields = Record<keyof Portion, string>;
function fields(value?: Portion): EntryFields {
  return {
    name: value?.name ?? "",
    grams: value?.grams ? String(value.grams) : "",
    kcal: value ? String(value.kcal) : "",
    protein: value ? String(value.protein) : "",
    fat: value ? String(value.fat) : "",
    carbs: value ? String(value.carbs) : "",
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
  const [initialValues] = useState(() => fields(entry.meal));
  const [values, setValues] = useState(initialValues);
  const [kind, setKind] = useState<Kind>(entry.meal?.kind ?? entry.kind ?? "breakfast");
  const [day, setDay] = useState(entry.meal ? dateKey(new Date(entry.meal.eatenAt)) : date);
  const [initialTime] = useState(() => timeValue(entry.meal?.eatenAt));
  const [time, setTime] = useState(initialTime);
  const [description, setDescription] = useState("");
  const [image, setImage] = useState("");
  const [photoError, setPhotoError] = useState("");
  const [search, setSearch] = useState(false);
  const [pending, setPending] = useState<"photo" | "estimate" | "save" | "delete" | null>(null);
  const [estimateError, setEstimateError] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [receipt, setReceipt] = useState<Receipt>();
  const [sources, setSources] = useState<Source[]>([]);
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  const dirty = Boolean(description || image) ||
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
      setImage(await compress(file));
    } catch (error) {
      setPhotoError(error instanceof Error ? error.message : "Не удалось открыть фото.");
    } finally { setPending(null); }
  }

  async function estimate() {
    setPending("estimate");
    setEstimateError("");
    setReceipt(undefined);
    setNote("");
    setSources([]);
    try {
      const result = await api<Estimate>("estimate", { method: "POST", body: { description, image, search } });
      setValues(fields(result));
      setReceipt(result.receipt);
      setNote(result.note);
      setSources(result.sources);
      if (window.matchMedia("(pointer: fine)").matches) titleField.current?.focus();
    } catch (error) {
      setEstimateError(message(error));
      if (error instanceof RequestError) setReceipt(error.receipt);
    } finally { setPending(null); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const local = new Date(day + "T" + time);
    if (!Number.isFinite(local.getTime()) || timeValue(local.toISOString()) !== time) {
      setError("Выберите действительное местное время.");
      return;
    }
    setPending("save");
    setError("");
    try {
      await api<Meal>(entry.meal ? "meals/" + entry.meal.id : "meals", {
        method: entry.meal ? "PUT" : "POST",
        body: { kind, eatenAt: local.toISOString(), name: values.name.trim(), grams: Number(values.grams),
          kcal: Number(values.kcal), protein: Number(values.protein), fat: Number(values.fat), carbs: Number(values.carbs) },
      });
      onSaved(day, entry.meal ? "Изменения сохранены." : "Приём пищи добавлен.");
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
      await api("meals/" + entry.meal.id, { method: "DELETE" });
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
      <h2 id="editor-heading">{entry.meal ? "Редактировать запись" : "Добавить еду"}</h2>
      <button type="button" className="icon-button" aria-label="Закрыть" onClick={close} disabled={!!pending}><X size={21} aria-hidden="true" /></button>
    </div>
    <form onSubmit={save} className="editor-form" autoComplete="off">
      <fieldset disabled={!!pending}>
        <legend className="sr-only">Приём пищи и время</legend>
        <div className="editor-datetime">
          <label>Приём пищи<select name="kind" value={kind} onChange={(event) => setKind(event.target.value as Kind)}>
            {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label>Дата<input name="date" type="date" value={day} min="2000-01-01" max="2100-12-31" required onChange={(event) => setDay(event.target.value)} /></label>
          <label>Время<input name="time" type="time" value={time} required onChange={(event) => setTime(event.target.value)} /></label>
        </div>
      </fieldset>
      {ai && <fieldset className="estimate-box" disabled={!!pending}>
        <legend><ScanLine size={17} aria-hidden="true" /> Оценка DeepSeek</legend>
        <label>Описание порции<textarea name="description" rows={2} maxLength={400} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Например, 3 варёных яйца или 200 г йогурта с названием бренда…" /></label>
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
        <button type="button" className="secondary" onClick={estimate} disabled={!!pending || (!description.trim() && !image)}>
          {pending === "estimate" ? "Считаем КБЖУ…" : pending === "photo" ? "Готовим фото…" : "Оценить КБЖУ"}
        </button>
        <p className="field-note">Описание и фото отправляются в DeepSeek по этой кнопке.</p>
        {estimateError && <p className="error" role="alert">{estimateError}</p>}
        {(note || receipt) && <div className="estimate-note" role="status">
          {note && <p>{note}</p>}
          {receipt && <p>{dollars.format(receipt.usd)} · {receipt.input + receipt.output} токенов</p>}
        </div>}
        {sources.length > 0 && <ul className="sources">
          {sources.map((source) => <li key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.title || new URL(source.url).hostname}</a></li>)}
        </ul>}
      </fieldset>}
      <fieldset disabled={!!pending}>
        <legend>Данные для дневника</legend>
        <label>Название<input name="meal" ref={titleField} value={values.name} onChange={(event) => setValues({ ...values, name: event.target.value })} maxLength={160} required /></label>
        <label>Вес, г <span className="optional">(если известен)</span><input name="grams" type="number" inputMode="decimal" min={0} max={10000} step="0.1" value={values.grams} onChange={(event) => setValues({ ...values, grams: event.target.value })} /></label>
        <div className="numeric-fields">
          {(["kcal", ...macros.map(({key}) => key)] as const).map((key) => <label key={key}>{inputs[key]}
            <input name={key} type="number" inputMode={key === "kcal" ? "numeric" : "decimal"} value={values[key]} min={0} max={limits[key]} step={key === "kcal" ? 1 : 0.1} required onChange={(event) => setValues({ ...values, [key]: event.target.value })} />
          </label>)}
        </div>
      </fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="editor-actions">
        <button className="primary" disabled={!!pending}>
          {entry.meal ? <Check size={18} aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}
          {pending === "save" ? "Сохраняем…" : entry.meal ? "Сохранить изменения" : "Добавить в дневник"}
        </button>
        {entry.meal && <button className="danger" type="button" disabled={!!pending} onClick={() => setConfirm(true)}>
          <Trash2 size={17} aria-hidden="true" /> Удалить запись
        </button>}
      </div>
      {confirm && <div className="delete-confirm">
        <p>Удалить «{entry.meal?.name}» из дневника?</p>
        <button className="danger" type="button" disabled={!!pending} onClick={remove}>{pending === "delete" ? "Удаляем…" : "Удалить"}</button>
        <button className="secondary" type="button" disabled={!!pending} onClick={() => setConfirm(false)}>Отмена</button>
      </div>}
    </form>
  </dialog>;
}
