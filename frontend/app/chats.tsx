"use client";

import { ArrowLeft, MessageCircle, Search, Send } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { api, count, message, timeFormat } from "./model";
import "./chats.css";

type Peer = { id: string; name: string };
type Conversation = Peer & { last: string; lastAt: string; unread: number };
type Catalog = { conversations: Conversation[]; contacts: Peer[] };
type ChatMessage = { id: string; body: string; createdAt: string; mine: boolean };
type Thread = { peer: Peer; messages: ChatMessage[]; more: boolean };

const messageTime = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function useVisiblePolling(refresh: (signal: AbortSignal) => Promise<void>, interval: number) {
  useEffect(() => {
    const controller = new AbortController();
    let running = false;
    let timer: number | undefined;
    async function update() {
      window.clearTimeout(timer);
      if (running || controller.signal.aborted || document.hidden) return;
      running = true;
      try { await refresh(controller.signal); }
      finally {
        running = false;
        if (!controller.signal.aborted) timer = window.setTimeout(update, interval);
      }
    }
    void update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
    };
  }, [refresh, interval]);
}

export function useChatUnread() {
  const [unread, setUnread] = useState(0);
  const [version, setVersion] = useState(0);
  const refreshUnread = useCallback(() => setVersion((n) => n + 1), []);
  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const result = await api<{ unread: number }>("chats/unread", { signal });
      if (!signal.aborted) setUnread(result.unread);
    } catch { /* Retain the last successful count during a connection interruption. */ }
  // The version restarts polling immediately after a conversation is read.
  }, [version]);
  useVisiblePolling(load, 15_000);
  return { unread, refreshUnread };
}

export function Chats({ peerID, onUnreadChange }: { peerID?: string | null; onUnreadChange: () => void }) {
  const [catalog, setCatalog] = useState<Catalog>();
  const validPeer = peerID && /^[1-9]\d*$/.test(peerID) ? peerID : undefined;
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const result = await api<Catalog>("chats?q=" + encodeURIComponent(query), { signal });
      if (!signal.aborted) {
        setCatalog(result);
        setError("");
      }
    } catch (error) {
      if (!signal.aborted) setError(message(error));
    }
  }, [query, version]);
  useVisiblePolling(load, 8_000);

  const changed = useCallback(() => {
    onUnreadChange();
    setVersion((value) => value + 1);
  }, [onUnreadChange]);

  return <>
    <div className="page-heading"><h1>Чаты</h1></div>
    <div className={"chat-layout" + (validPeer ? " chat-open" : "")}>
      <section className="panel chat-directory" aria-labelledby="dialog-list-title">
        <h2 id="dialog-list-title">Диалоги</h2>
        <label className="chat-search"><Search size={18} aria-hidden="true" />
          <span className="sr-only">Поиск по имени</span>
          <input type="search" name="participant" autoComplete="off" maxLength={40} placeholder="Поиск по имени…" value={search}
            onChange={(event) => setSearch(event.currentTarget.value)} />
        </label>
        {!catalog && !error && <p role="status">Загружаем диалоги…</p>}
        {error && <div className="chat-directory-status">
          <p className="error" role="alert">{error}</p>
          <button type="button" className="secondary" onClick={() => setVersion(version + 1)}>Повторить</button>
        </div>}
        {catalog && <>
          {catalog.conversations.length > 0 && <ul className="chat-people">
            {catalog.conversations.map((person) => <li key={person.id}>
              <a className="chat-person" href={"#chats/" + person.id} aria-current={person.id === peerID ? "page" : undefined}>
                <span className="chat-person-copy"><strong>{person.name}</strong><span className="chat-last">{person.last}</span></span>
                <span className="chat-person-info">
                  <time dateTime={person.lastAt}>{timeFormat.format(new Date(person.lastAt))}</time>
                  {person.unread > 0 && <span className="chat-count" aria-label={count.format(person.unread) + " непрочитанных"}>{person.unread > 99 ? "99+" : person.unread}</span>}
                </span>
              </a>
            </li>)}
          </ul>}
          {catalog.contacts.length > 0 && <>
            <h3>Участники таблицы</h3>
            <ul className="chat-people">{catalog.contacts.map((person) => <li key={person.id}>
              <a className="chat-person" href={"#chats/" + person.id} aria-current={person.id === peerID ? "page" : undefined}>
                <strong>{person.name}</strong><MessageCircle size={19} aria-hidden="true" />
              </a>
            </li>)}</ul>
          </>}
          {!error && catalog.conversations.length === 0 && catalog.contacts.length === 0 && <p className="subtle">
            {query ? "Участники с таким именем не найдены." : "Диалогов пока нет. Найдите участника в таблице питания, чтобы написать ему."}
          </p>}
        </>}
      </section>
      {validPeer && <ConversationView key={validPeer} peerID={validPeer} onUnreadChange={changed} />}
    </div>
  </>;
}

function appendMessages(current: ChatMessage[], incoming: ChatMessage[]) {
  const messages = new Map(current.map((item) => [item.id, item]));
  for (const item of incoming) messages.set(item.id, item);
  return Array.from(messages.values()).sort((a, b) => a.id.length - b.id.length || a.id.localeCompare(b.id));
}

