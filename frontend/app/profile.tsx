"use client";

import { Camera, UserRound } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api, message, type Profile } from "./model";
import { preparePhoto } from "./photo";

export function Avatar({ name, url }: { name: string; url: string }) {
  const [unavailable, setUnavailable] = useState("");
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0] ?? "").join("").toLocaleUpperCase("ru-RU");
  return <span className="avatar" aria-hidden="true">
    {url && unavailable !== url ?
      // The private image is fetched directly so the session cookie reaches Go.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={url} alt="" width={64} height={64} onError={() => setUnavailable(url)} loading="lazy" decoding="async" /> :
      initials || <UserRound size={20} aria-hidden="true" />}
  </span>;
}

export function ProfileSettings() {
  const [profile, setProfile] = useState<Profile>();
  const [name, setName] = useState("");
  const [share, setShare] = useState(false);
  const [busy, setBusy] = useState<"profile" | "avatar" | "">("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api<Profile>("profile", { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      setProfile(result);
      setName(result.displayName);
      setShare(result.shareDiary);
    }).catch((error) => { if (!controller.signal.aborted) setError(message(error)); });
    return () => controller.abort();
  }, [retry]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("profile");
    setError("");
    setNotice("");
    try {
      const result = await api<Profile>("profile", { method: "PUT", body: { displayName: name.trim(), shareDiary: share } });
      setProfile(result);
      setName(result.displayName);
      setNotice(result.shareDiary ? "Ты в таблице хавчика." : "Профиль сохранён. Дневник закрыт.");
    } catch (error) {
      setError(message(error));
    } finally { setBusy(""); }
  }

  async function changeAvatar(file?: File) {
    setBusy("avatar");
    setError("");
    setNotice("");
    try {
      let avatarUrl = "";
      if (file) {
        const image = await preparePhoto(file, "avatar");
        const result = await api<Pick<Profile, "avatarUrl">>("profile/avatar", { method: "PUT", body: { image } });
        avatarUrl = result.avatarUrl;
      } else {
        await api("profile/avatar", { method: "DELETE" });
      }
      setProfile((current) => current && { ...current, avatarUrl });
      setNotice(file ? "Аватарка сохранена." : "Аватарка удалена.");
    } catch (error) {
      setError(error instanceof Error ? error.message : message(error));
    } finally { setBusy(""); }
  }

  return <section className="panel profile" aria-labelledby="profile-heading">
    <h2 id="profile-heading">Профиль</h2>
    {!profile ? error ? <>
      <p className="error" role="alert">{error}</p>
      <button className="secondary" type="button" onClick={() => { setError(""); setRetry(retry + 1); }}>Повторить</button>
    </> : <p className="subtle" role="status">Загружаем профиль…</p> : <>
      <div className="profile-picture">
        <Avatar name={profile.displayName} url={profile.avatarUrl} />
        <div>
          <label className="upload">
            <Camera size={18} aria-hidden="true" />
            <span>{busy === "avatar" ? "Обновляем…" : profile.avatarUrl ? "Сменить аватарку" : "Загрузить аватарку"}</span>
            <input name="avatar" type="file" accept="image/*" disabled={!!busy}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void changeAvatar(file);
              }} />
          </label>
          {profile.avatarUrl && <button className="link" type="button" disabled={!!busy} onClick={() => void changeAvatar()}>Удалить аватарку</button>}
        </div>
      </div>
      <form className="profile-form" onSubmit={save} autoComplete="off">
        <fieldset disabled={!!busy}>
          <label>Имя в таблице
            <input name="display-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={40} required={share} />
          </label>
          <label className="checkbox">
            <input type="checkbox" name="share-diary" checked={share} onChange={(event) => setShare(event.target.checked)} aria-describedby="share-explainer" />
            Участвовать в таблице хавчика
          </label>
          <p id="share-explainer" className="field-note">Другие участники увидят имя, аватарку и твои приёмы пищи за любую выбранную дату. Участие можно выключить в любой момент.</p>
        </fieldset>
        <button className="primary" type="submit" disabled={!!busy}>{busy === "profile" ? "Сохраняем…" : "Сохранить профиль"}</button>
      </form>
      {notice && <p className="notice" role="status">{notice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </>}
  </section>;
}
