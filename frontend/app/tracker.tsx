"use client";

import { ArrowRight, Bell, CalendarDays, Check, ClipboardList, Dumbbell, NotebookPen, Plus, Search, Utensils, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarFriend } from "./tracker-art";
import { api, dateKey, message, monday, readable, timeFormat, weekday } from "./model";

type Kind = "task" | "note" | "workout";
type Section = "today" | "plans" | "workouts";
type Step = { label: string; done: boolean };
type Draft = { kind: Kind; title: string; body: string; day: string | null; reminder: string | null; done: boolean; minutes: number; steps: Step[] };
type Item = Draft & { id: string; completedAt: string | null };
const headings = { task: "Дела", note: "Заметки", workout: "Тренировки" };
const actions = { task: "Новое дело", note: "Новая заметка", workout: "Новая тренировка" };
const emptyText = { task: "Добавьте первое дело, чтобы держать планы под рукой.", note: "Запишите мысль, идею или то, что хочется запомнить.", workout: "Запланируйте занятие и добавьте упражнения, которые хотите выполнить." };

function localReminder(value: string) {
  const d = new Date(value);
  return dateKey(d) + "T" + [d.getHours(), d.getMinutes()].map((v) => String(v).padStart(2, "0")).join(":");
}

export function Tracker({ section, today, onFood }: { section: Section; today: string; onFood: () => void }) {
  const [kind, setKind] = useState<"task" | "note">("task");
  const [items, setItems] = useState<Item[]>();
  const [editor, setEditor] = useState<{ draft: Draft; id?: string }>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [search, setSearch] = useState("");
  const [history, setHistory] = useState(false);
  const [clock, setClock] = useState(() => Date.now());

  useEffect(() => {
    const controller = new AbortController();
    api<Item[]>("tracker", { signal: controller.signal }).then(setItems).catch((err) => {
      if (!controller.signal.aborted) setError(message(err));
    });
    return () => controller.abort();
  }, [retry]);
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const mode = section === "workouts" ? "workout" : kind;
  const entries = (items ?? []).filter((item) => item.kind === mode);
  const completedThisWeek = entries.filter((item) => item.completedAt && dateKey(new Date(item.completedAt)) >= monday(today));
  const matches = mode === "note" ? entries.filter((item) =>
    (item.title + "\n" + item.body).toLocaleLowerCase("ru").includes(search.trim().toLocaleLowerCase("ru"))) :
    entries.filter((item) => item.done === history).sort((a, b) => history ? (b.completedAt ?? "").localeCompare(a.completedAt ?? "") : (a.day ?? "9999").localeCompare(b.day ?? "9999"));
  const due = (items ?? []).filter((item) => !item.done && item.kind !== "note" &&
    ((item.day !== null && item.day <= today) || (item.reminder !== null && Date.parse(item.reminder) <= clock)));
  const errors = error && <p className="error" role="alert">{error}</p>;

  function add(next: Kind) {
    setEditor({ draft: { kind: next, title: "", body: "", day: next === "note" ? null : today, reminder: null, done: false, minutes: 0, steps: [] } });
  }

  async function save(draft: Draft, id?: string) {
    try {
      const updated = await api<Item>(id ? "tracker/" + id : "tracker", { method: id ? "PUT" : "POST", body: draft });
      setItems((current) => [updated, ...(current ?? []).filter((item) => item.id !== updated.id)]);
      setNotice(draft.done ? "Отмечено как выполненное." : "Сохранено.");
    } catch (err) {
      throw new Error(message(err));
    }
  }

  async function change(item: Item, updates: Partial<Draft>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { id, kind, title, body, day, reminder, done, minutes, steps } = item;
      await save({ kind, title, body, day, reminder, done, minutes, steps, ...updates }, id);
    }
    catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }

  async function remove(id: string) {
    await api("tracker/" + id, { method: "DELETE" });
    setItems((current) => current?.filter((item) => item.id !== id));
    setNotice("Запись удалена.");
  }

  function card(item: Item) {
    const past = item.day !== null && item.day < today;
    const dueNow = item.reminder && Date.parse(item.reminder) <= clock;
    return <article className="tracker-card" key={item.id}>
      <div className="tracker-card-head">
        {item.kind !== "note" && <button type="button" className="tracker-check" aria-label={(item.done ? "Вернуть в планы: " : "Отметить выполненным: ") + item.title}
          disabled={busy} onClick={() => void change(item, { done: !item.done })}>{item.done && <Check size={19} aria-hidden="true" />}</button>}
        <div><h3>{item.title}</h3>
          <div className="tracker-meta">
            {item.day && <span className={!item.done && past ? "error" : undefined}><CalendarDays size={15} aria-hidden="true" />{readable(item.day)}{!item.done && past && " · Просрочено"}</span>}
            {item.reminder && <span className={!item.done && dueNow ? "error" : undefined}><Bell size={15} aria-hidden="true" />{readable(dateKey(new Date(item.reminder)))} · {timeFormat.format(new Date(item.reminder))}{!item.done && dueNow && " · Пора"}</span>}
            {item.completedAt && <span><Check size={15} aria-hidden="true" />Готово {readable(dateKey(new Date(item.completedAt)))}</span>}
            {item.minutes > 0 && <span>{item.minutes} мин</span>}
          </div>
        </div>
        <button type="button" className="icon-button tracker-edit" disabled={busy} aria-label={"Редактировать: " + item.title} onClick={() => {
          const { id, kind, title, body, day, reminder, done, minutes, steps } = item;
          setEditor({ id, draft: { kind, title, body, day, reminder, done, minutes, steps } });
        }}><NotebookPen size={18} aria-hidden="true" /></button>
      </div>
      {item.body && <p className="tracker-body">{item.body}</p>}
      {item.steps.length > 0 && <fieldset className="tracker-steps">
        <legend>Упражнения · {item.steps.filter((step) => step.done).length} из {item.steps.length}</legend>
        {item.steps.map((step, index) => <label key={index}><input type="checkbox" checked={step.done} disabled={busy}
          onChange={() => void change(item, { steps: item.steps.map((other, at) => at === index ? { ...other, done: !other.done } : other) })} /><span>{step.label}</span></label>)}
      </fieldset>}
    </article>;
  }

  const loading = !items && (error ? <div className="tracker-empty">{errors}<button type="button" className="secondary" onClick={() => { setError(""); setRetry(retry + 1); }}>Повторить</button></div>
    : <p className="tracker-empty" role="status">Открываем записи…</p>);

  return <>
    {section === "today" ? <>
      <section className="today-hero" aria-labelledby="today-title">
        <div><p className="today-date"><CalendarDays size={18} aria-hidden="true" /><time dateTime={today}>{weekday(today)}, {readable(today)}</time></p>
          <h1 id="today-title">Сегодня</h1>
          <p>Планы, тренировки и питание на день.</p>
          <button type="button" className="primary" disabled={!items} onClick={() => add("task")}><Plus size={19} aria-hidden="true" /> Новое дело</button>
        </div>
        <CalendarFriend />
      </section>
      {loading}
      {items && <div className="today-grid">
        {([{ key: "task", icon: ClipboardList, route: "#plans", link: "К списку дел" }, { key: "workout", icon: Dumbbell, route: "#workouts", link: "К тренировкам" }] as const).map(({ key, icon: Icon, route, link }) => {
          const pending = due.filter((item) => item.kind === key);
          const completed = items.filter((item) => item.kind === key && item.completedAt && dateKey(new Date(item.completedAt)) === today).length;
          return <section className="today-panel" key={key} aria-labelledby={"today-" + key}>
            <div className="today-panel-head"><span className={"today-stamp " + key}><Icon size={22} aria-hidden="true" /></span>
              <div><h2 id={"today-" + key}>{headings[key]}</h2><p>{pending.length} в планах{completed > 0 && " · " + completed + " выполнено"}</p></div></div>
            {pending.length > 0 ? <div className="tracker-list">{pending.slice(0, 3).map(card)}</div> : <p className="today-no-plans">На сегодня ничего не запланировано.</p>}
            <a className="tracker-link" href={route}>{link}<ArrowRight size={17} aria-hidden="true" /></a>
          </section>;
        })}
      </div>}
      <section className="today-panel today-food" aria-labelledby="today-food"><span className="today-stamp food"><Utensils size={22} aria-hidden="true" /></span>
        <div><h2 id="today-food">Дневник питания</h2><p>Запишите приём пищи и проверьте КБЖУ.</p></div>
        <button type="button" className="secondary" onClick={onFood}><Plus size={18} aria-hidden="true" /> Добавить еду</button>
      </section>
    </> : <>
      <div className="page-heading tracker-heading"><div><h1>{section === "plans" ? "Планы" : "Тренировки"}</h1>
        <p>{section === "plans" ? "Дела, сроки и мысли, которые хочется сохранить." : "План занятий, список упражнений и история."}</p></div>
        <button type="button" className="primary" disabled={!items} onClick={() => add(mode)}><Plus size={20} aria-hidden="true" />{actions[mode]}</button>
      </div>
      {section === "workouts" && items && <p className="tracker-week">На этой неделе выполнено <strong>{completedThisWeek.length}</strong> · <strong>{completedThisWeek.reduce((total, item) => total + item.minutes, 0)}</strong> мин</p>}
      {section === "plans" && <div className="tracker-tabs" aria-label="Разделы планов">
        <button className="secondary" type="button" aria-pressed={kind === "task"} onClick={() => { setKind("task"); setHistory(false); }}><ClipboardList size={18} aria-hidden="true" />Дела</button>
        <button className="secondary" type="button" aria-pressed={kind === "note"} onClick={() => setKind("note")}><NotebookPen size={18} aria-hidden="true" />Заметки</button>
      </div>}
      {mode === "note" ? <label className="tracker-search"><Search size={18} aria-hidden="true" /><span className="sr-only">Поиск по заметкам</span><input type="search" value={search} onChange={(e) => setSearch(e.currentTarget.value)} placeholder="Поиск по заметкам…" /></label> :
        <div className="tracker-filter">
          <div className="tracker-tabs" aria-label="Статус записей">
            <button type="button" className="secondary" aria-pressed={!history} onClick={() => setHistory(false)}>В планах <span>{entries.filter((item) => !item.done).length}</span></button>
            <button type="button" className="secondary" aria-pressed={history} onClick={() => setHistory(true)}>Выполнено <span>{entries.filter((item) => item.done).length}</span></button>
          </div>
          <a className="tracker-link" href="#settings"><Bell size={17} aria-hidden="true" />Уведомления</a>
        </div>}
      {loading}
      {items && (matches.length ? <div className="tracker-list tracker-list-wide">{matches.map(card)}</div> :
        <p className="tracker-empty">{history && mode !== "note" ? "Выполненных записей пока нет." : mode === "note" && search.trim() ? "По этому запросу ничего не найдено." : emptyText[mode]}</p>)}
    </>}
    {items && errors}
    <p className="sr-only" role="status">{notice}</p>
    {editor && <TrackerEditor {...editor} close={() => setEditor(undefined)} onSave={async (draft) => {
      await save(draft, editor.id);
      if (section !== "today" && draft.kind !== "note") setHistory(draft.done);
      setEditor(undefined);
    }} onRemove={editor.id ? async () => { await remove(editor.id!); setEditor(undefined); } : undefined} />}
  </>;
}