function ConversationView({ peerID, onUnreadChange }: { peerID: string; onUnreadChange: () => void }) {
  const [thread, setThread] = useState<Thread>();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [version, setVersion] = useState(0);

  const newestReceived = useRef("");
  const marked = useRef("");
  const pendingRead = useRef("");
  const pendingRequest = useRef<{ id: string; body: string } | null>(null);
  const scroller = useRef<HTMLOListElement>(null);
  const position = useRef<{ type: "bottom" } | { type: "restore"; from: number; height: number } | null>({ type: "bottom" });
  const endpoint = "chats/" + peerID;

  const refresh = useCallback(async (signal: AbortSignal) => {
    const after = newestReceived.current;
    try {
      const next = await api<Thread>(endpoint + (after ? "?after=" + after : ""), { signal });
      if (signal.aborted) return;
      if (next.messages.length) newestReceived.current = next.messages[next.messages.length - 1].id;
      if (next.messages.length && scroller.current) {
        const { scrollHeight, scrollTop, clientHeight } = scroller.current;
        if (scrollHeight - (scrollTop + clientHeight) < 70) position.current = { type: "bottom" };
      }
      setThread((current) => !current ? next : {
        peer: next.peer,
        messages: appendMessages(current.messages, next.messages),
        more: after ? current.more : next.more,
      });
      setError("");
      const latestIncoming = [...next.messages].reverse().find((item) => !item.mine)?.id;
      if (latestIncoming) pendingRead.current = latestIncoming;
      const incoming = pendingRead.current;
      if (incoming && incoming !== marked.current && !document.hidden) {
        const result = await api<{ changed: boolean }>(endpoint + "/read", { method: "PUT", body: { through: incoming }, signal });
        if (!signal.aborted) {
          marked.current = incoming;
          if (result.changed) onUnreadChange();
        }
      }
    } catch (err) {
      if (!signal.aborted) {
        newestReceived.current = after;
        setError(message(err));
      }
    }
  }, [endpoint, onUnreadChange, version]);
  useVisiblePolling(refresh, 4000);

  useLayoutEffect(() => {
    const list = scroller.current;
    const target = position.current;
    if (!list || !target) return;
    if (target.type === "bottom") list.scrollTop = list.scrollHeight;
    else list.scrollTop = target.from + (list.scrollHeight - target.height);
    position.current = null;
  }, [thread]);

  async function older() {
    const first = thread?.messages[0]?.id;
    if (!first || loadingOlder) return;
    setLoadingOlder(true);
    setActionError("");
    try {
      const previous = await api<Thread>(endpoint + "?before=" + first);
      if (scroller.current) position.current = { type: "restore", from: scroller.current.scrollTop, height: scroller.current.scrollHeight };
      setThread((current) => current && { ...current, messages: appendMessages(current.messages, previous.messages), more: previous.more });
    } catch (err) {
      setActionError(message(err));
    } finally { setLoadingOlder(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = draft.trim();
    if (busy || !body) return;
    setBusy(true);
    setActionError("");
    try {
      const request = pendingRequest.current?.body === body ? pendingRequest.current : { id: crypto.randomUUID(), body };
      pendingRequest.current = request;
      const item = await api<ChatMessage>(endpoint, { method: "POST", body: { body, requestId: request.id } });
      pendingRequest.current = null;
      position.current = { type: "bottom" };
      setThread((current) => current && { ...current, messages: appendMessages(current.messages, [item]) });
      setDraft("");
      onUnreadChange();
      setVersion((value) => value + 1);
    } catch (err) {
      setActionError(message(err));
    } finally { setBusy(false); }
  }

  return <section className="panel chat-conversation" aria-labelledby="chat-peer">
    <div className="chat-heading">
      <a className="icon-button" href="#chats" aria-label="К списку диалогов"><ArrowLeft size={20} aria-hidden="true" /></a>
      <h2 id="chat-peer">{thread?.peer.name ?? "Диалог"}</h2>
    </div>
    {!thread && !error && <p role="status">Загружаем сообщения…</p>}
    {error && <div className="chat-directory-status">
      <p className="error" role="alert">{error}</p>
      <button type="button" className="secondary" onClick={() => { setError(""); setVersion(version + 1); }}>Повторить</button>
    </div>}
    {thread && <>
      {thread.more && <button className="secondary chat-older" type="button" disabled={loadingOlder} onClick={() => void older()}>
        {loadingOlder ? "Загружаем…" : "Показать предыдущие"}
      </button>}
      {thread.messages.length === 0 && <p className="subtle">Напишите первое сообщение.</p>}
      <ol ref={scroller} className="chat-messages" aria-label="История сообщений" tabIndex={0}>
        {thread.messages.map((item) => <li key={item.id} className={item.mine ? "chat-message chat-mine" : "chat-message"}>
          <div className="chat-message-meta"><strong>{item.mine ? "Вы" : thread.peer.name}</strong>
            <time dateTime={item.createdAt}>{messageTime.format(new Date(item.createdAt))}</time></div>
          <p>{item.body}</p>
        </li>)}
      </ol>
      <form className="chat-compose" onSubmit={submit} autoComplete="off">
        <label>Сообщение<textarea name="message" rows={2} maxLength={2000} value={draft} required readOnly={busy}
          onChange={(event) => setDraft(event.currentTarget.value)} /></label>
        <button className="primary" type="submit" disabled={busy || !draft.trim()}><Send size={17} aria-hidden="true" />
          {busy ? "Отправляем…" : "Отправить"}</button>
      </form>
    </>}
    {actionError && <p className="error" role="alert">{actionError}</p>}
  </section>;
}
