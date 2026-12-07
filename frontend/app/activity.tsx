"use client";

import { Activity, ArrowRight, Plus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api, message, query, type ActivityNote } from "./model";

export function ActivityLog({ date }: { date: string }) {
  const dayQuery = "?" + query(date);
  const [notes, setNotes] = useState<ActivityNote[]>();
  const [editing, setEditing] = useState<number>();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [confirm, setConfirm] = useState(false);
  const active = notes?.find((note) => note.id === editing);
  const [minutes, setMinutes] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [version, reload] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    api<ActivityNote[]>("activity" + dayQuery, {signal:abort.signal}).then((result) => {
      if (!abort.signal.aborted) setNotes(result);
    }).catch((error) => { if (!abort.signal.aborted) setLoadError(message(error)); });
    return () => abort.abort();
  }, [dayQuery, version]);

  function edit(note?: ActivityNote) {
    setTitle(note?.title ?? "");
    setBody(note?.body ?? "");
    setConfirm(false);
    setMinutes(note?.minutes ? String(note.minutes) : "");
    setEditing(note?.id ?? 0);
    setError("");
    setNotice("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editing === undefined || busy) return;
    if (!editing && !title.trim() && !body.trim()) { setError("Добавь название или описание активности."); return; }
    setBusy(true);
    setError("");
    try {
      const note = await api<ActivityNote>("activity" + (editing ? "/" + editing : "") + dayQuery, {
        method: editing ? "PUT" : "POST", body: { ...((!editing || active?.fromDiary) && title.trim() ? { title } : {}), body, minutes: Number(minutes) },
      });
      setNotes((items) => items ? editing ? items.map((item) => item.id === note.id ? note : item) : [...items, note] : items);
      setEditing(undefined);
      setNotice("Активность сохранена в дневнике и тренировках.");
    } catch (error) { setError(message(error)); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!active || busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await api<ActivityNote>("activity/" + active.id + dayQuery, {
        method: "PUT", body: { body: "", minutes: active.minutes },
      });
      setNotes((items) => items?.map((item) => item.id === updated.id ? updated : item));
      setEditing(undefined);
      setConfirm(false);
      setNotice("Заметка удалена. Активность сохранена.");
    } catch (error) { setError(message(error)); }
    finally { setBusy(false); }
  }

  return <section className="panel activity-log" aria-labelledby="activity-heading">
    <div className="section-heading">
      <h2 id="activity-heading"><Activity size={21} aria-hidden="true" /> Активность</h2>
      {notes && editing === undefined && <button className="secondary" type="button" onClick={() => edit()}><Plus size={18} aria-hidden="true" /> Записать</button>}
    </div>
    <p className="subtle">Записи за этот день входят в историю тренировок.</p>
    {!notes && !loadError && <p role="status" className="subtle">Загружаем заметки…</p>}
    {loadError && <>
      <p role="alert" className="error">{loadError}</p>
      <button className="secondary" type="button" onClick={() => {setLoadError("");reload(version+1);}}>Повторить</button>
    </>}
    {notes?.length === 0 && editing === undefined && <p className="subtle">Запиши прогулку, тренировку или другую активность за день.</p>}
    {!!notes?.length && <ul className="activity-entries">
      {notes.map((note) => <li key={note.id}>
        <button type="button" className="entry" onClick={() => edit(note)} disabled={busy}>
          <span><strong>{note.title}</strong>{note.body && <small>{note.body}</small>}</span>{note.minutes > 0 && <span>{note.minutes} мин</span>}
        </button>
      </li>)}
    </ul>}
    {editing !== undefined && <form className="activity-form" onSubmit={save} autoComplete="off">
      {(!editing || active?.fromDiary) && <label>Название<input name="title" maxLength={140} disabled={busy} value={title}
        onChange={(event) => setTitle(event.currentTarget.value)} placeholder="Например, прогулка…" /></label>}
      <label>Заметка<textarea rows={2} name="activity" maxLength={4000} disabled={busy} value={body}
        onChange={(event) => setBody(event.target.value)} placeholder="Например, силовая тренировка на ноги…" /></label>
      <label>Длительность, мин <span className="optional">(по желанию)</span>
        <input type="number" inputMode="numeric" name="minutes" min={0} max={1440} disabled={busy} value={minutes} onChange={(event) => setMinutes(event.target.value)} />
      </label>
      <div className="activity-actions">
        <button type="submit" className="primary" disabled={busy}>{busy ? "Подождите…" : "Сохранить активность"}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => {setEditing(undefined);setError("");}}>Отмена</button>
        {active?.body && !confirm && <button type="button" className="danger" disabled={busy} onClick={() => setConfirm(true)}>Удалить заметку</button>}
      </div>
      {confirm && <div className="delete-confirm" role="group" aria-label="Подтверждение удаления">
        <p>Удалить текст заметки? Запись об активности останется.</p>
        <button type="button" className="danger" disabled={busy} onClick={remove}>Удалить текст</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => setConfirm(false)}>Оставить заметку</button>
      </div>}
      {error && <p className="error" role="alert">{error}</p>}
    </form>}
    {editing === undefined && <a className="tracker-link" href="#workouts/history">История тренировок <ArrowRight size={17} aria-hidden="true" /></a>}
    {notice && <p className="notice" role="status">{notice}</p>}
  </section>;
}
