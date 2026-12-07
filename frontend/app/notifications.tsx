"use client";

import { Bell } from "lucide-react";
import { useEffect, useState } from "react";
import { api, message } from "./model";

type Preferences = { chats: boolean; comments: boolean; reminders: boolean };
const categories = [
  ["chats", "Личные сообщения"],
  ["comments", "Комментарии к моему дневнику"],
  ["reminders", "Напоминания о делах и тренировках"],
] as const;

type Ready = { registration: ServiceWorkerRegistration; key: string; enabled: boolean };

export function Notifications() {
  const [ready, setReady] = useState<Ready>();
  const [guidance, setGuidance] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [preferences, setPreferences] = useState<Preferences>();
  const [prefsBusy, setPrefsBusy] = useState(false);
  const [prefsError, setPrefsError] = useState("");
  const [prefsRetry, setPrefsRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api<Preferences>("push/preferences", { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setPreferences(result);
    }).catch((err) => { if (!controller.signal.aborted) setPrefsError(message(err)); });
    return () => controller.abort();
  }, [prefsRetry]);

  async function setCategory(key: keyof Preferences, enabled: boolean) {
    if (!preferences || prefsBusy) return;
    setPrefsBusy(true);
    setPrefsError("");
    try {
      const updated = await api<Preferences>("push/preferences", { method: "PUT", body: { ...preferences, [key]: enabled } });
      setPreferences(updated);
    } catch (err) {
      setPrefsError(message(err));
    } finally { setPrefsBusy(false); }
  }

  useEffect(() => {
    const agent = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/.test(agent) || (agent.includes("Macintosh") && navigator.maxTouchPoints > 1);
    const standalone = window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone;
    if (ios && !standalone) {
      setGuidance("На iPhone и iPad откройте «Поделиться» → «На экран Домой». Запустите приложение с иконки и включите уведомления здесь.");
      return;
    }
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setGuidance("Для push-уведомлений нужен браузер с поддержкой Web Push и защищённое подключение HTTPS.");
      return;
    }
    const controller = new AbortController();
    async function prepare() {
      const [{ key, active }] = await Promise.all([
        api<{ key: string; active: boolean }>("push/key", { signal: controller.signal }),
        navigator.serviceWorker.register("/sw.js"),
      ]);
      if (!key) throw new Error("Сервер пока не готов отправлять напоминания.");
      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.getSubscription();
      if (!controller.signal.aborted) setReady({ registration, key, enabled: active && Boolean(sub) });
    }
    void prepare().catch((err) => { if (!controller.signal.aborted) setError(message(err)); });
    return () => controller.abort();
  }, [retry]);

  async function toggle() {
    if (!ready) return;
    setBusy(true);
    setError("");
    try {
      const { registration, key, enabled } = ready;
      if (enabled) {
        const sub = await registration.pushManager.getSubscription();
        if (sub) {
          await api("push/subscription", { method: "DELETE", body: { endpoint: sub.endpoint } });
          await sub.unsubscribe().catch(() => undefined);
        }
      } else {
        const normalized = key.replace(/-/g, "+").replace(/_/g, "/");
        const applicationServerKey = Uint8Array.from(atob(normalized), (char) => char.charCodeAt(0));
        // Invoke subscribe directly in the click handler for installed iOS web apps.
        const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
        await api("push/subscription", { method: "PUT", body: { endpoint: sub.endpoint, keys: sub.toJSON().keys } });
      }
      setReady({ ...ready, enabled: !enabled });
    } catch (err) {
      setError(Notification.permission === "denied" ? "Разрешите уведомления в настройках браузера или системы и попробуйте ещё раз." : message(err));
    } finally { setBusy(false); }
  }

  return <section className="panel notifications-panel" aria-labelledby="notifications-title">
    <h2 id="notifications-title"><Bell size={20} aria-hidden="true" /> Уведомления</h2>
    <p>{guidance || "Включите push на этом устройстве, чтобы получать выбранные уведомления, даже когда приложение закрыто."}</p>
    {ready && <div className="notifications-controls">
      <button type="button" className={ready.enabled ? "secondary" : "primary"} onClick={() => void toggle()} disabled={busy}>
        {ready.enabled ? "Выключить уведомления" : "Включить уведомления"}
      </button>
      <span role="status">{ready.enabled ? "Включены на этом устройстве" : "Выключены"}</span>
    </div>}
    {!ready && !guidance && !error && <p role="status">Проверяем поддержку уведомлений…</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {!ready && error && <button className="secondary" type="button" onClick={() => { setError(""); setRetry(retry + 1); }}>Повторить</button>}
    {preferences && <fieldset className="notification-preferences" disabled={prefsBusy}>
      <legend>Что присылать</legend>
      {categories.map(([key, label]) => <label key={key} className="checkbox">
        <input type="checkbox" name={key} checked={preferences[key]} onChange={(event) => void setCategory(key, event.currentTarget.checked)} />
        {label}
      </label>)}
    </fieldset>}
    {prefsError && <p className="error" role="alert">{prefsError}</p>}
    {!preferences && prefsError && <button className="secondary" type="button" onClick={() => { setPrefsError(""); setPrefsRetry(prefsRetry + 1); }}>Повторить загрузку настроек</button>}
    {!preferences && !prefsError && <p role="status">Загружаем виды уведомлений…</p>}
  </section>;
}
