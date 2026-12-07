"use client";

import { ArrowRight, Bell, CalendarDays, CalendarPlus, Check, ChevronLeft, ChevronRight, ClipboardList, Dumbbell, History, NotebookPen, Plus, RotateCcw, Search, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { DashboardHeading, DashboardNutrition, type DashboardFood } from "./dashboard";
import { HealthQuick } from "./health";
import { api, dateKey, localDate, message, monday, readable, shift, timeFormat, weekday } from "./model";

type Kind = "task" | "note" | "workout";
type TrackerProps = { today: string } & (
  { section: "today"; food: DashboardFood; openHistory?: never } |
  { section: "plans" | "workouts"; food?: never; openHistory?: boolean }
);
type Step = { label: string; done: boolean };
type Draft = { kind: Kind; title: string; body: string; day: string | null; plannedTime: string | null; reminder: string | null; done: boolean; minutes: number; steps: Step[] };
type Item = Draft & { id: string; completedAt: string | null; activityDay: string | null };
const actions = { task: "Новое дело", note: "Новая заметка", workout: "Новая тренировка" };
const emptyText = { task: "Добавьте первое дело, чтобы держать планы под рукой.", note: "Запишите мысль, идею или то, что хочется запомнить.", workout: "Запланируйте занятие и добавьте упражнения, которые хотите выполнить." };

function localReminder(value: string) {
  const d = new Date(value);
  return dateKey(d) + "T" + [d.getHours(), d.getMinutes()].map((v) => String(v).padStart(2, "0")).join(":");
}

function itemDraft({ kind, title, body, day, plannedTime, reminder, done, minutes, steps }: Item): Draft {
  return { kind, title, body, day, plannedTime, reminder, done, minutes, steps };
}

function performed(item: Item) {
  return item.activityDay ?? (item.completedAt ? dateKey(new Date(item.completedAt)) : null);
}

const shortWeekday = new Intl.DateTimeFormat("ru-RU", { weekday: "short" });
const groupNames = { overdue: "Просрочено", current: "Сегодня", upcoming: "Предстоящие", anytime: "Без даты" };

export function Tracker({ section, today, food, openHistory = false }: TrackerProps) {
  const [kind, setKind] = useState<"task" | "note">("task");
  const [items, setItems] = useState<Item[]>();
  const [editor, setEditor] = useState<{ draft: Draft; id?: string }>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [search, setSearch] = useState("");
  const [history, setHistory] = useState(openHistory);
  const [weekOffset, setWeekOffset] = useState(0);
  const [deletion, setDeletion] = useState<Item>();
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
  const start = shift(monday(today), weekOffset * 7);
  const end = shift(start, 6);
  const completedThisWeek = entries.filter((item) => {
    const day = performed(item);
    return item.done && day !== null && day >= start && day <= end;
  });
  const matches = entries.filter((item) => (item.title + "\n" + item.body).toLocaleLowerCase("ru").includes(search.trim().toLocaleLowerCase("ru")));
  const pending = entries.filter((item) => !item.done).sort((a, b) =>
    (a.day ?? "9999").localeCompare(b.day ?? "9999") || (a.plannedTime ?? "99").localeCompare(b.plannedTime ?? "99"));
  const completed = entries.filter((item) => item.done).sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
  const nextWorkout = pending.find((item) => item.day && item.day >= today);
  const taskGroups = {
    overdue: pending.filter((item) => item.day !== null && item.day < today),
    current: pending.filter((item) => item.day === today),
    upcoming: pending.filter((item) => item.day !== null && item.day > today),
    anytime: pending.filter((item) => item.day === null),
  };
  const due = (items ?? []).filter((item) => !item.done && item.kind !== "note" &&
    ((item.day !== null && item.day <= today) || (item.reminder !== null && Date.parse(item.reminder) <= clock)));
  const errors = error && <p className="error" role="alert">{error}</p>;

  function add(next: Kind, day = today, done = false) {
    setEditor({ draft: { kind: next, title: "", body: "", day: next === "note" ? null : day, plannedTime: null, reminder: null, done, minutes: 0, steps: [] } });
  }

  async function save(draft: Draft, id?: string) {
    try {
      const updated = await api<Item>(id ? "tracker/" + id : "tracker", { method: id ? "PUT" : "POST", body: draft });
      setItems((current) => [updated, ...(current ?? []).filter((item) => item.id !== updated.id)]);
      setNotice(!id && draft.kind === "workout" && draft.done ? "Тренировка записана." : draft.done ? "Отмечено как выполненное." : "Сохранено.");
    } catch (err) {
      throw new Error(message(err));
    }
  }

  async function change(item: Item, updates: Partial<Draft>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await save({ ...itemDraft(item), ...updates }, item.id);
    }
    catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }

  function tomorrow(item: Item) {
    const day = shift(today, 1);
    let reminder = item.reminder;
    if (reminder) {
      const current = new Date(reminder);
      if (dateKey(current) === item.day || +current <= Date.now()) {
        reminder = new Date(day + localReminder(reminder).slice(10)).toISOString();
      }
    }
    void change(item, { day, reminder });
  }

  async function remove(id: string) {
    await api("tracker/" + id, { method: "DELETE" });
    setItems((current) => current?.filter((item) => item.id !== id));
    setNotice("Запись удалена.");
  }

  function card(item: Item) {
    const past = item.day !== null && item.day < today;
    const dueNow = item.reminder && Date.parse(item.reminder) <= clock;
    const completedDay = performed(item);
    const stepsDone = item.steps.filter((step) => step.done).length;
    return <article className="tracker-card" key={item.id}>
      <div className="tracker-card-head">
        {item.kind !== "note" && <button type="button" className="tracker-check" aria-label={(item.done ? "Вернуть в планы: " : "Отметить выполненным: ") + item.title}
          disabled={busy} onClick={() => void change(item, { done: !item.done })}>{item.done && <Check size={19} aria-hidden="true" />}</button>}
        <div><h3>{item.title}</h3>
          <div className="tracker-meta">
            {item.day && <span className={!item.done && past ? "error" : undefined}><CalendarDays size={15} aria-hidden="true" />{readable(item.day)}{item.plannedTime ? " · " + item.plannedTime : ""}{!item.done && past && " · Просрочено"}</span>}
            {item.reminder && <span className={!item.done && dueNow ? "error" : undefined}><Bell size={15} aria-hidden="true" />{readable(dateKey(new Date(item.reminder)))} · {timeFormat.format(new Date(item.reminder))}{!item.done && dueNow && " · Пора"}</span>}
            {completedDay && item.done && <span><Check size={15} aria-hidden="true" />Готово {readable(completedDay)}</span>}
            {item.minutes > 0 && <span>{item.minutes} мин</span>}
          </div>
        </div>
        <button type="button" className="icon-button tracker-edit" disabled={busy} aria-label={"Редактировать: " + item.title} onClick={() => {
          setEditor({ id: item.id, draft: itemDraft(item) });
        }}><NotebookPen size={18} aria-hidden="true" /></button>
      </div>
      {item.body && <p className="tracker-body">{item.body}</p>}
      {item.steps.length > 0 && <fieldset className="tracker-steps">
        <legend>Упражнения · {stepsDone} из {item.steps.length}</legend>
        <progress value={stepsDone} max={item.steps.length} aria-label={"Прогресс: " + item.title} />
        {item.steps.map((step, index) => <label key={index}><input type="checkbox" checked={step.done} disabled={busy}
          onChange={() => void change(item, { steps: item.steps.map((other, at) => at === index ? { ...other, done: !other.done } : other) })} /><span>{step.label}</span></label>)}
      </fieldset>}
      <div className="tracker-card-actions">
        {item.kind === "task" && !item.done && item.day !== shift(today, 1) && <button type="button" className="secondary" disabled={busy}
          aria-label={"На завтра: " + item.title} onClick={() => tomorrow(item)}><CalendarPlus size={16} aria-hidden="true" /> На завтра</button>}
        {item.kind === "workout" && item.done && <button type="button" className="secondary" disabled={busy} onClick={() => {
          setEditor({ draft: { ...itemDraft(item), day: today, reminder: null, done: false,
            steps: item.steps.map(({ label }) => ({ label, done: false })) } });
        }}><RotateCcw size={16} aria-hidden="true" /> Повторить тренировку</button>}
        {(item.kind === "note" || (item.kind === "workout" && item.body)) &&
          <button type="button" className="link" disabled={busy} onClick={() => setDeletion(item)}>
            <Trash2 size={16} aria-hidden="true" /> Удалить заметку
          </button>}
      </div>
    </article>;
  }

  const loading = !items && (error ? <div className="tracker-empty">{errors}<button type="button" className="secondary" onClick={() => { setError(""); setRetry(retry + 1); }}>Повторить</button></div>
    : <p className="tracker-empty" role="status">Открываем записи…</p>);

  const workoutToday = items?.filter((item) => item.kind === "workout" && item.done && performed(item) === today);
  const plannedWorkout = due.find((item) => item.kind === "workout");
  const taskCount = due.filter((item) => item.kind === "task").length;
  return <>
    {section === "today" && food ? <div className="dashboard">
      <DashboardHeading today={today} />
      <DashboardNutrition today={today} {...food} />
      <section className="today-panel dashboard-workouts" aria-labelledby="today-workout">
        <div className="today-panel-head">
          <span className="today-stamp workout"><Dumbbell size={21} aria-hidden="true" /></span>
          <div><h2 id="today-workout">Тренировки</h2>
            <p>{!items ? "Загружаем тренировки…" : workoutToday?.length ?
              workoutToday.length + " за сегодня · " + workoutToday.reduce((sum, item) => sum + item.minutes, 0) + " мин" :
              plannedWorkout ? plannedWorkout.title : "За сегодня тренировок нет."}</p></div>
        </div>
        <div className="dashboard-quick-actions">
          <button type="button" className="secondary" disabled={!items} onClick={() => add("workout", today, true)}><Plus size={18} aria-hidden="true" /> Записать тренировку</button>
          <a className="tracker-link" href="#workouts">К плану <ArrowRight size={17} aria-hidden="true" /></a>
        </div>
      </section>
      <HealthQuick today={today} />
      <section className="today-panel dashboard-plans" aria-labelledby="today-plans">
        <div className="today-panel-head">
          <span className="today-stamp"><ClipboardList size={21} aria-hidden="true" /></span>
          <div><h2 id="today-plans">Планы и заметки</h2>
            <p>{items ? taskCount ? "Сегодня и просрочено: " + taskCount : "Срочных дел нет." : "Загружаем планы…"}</p></div>
        </div>
        <div className="dashboard-quick-actions">
          <a className="tracker-link" href="#plans">К планам <ArrowRight size={17} aria-hidden="true" /></a>
          <button type="button" className="secondary" disabled={!items} onClick={() => add("note")}><Plus size={17} aria-hidden="true" /> Заметка</button>
          <button type="button" className="secondary" disabled={!items} onClick={() => add("task")}><Plus size={17} aria-hidden="true" /> Дело</button>
        </div>
      </section>
      {!items && error && loading}
    </div> : <>
      <div className="page-heading tracker-heading"><div><h1>{section === "plans" ? "Планы" : "Тренировки"}</h1>
        <p>{section === "plans" ? "Дела, сроки и мысли, которые хочется сохранить." : "План занятий, список упражнений и история."}</p></div>
        <button type="button" className="primary" disabled={!items} onClick={() => add(mode)}><Plus size={20} aria-hidden="true" />{actions[mode]}</button>
      </div>

      {section === "plans" && <div className="tracker-tabs" aria-label="Разделы планов">
        <button className="secondary" type="button" aria-pressed={kind === "task"} onClick={() => { setKind("task"); setHistory(false); }}><ClipboardList size={18} aria-hidden="true" />Дела</button>
        <button className="secondary" type="button" aria-pressed={kind === "note"} onClick={() => setKind("note")}><NotebookPen size={18} aria-hidden="true" />Заметки</button>
      </div>}
      {mode === "note" ? <label className="tracker-search"><Search size={18} aria-hidden="true" /><span className="sr-only">Поиск по заметкам</span><input type="search" value={search} onChange={(e) => setSearch(e.currentTarget.value)} placeholder="Поиск по заметкам…" /></label> :
        <div className="tracker-filter">
          <div className="tracker-tabs" aria-label="Статус записей">
            <button type="button" className="secondary" aria-pressed={!history} onClick={() => setHistory(false)}>{mode === "workout" ? "План недели" : "В планах"} <span>{pending.length}</span></button>
            <button type="button" className="secondary" aria-pressed={history} onClick={() => setHistory(true)}><History size={17} aria-hidden="true" />{mode === "workout" ? "История" : "Выполнено"} <span>{completed.length}</span></button>
          </div>
          <a className="tracker-link" href={mode === "workout" ? "#assistant/workout" : "#assistant/day"}><Sparkles size={17} aria-hidden="true" />{mode === "workout" ? "Составить тренировку" : "Помочь с планом"}</a>
        </div>}
      {loading}
      {items && mode === "note" && (matches.length ? <div className="tracker-list tracker-list-wide">{matches.map(card)}</div> :
        <p className="tracker-empty">{search.trim() ? "По этому запросу ничего не найдено." : emptyText.note}</p>)}
      {items && mode !== "note" && history && (completed.length ? <div className="tracker-list tracker-list-wide">{completed.map(card)}</div> :
        <p className="tracker-empty">Выполненных записей пока нет.</p>)}
      {items && mode === "task" && !history && (pending.length ? <div className="task-columns">
        {(Object.keys(groupNames) as (keyof typeof groupNames)[]).map((group) => <section key={group} className="planner-group" aria-labelledby={"group-" + group}>
          <div className="planner-group-head"><h2 id={"group-" + group}>{groupNames[group]}</h2><span>{taskGroups[group].length}</span></div>
          {taskGroups[group].length ? <div className="tracker-list">{taskGroups[group].map(card)}</div> : <p className="subtle">Нет дел</p>}
        </section>)}
      </div> : <p className="tracker-empty">{emptyText.task}</p>)}
      {items && mode === "workout" && !history && <div className="workout-board">
        {nextWorkout?.day && <section className="workout-next" aria-labelledby="workout-next-title">
          <span className="today-stamp workout"><Dumbbell size={21} aria-hidden="true" /></span>
          <div><h2 id="workout-next-title">Ближайшая тренировка</h2><p>{nextWorkout.title} · {readable(nextWorkout.day)}{nextWorkout.plannedTime ? " в " + nextWorkout.plannedTime : ""}</p></div>
        </section>}
        <section className="planner-group" aria-labelledby="workout-week-title">
          <div className="workout-week-head">
            <button type="button" className="icon-button" aria-label="Предыдущая неделя" disabled={start <= "2000-01-03"} onClick={() => setWeekOffset((value) => value - 1)}><ChevronLeft size={20} aria-hidden="true" /></button>
            <div><h2 id="workout-week-title">{readable(start)} — {readable(end)}</h2>
              <p>{completedThisWeek.length} выполнено · {completedThisWeek.reduce((total, item) => total + item.minutes, 0)} мин</p></div>
            <button type="button" className="icon-button" aria-label="Следующая неделя" disabled={end >= "2100-12-26"} onClick={() => setWeekOffset((value) => value + 1)}><ChevronRight size={20} aria-hidden="true" /></button>
          </div>
          <ol className="training-days">
            {Array.from({ length: 7 }, (_, index) => {
              const day = shift(start, index);
              const planned = pending.filter((item) => item.day === day);
              return <li key={day} aria-current={day === today ? "date" : undefined}>
                <div className="training-day-head"><time dateTime={day}><strong>{shortWeekday.format(localDate(day))}</strong>{localDate(day).getDate()}</time>
                  <button type="button" className="icon-button" aria-label={"Добавить тренировку на " + readable(day)}
                    disabled={day < "2000-01-01" || day > "2100-12-31"} onClick={() => add("workout", day)}><Plus size={18} aria-hidden="true" /></button></div>
                {planned.length > 0 && <div className="tracker-list">{planned.map(card)}</div>}
              </li>;
            })}
          </ol>
        </section>
        {pending.some((item) => item.day === null || item.day < start || item.day > end) && <section className="planner-group" aria-labelledby="workouts-other">
          <h2 id="workouts-other">Другие запланированные</h2>
          <div className="tracker-list">{pending.filter((item) => item.day === null || item.day < start || item.day > end).map(card)}</div>
        </section>}
      </div>}
    </>}
    {items && errors}
    {notice && <p className="notice tracker-result" role="status">{notice}</p>}
    {deletion && <DeleteNote item={deletion} onClose={() => setDeletion(undefined)} onDelete={async () => {
      if (deletion.kind === "note") await remove(deletion.id);
      else {
        await save({ ...itemDraft(deletion), body: "" }, deletion.id);
        setNotice("Заметка удалена. Тренировка сохранена.");
      }
      setDeletion(undefined);
    }} />}
    {editor && <TrackerEditor {...editor} close={() => setEditor(undefined)} onSave={async (draft) => {
      await save(draft, editor.id);
      if (section !== "today" && draft.kind !== "note") setHistory(draft.done);
      setEditor(undefined);
    }} onRemove={editor.id ? async () => { await remove(editor.id!); setEditor(undefined); } : undefined} />}
  </>;
}