function TrackerEditor({ draft, id, close, onSave, onRemove }: { draft: Draft; id?: string; close: () => void; onSave: (draft: Draft) => Promise<void>; onRemove?: () => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [steps, setSteps] = useState(draft.steps);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => { el?.close(); };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const reminder = String(values.get("reminder") ?? "");
    setBusy(true);
    setError("");
    try {
      await onSave({ ...draft, title: String(values.get("title")), body: String(values.get("body")),
        day: String(values.get("day") ?? "") || null, reminder: reminder ? new Date(reminder).toISOString() : null,
        minutes: Number(values.get("minutes") ?? 0), steps: steps.filter((step) => step.label.trim()) });
    } catch (err) { setError(message(err)); setBusy(false); }
  }

  return <dialog className="editor tracker-editor" ref={dialog} aria-labelledby="tracker-editor-title" onCancel={(event) => {
    event.preventDefault();
    if (!busy) close();
  }}>
    <div className="editor-head"><h2 id="tracker-editor-title">{id ? "Редактировать запись" : actions[draft.kind]}</h2>
      <button type="button" className="icon-button" disabled={busy} aria-label="Закрыть" onClick={close}><X size={20} aria-hidden="true" /></button></div>
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        <label>Название<input name="title" required maxLength={140} defaultValue={draft.title} placeholder={draft.kind === "workout" ? "Например, тренировка ног" : undefined} /></label>
        <label>{draft.kind === "note" ? "Текст заметки" : "Подробности"}<textarea name="body" maxLength={4000} rows={draft.kind === "note" ? 6 : 3} defaultValue={draft.body} /></label>
        {draft.kind !== "note" && <div className="tracker-fields">
          <label>Дата<input type="date" name="day" min="2000-01-01" max="2100-12-31" defaultValue={draft.day ?? ""} /></label>
          <label>Напомнить в<input type="datetime-local" name="reminder" min="2000-01-01T00:00" max="2100-12-31T23:59" defaultValue={draft.reminder ? localReminder(draft.reminder) : ""} /></label>
        </div>}
        {draft.kind !== "note" && <p className="field-note">Напоминание использует местное время. Push включается в профиле.</p>}
        {draft.kind === "workout" && <div className="workout-fields">
          <label>Длительность, мин<input type="number" name="minutes" min={0} max={1440} inputMode="numeric" defaultValue={draft.minutes || ""} /></label>
          <fieldset className="workout-exercises"><legend>Упражнения</legend>
            {steps.map((step, index) => <div className="exercise-field" key={index}><input value={step.label} maxLength={140}
              placeholder="Приседания · 3 × 10" aria-label={"Упражнение " + (index + 1)}
              onChange={(event) => { const label = event.currentTarget.value; setSteps((current) => current.map((other, at) => at === index ? { ...other, label } : other)); }} />
              <button type="button" className="icon-button" aria-label={"Убрать упражнение " + (index + 1)} onClick={() => setSteps((current) => current.filter((_, at) => at !== index))}><X size={18} aria-hidden="true" /></button></div>)}
            <button type="button" className="secondary" disabled={steps.length >= 24} onClick={() => setSteps((current) => [...current, { label: "", done: false }])}><Plus size={17} aria-hidden="true" /> Упражнение</button>
          </fieldset>
        </div>}
      </fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="tracker-editor-actions">
        <button type="submit" className="primary" disabled={busy}>{busy ? "Сохраняем…" : "Сохранить"}</button>
        {onRemove && !deleting && <button type="button" className="danger" disabled={busy} onClick={() => setDeleting(true)}>Удалить</button>}
      </div>
      {deleting && <div className="tracker-editor-actions" role="group" aria-label="Удаление записи">
        <button type="button" className="danger" disabled={busy} onClick={async () => {
          setBusy(true);
          try { await onRemove?.(); }
          catch (err) { setError(message(err)); setBusy(false); }
        }}>Удалить запись</button><button type="button" className="secondary" disabled={busy} onClick={() => setDeleting(false)}>Отмена</button>
      </div>}
    </form>
  </dialog>;
}
