"use client";

import { Activity, Plus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Dictation, appendDictation } from "./dictation";
import { api, message, query, type ActivityNote } from "./model";

export function ActivityLog({ date }: { date: string }) {
  const dayQuery = "?" + query(date);
  const [notes, setNotes] = useState<ActivityNote[]>();
  const [editing, setEditing] = useState<number>();
  const [body, setBody] = useState("");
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
    setBody(note?.body ?? "");
    setMinutes(note?.minutes ? String(note.minutes) : "");
    setEditing(note?.id ?? 0);
    setError("");
    setNotice("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editing === undefined || busy) return;
    if (!body.trim()) { setError("Введи текст заметки."); return; }
    setBusy(true);
    setError("");
    try {
      const note = await api<ActivityNote>("activity" + (editing ? "/" + editing : "") + dayQuery, {
        method: editing ? "PUT" : "POST", body: { body, minutes: Number(minutes) },
      });
      setNotes((items) => items ? editing ? items.map((item) => item.id === note.id ? note : item) : [...items, note] : items);
      setEditing(undefined);
      setNotice("Заметка сохранена.");
    } catch (error) { setError(message(error)); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!editing || !window.confirm("Удалить заметку об активности?")) return;
    setBusy(true);
    setError("");
    try {
      await api("activity/" + editing, {method:"DELETE"});
      setNotes((items) => items?.filter((item) => item.id !== editing));
      setEditing(undefined);
      setNotice("Заметка удалена.");
    } catch (error) { setError(message(error)); }
    finally { setBusy(false); }
  }

  return <section className="panel activity-log" aria-labelledby="activity-heading">
    <div className="section-heading">
      <h2 id="activity-heading"><Activity size={21} aria-hidden="true" /> Активность</h2>
      {notes && editing === undefined && <button className="secondary" type="button" onClick={() => edit()}><Plus size={18} aria-hidden="true" /> Заметка</button>}
    </div>
    {!notes && !loadError && <p role="status" className="subtle">Загружаем заметки…</p>}
    {loadError && <>
      <p role="alert" className="error">{loadError}</p>
      <button className="secondary" type="button" onClick={() => {setLoadError("");reload(version+1);}}>Повторить</button>
    </>}
    {notes?.length === 0 && editing === undefined && <p className="subtle">Запиши прогулку, тренировку или другую активность за день.</p>}
    {!!notes?.length && <ul className="activity-entries">
      {notes.map((note) => <li key={note.id}>
        <button type="button" className="entry" onClick={() => edit(note)} disabled={busy}>
          <span>{note.body}</span>{note.minutes > 0 && <span>{note.minutes} мин</span>}
        </button>
      </li>)}
    </ul>}
    {editing !== undefined && <form className="activity-form" onSubmit={save} autoComplete="off">
      <label>Что делал<textarea rows={2} name="activity" required maxLength={360} disabled={busy} value={body}
        onChange={(event) => setBody(event.target.value)} placeholder="Например, силовая тренировка на ноги…" /></label>
      <Dictation disabled={busy} onText={(text) => setBody((current) => appendDictation(current, text, 360))} />
      <label>Длительность, мин <span className="optional">(по желанию)</span>
        <input type="number" inputMode="numeric" name="minutes" min={0} max={1440} disabled={busy} value={minutes} onChange={(event) => setMinutes(event.target.value)} />
      </label>
      <div className="activity-actions">
        <button type="submit" className="primary" disabled={busy}>{busy ? "Подождите…" : "Сохранить заметку"}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => {setEditing(undefined);setError("");}}>Отмена</button>
        {editing > 0 && <button type="button" className="danger" disabled={busy} onClick={remove}>Удалить</button>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </form>}
    {notice && <p className="notice" role="status">{notice}</p>}
  </section>;
}