function DeleteNote({ item, onDelete, onClose }: { item: Item; onDelete: () => Promise<void>; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => { el?.close(); };
  }, []);
  return <dialog className="editor tracker-editor confirmation" ref={dialog} aria-labelledby="delete-note-title" onCancel={(event) => {
    event.preventDefault();
    if (!busy) onClose();
  }}>
    <h2 id="delete-note-title">Удалить заметку?</h2>
    <p>{item.kind === "workout" ? "Текст заметки исчезнет. Тренировка и её результат сохранятся." : item.title}</p>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="tracker-editor-actions">
      <button type="button" className="secondary" disabled={busy} onClick={onClose}>Отмена</button>
      <button type="button" className="danger" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await onDelete(); }
        catch (err) { setError(message(err)); setBusy(false); }
      }}>Удалить заметку</button>
    </div>
  </dialog>;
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
    const loggedWorkout = !id && draft.kind === "workout" && draft.done;
    const day = loggedWorkout ? draft.day : String(values.get("day") ?? "") || null;
    const plannedTime = String(values.get("plannedTime") ?? "") || null;
    if (plannedTime && !day) { setError("Укажи дату для запланированного времени."); return; }
    setBusy(true);
    setError("");
    try {
      await onSave({ ...draft, title: String(values.get("title")), body: String(values.get("body")),
        day, plannedTime, reminder: reminder ? new Date(reminder).toISOString() : null,
        minutes: Number(values.get("minutes") ?? 0), steps: steps.filter((step) => step.label.trim()).map((step) => loggedWorkout ? { ...step, done: true } : step) });
    } catch (err) { setError(message(err)); setBusy(false); }
  }

  return <dialog className="editor tracker-editor" ref={dialog} aria-labelledby="tracker-editor-title" onCancel={(event) => {
    event.preventDefault();
    if (!busy) close();
  }}>
    <div className="editor-head"><h2 id="tracker-editor-title">{id ? "Редактировать запись" : draft.done && draft.kind === "workout" ? "Записать тренировку" : actions[draft.kind]}</h2>
      <button type="button" className="icon-button" disabled={busy} aria-label="Закрыть" onClick={close}><X size={20} aria-hidden="true" /></button></div>
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        <label>Название<input name="title" required maxLength={140} defaultValue={draft.title} placeholder={draft.kind === "workout" ? "Например, тренировка ног" : undefined} /></label>
        <label>{draft.kind === "note" ? "Текст заметки" : "Подробности"}<textarea name="body" maxLength={4000} rows={draft.kind === "note" ? 6 : 3} defaultValue={draft.body} /></label>
        {draft.kind !== "note" && (id || !draft.done) && <div className="tracker-fields">
          <label>Дата<input type="date" name="day" min="2000-01-01" max="2100-12-31" defaultValue={draft.day ?? ""} /></label>
          <label>Время по плану<input type="time" name="plannedTime" defaultValue={draft.plannedTime ?? ""} /></label>
          <label className="tracker-reminder">Напомнить в<input type="datetime-local" name="reminder" min="2000-01-01T00:00" max="2100-12-31T23:59" defaultValue={draft.reminder ? localReminder(draft.reminder) : ""} /></label>
        </div>}
        {draft.kind !== "note" && (id || !draft.done) && <p className="field-note">Напоминание использует местное время. Push включается в профиле.</p>}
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
        {onRemove && !deleting && <button type="button" className="danger" disabled={busy} onClick={() => setDeleting(true)}>{draft.kind === "note" ? "Удалить заметку" : "Удалить запись"}</button>}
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
