"use client";

import { ArrowRight, Utensils } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api, message } from "./model";

export function Brand() {
  return <div className="brand"><span className="brand-mark"><Utensils size={18} aria-hidden="true" /></span>Порция</div>;
}

export function Auth() {
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await api(register ? "register" : "login", {
        method: "POST",
        body: { email: values.get("email"), password: values.get("password"), code: values.get("code") ?? "" },
      });
      window.location.replace("/");
    } catch (error) {
      setError(message(error));
      setBusy(false);
    }
  }

  return <main className="portal">
    <section className="auth-card" aria-labelledby="auth-heading">
      <Brand />
      <h1 id="auth-heading">{register ? "Создать аккаунт" : "Войти в дневник"}</h1>
      <form onSubmit={submit} key={String(register)}>
        <label>Электронная почта<input type="email" name="email" autoComplete="email" spellCheck={false} maxLength={254} required /></label>
        <label>Пароль<input type="password" name="password" autoComplete={register ? "new-password" : "current-password"} minLength={10} maxLength={72} required /></label>
        {register && <label>Код приглашения<input name="code" autoComplete="off" maxLength={100} spellCheck={false} required /></label>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? "Подождите…" : register ? "Создать аккаунт" : "Войти"}<ArrowRight size={17} aria-hidden="true" /></button>
      </form>
      <button className="link" type="button" disabled={busy} onClick={() => { setError(""); setRegister(!register); }}>
        {register ? "Вернуться ко входу" : "Есть код приглашения?"}
      </button>
    </section>
  </main>;
}
