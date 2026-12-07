"use client";

import { Clock3, MessageSquare, Send, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api, message } from "./model";

type Comment = { id: number; author: string; body: string; createdAt: string; canDelete: boolean };
type Thread = { clearsAt: string; comments: Comment[] };

const postedAt = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const weeklyCutoff = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", timeZone: "Asia/Vladivostok" });

export function CommentThread({ memberID, focusComment }: { memberID: number; focusComment?: string }) {
  const [thread, setThread] = useState<Thread>();
  const [draft, setDraft] = useState("");
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, reload] = useState(0);
  const endpoint = "comments/" + memberID;

  useEffect(() => {
    const controller = new AbortController();
    api<Thread>(endpoint, { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) {
        setThread(result);
        setLoadError("");
      }
    }).catch((error) => { if (!controller.signal.aborted) setLoadError(message(error)); });
    return () => controller.abort();
  }, [endpoint, version]);

  useEffect(() => {
    if (!thread) return;
    const remaining = new Date(thread.clearsAt).getTime() - Date.now();
    const timer = window.setTimeout(() => {
      setThread(undefined);
      setNotice("");
      reload((value) => value + 1);
    }, Math.max(5000, remaining + 1000));
    return () => window.clearTimeout(timer);
  }, [thread]);

  const focusedExists = !focusComment || thread?.comments.some((item) => String(item.id) === focusComment);
  useEffect(() => {
    if (!focusComment || !focusedExists) return;
    const comment = document.getElementById("comment-" + focusComment);
    comment?.scrollIntoView({ block: "nearest" });
    comment?.focus({ preventScroll: true });
  }, [focusComment, focusedExists]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !draft.trim()) return;
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      await api(endpoint, { method: "POST", body: { body: draft } });
      setDraft("");
      setNotice("Комментарий отправлен.");
      reload((value) => value + 1);
    } catch (error) {
      setActionError(message(error));
    } finally { setBusy(false); }
  }

  async function remove(id: number) {
    if (busy || !window.confirm("Удалить этот комментарий?")) return;
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      await api(endpoint + "/" + id, { method: "DELETE" });
      setThread((current) => current && { ...current, comments: current.comments.filter((item) => item.id !== id) });
      setNotice("Комментарий удалён.");
    } catch (error) {
      setActionError(message(error));
    } finally { setBusy(false); }
  }

  return <section className="comment-thread" aria-labelledby={"comment-heading-" + memberID}>
    <h3 id={"comment-heading-" + memberID}><MessageSquare size={19} aria-hidden="true" /> Комментарии недели</h3>
    <div className="comment-expiry">
      <Clock3 size={17} aria-hidden="true" />
      <p>Комментарии видны участникам таблицы. Удалим в понедельник{thread && <> (<time dateTime={thread.clearsAt}>{weeklyCutoff.format(new Date(thread.clearsAt))}</time>)</>} в 00:00 по Владивостоку.</p>
    </div>
    {!thread && !loadError && <p className="subtle" role="status">Загружаем комментарии…</p>}
    {loadError && <>
      <p className="error" role="alert">{loadError}</p>
      <button type="button" className="secondary" onClick={() => { setLoadError(""); reload((value) => value + 1); }}>Повторить</button>
    </>}
    {thread && !loadError && <>
      {!focusedExists && <p className="subtle" role="status">Комментарий уже недоступен.</p>}
      {thread.comments.length === 0 ? <p className="subtle">На этой неделе комментариев пока нет.</p> :
        <ol className="comment-list">
          {thread.comments.map((item) => <li key={item.id} id={"comment-" + item.id} tabIndex={String(item.id) === focusComment ? -1 : undefined}
            className={String(item.id) === focusComment ? "comment-highlight" : undefined}>
            <div className="comment-meta">
              <strong>{item.author}</strong><time dateTime={item.createdAt}>{postedAt.format(new Date(item.createdAt))}</time>
              {item.canDelete && <button className="icon-button" type="button" aria-label={"Удалить комментарий от " + item.author}
                disabled={busy} onClick={() => void remove(item.id)}><Trash2 size={16} aria-hidden="true" /></button>}
            </div>
            <p>{item.body}</p>
          </li>)}
        </ol>}
      <form className="comment-form" onSubmit={send} autoComplete="off">
        <label>Твой комментарий
          <textarea name="comment" rows={2} maxLength={500} disabled={busy} required value={draft} onChange={(event) => setDraft(event.target.value)} />
        </label>
        <div><button className="primary" type="submit" disabled={busy || !draft.trim()}><Send size={16} aria-hidden="true" />{busy ? "Подождите…" : "Отправить"}</button></div>
        {notice && <p className="notice" role="status">{notice}</p>}
        {actionError && <p className="error" role="alert">{actionError}</p>}
      </form>
    </>}
  </section>;
}
