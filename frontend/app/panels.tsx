"use client";

import { Notifications } from "./notifications";

import { ChevronLeft, ChevronRight, LogOut, ScanLine } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { ProfileSettings } from "./profile";
import { CoachingSettings } from "./coaching";
import { api, count, dollars, empty, localDate, macros, message, monday, number, query, readable, shift, sum, timeFormat, weekday, type Insight, type Nutrition, type Receipt, type User, type Usage, type Week } from "./model";

function Bill({ receipt }: { receipt: Receipt }) {
  return <span className="bill">{dollars.format(receipt.usd)} <span>·</span> {count.format(receipt.input + receipt.output)} токенов</span>;
}

export function Weekly({initialDate, goals, ai}: {initialDate: string; goals: Nutrition; ai: boolean}) {
  const [start, setStart] = useState(() => monday(initialDate));
  const [data, setData] = useState<{ start: string; week?: Week; error?: string }>();
  const [retry, setRetry] = useState(0);
  const [thinking, setThinking] = useState(false);
  const [analysisError, setAnalysisError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    api<Week>("week?" + query(start), { signal: controller.signal }).then((week) => {
      if (!controller.signal.aborted) setData({ start, week });
    }).catch((error) => {
      if (!controller.signal.aborted) setData({ start, error: message(error) });
    });
    return () => controller.abort();
  }, [start, retry]);

  const result = data?.start === start ? data : undefined;
  const logged = result?.week?.days.filter((day) => day.count > 0) ?? [];
  const total = sum(logged);
  const maximum = Math.max(goals.kcal, ...logged.map((day) => day.kcal));
  const average = logged.length ? {
    kcal: Math.round(total.kcal / logged.length), protein: total.protein / logged.length,
    fat: total.fat / logged.length, carbs: total.carbs / logged.length,
  } : empty;

  function move(days: number) {
    setAnalysisError("");
    setStart(shift(start, days));
  }

  async function analyze() {
    setThinking(true);
    setAnalysisError("");
    try {
      const insight = await api<Insight>("week?" + query(start), { method: "POST" });
      setData((current) => current?.week && current.start === start ? { start, week: { ...current.week, insight } } : current);
    } catch (error) {
      setAnalysisError(message(error));
    } finally { setThinking(false); }
  }

  return <>
    <div className="page-heading"><div><p className="date-line">{readable(start)} – {readable(shift(start, 6))} / {localDate(start).getFullYear()}</p><h1>Неделя</h1></div>
      <div className="period-nav">
        <button type="button" className="icon-button" disabled={thinking || start <= "2000-01-03"} aria-label="Предыдущая неделя" onClick={() => move(-7)}><ChevronLeft size={21} aria-hidden="true" /></button>
        <button type="button" className="icon-button" disabled={thinking || start >= "2100-12-27"} aria-label="Следующая неделя" onClick={() => move(7)}><ChevronRight size={21} aria-hidden="true" /></button>
      </div>
    </div>
    {!result && <p className="panel" role="status">Загружаем сводку…</p>}
    {result?.error && <div className="panel"><p className="error" role="alert">{result.error}</p><button className="secondary" type="button" onClick={() => {setData(undefined); setRetry(retry + 1);}}>Повторить</button></div>}
    {result?.week && <div className="weekly-layout">
      <section className="panel weekly-chart" aria-labelledby="average-heading">
        <h2 id="average-heading">Калории за неделю</h2>
        <p className="subtle">{logged.length} из 7 дней с записями</p>
        <ul className="bar-list">
          {result.week.days.map((day) => <li key={day.date}>
            <span>{weekday(day.date)}</span><div className="bar-track" aria-hidden="true"><div style={{ width: day.kcal / maximum * 100 + "%" }} /></div>
            <strong>{day.count ? number.format(day.kcal) + " ккал" : "Нет записей"}</strong>
          </li>)}
        </ul>
        <p className="subtle">Дневная цель {number.format(goals.kcal)} ккал</p>
      </section>
      <div className="weekly-aside">
        <section className="panel">
          <h2>Среднее за дни с записями</h2>
          {logged.length > 0 ? <dl className="average-values">
            <div><dt>Калории</dt><dd>{number.format(average.kcal)} ккал</dd></div>
            {macros.map(({key, label}) => <div key={key}><dt>{label}</dt><dd>{number.format(average[key])} г</dd></div>)}
          </dl> : <p className="subtle">Добавьте хотя бы один приём пищи за эти дни.</p>}
        </section>
        <section className="panel advice" aria-labelledby="advice-heading">
          <h2 id="advice-heading"><ScanLine size={21} aria-hidden="true" /> Анализ DeepSeek</h2>
          {result.week.insight ? <>
            <p className="advice-text">{result.week.insight.advice}</p>
            <Bill receipt={result.week.insight.receipt} />
          </> : <>
            <p className="subtle">В анализ попадут итоги КБЖУ, твоя цель, краткое описание режима и выдержки из заметок об активности.</p>
            {ai ? <button className="secondary" type="button" disabled={thinking || (logged.length === 0 && !result.week.hasActivity)} onClick={analyze}>{thinking ? "Готовим анализ…" : "Проанализировать неделю"}</button> :
              <p className="subtle">Доступ появится после подключения ключа DeepSeek.</p>}
            {analysisError && <p className="error" role="alert">{analysisError}</p>}
          </>}
        </section>
      </div>
    </div>}
  </>;
}

const usageLabels = {meal:"Оценка порции",week:"Анализ недели",goal:"Совет по норме",assistant:"Ассистент"};
const targetLimits = { kcal: 10000, protein: 1000, fat: 1000, carbs: 2000 };

export function Settings({ user, onGoals }: { user: User; onGoals: (goals: Nutrition) => void }) {
  const [goals, setGoals] = useState(user.goals);
  const [state, setState] = useState<"save" | "logout" | "">("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [logoutError, setLogoutError] = useState("");
  const [usage, setUsage] = useState<Usage>();
  const [usageError, setUsageError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    api<Usage>("usage", { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setUsage(result);
    }).catch((error) => {
      if (!controller.signal.aborted) setUsageError(message(error));
    });
    return () => controller.abort();
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice("");
    setError("");
    setState("save");
    try {
      const result = await api<Nutrition>("goals", { method: "PUT", body: goals });
      onGoals(result);
      setNotice("Дневные цели сохранены.");
    } catch (error) { setError(message(error)); }
    finally { setState(""); }
  }

  async function logout() {
    setState("logout");
    setLogoutError("");
    try {
      await api("logout", { method: "POST" });
      window.location.replace("/");
    } catch (error) {
      setLogoutError(message(error));
      setState("");
    }
  }

  return <>
    <div className="page-heading"><h1>Профиль</h1></div>
    <Notifications />
    <div className="settings-layout">
      <div className="weekly-aside">
        <ProfileSettings />
        <section className="panel" id="daily-goals">
          <h2>Дневные цели</h2>
          <p className="subtle">Задайте свои ориентиры для дневника.</p>
          <form onSubmit={save} className="goal-form" autoComplete="off">
            <div className="numeric-fields">
              {[{ key: "kcal", label: "Калории" } as const, ...macros].map(({key, label}) =>
                <label key={key}>{label}, {key === "kcal" ? "ккал" : "г"}
                  <input name={key} type="number" inputMode="numeric" min={1} max={targetLimits[key]} value={goals[key] || ""}
                    onChange={(event) => setGoals({ ...goals, [key]: Number(event.target.value) })} required disabled={!!state} />
                </label>)}
            </div>
            <button type="submit" className="primary" disabled={!!state}>{state === "save" ? "Сохраняем…" : "Сохранить цели"}</button>
            {notice && <p className="notice" role="status">{notice}</p>}
            {error && <p className="error" role="alert">{error}</p>}
          </form>
        </section>
        <CoachingSettings ai={user.ai} onUse={(value) => {
          setGoals(value);
          setError("");
          setNotice("Ориентир подставлен. Проверь значения и нажми «Сохранить цели».");
          document.getElementById("daily-goals")?.scrollIntoView();
        }} />
        <section className="panel account-panel">
          <h2>Аккаунт</h2><p>{user.email}</p>
          <button type="button" className="secondary" disabled={!!state} onClick={logout}><LogOut size={17} aria-hidden="true" />{state === "logout" ? "Выходим…" : "Выйти"}</button>
          {logoutError && <p className="error" role="alert">{logoutError}</p>}
        </section>
      </div>
      <section className="panel usage" aria-labelledby="usage-heading">
        <h2 id="usage-heading">Расходы DeepSeek</h2>
        <p className="subtle">{user.ai ? "Суммы рассчитаны по токенам и тарифам DeepSeek." : "Ключ DeepSeek ещё не подключён."}</p>
        {usageError && <p className="error" role="alert">{usageError}</p>}
        {!usage && !usageError && <p role="status">Загружаем расходы…</p>}
        {usage && <>
          <div className="spend-total"><strong>{dollars.format(usage.total.usd)}</strong><span>За всё время</span></div>
          <dl className="average-values">
            <div><dt>Входные токены</dt><dd>{count.format(usage.total.input)}</dd></div>
            <div><dt>Из кеша</dt><dd>{count.format(usage.total.cached)}</dd></div>
            <div><dt>Выходные токены</dt><dd>{count.format(usage.total.output)}</dd></div>
            <div><dt>Запросы сегодня (UTC)</dt><dd>{usage.today} / {usage.limit}</dd></div>
          </dl>
          {usage.unknown > 0 && <p className="subtle">Запросов без данных о списании: {usage.unknown}.</p>}
          {usage.recent.length > 0 && <>
            <h3>Последние запросы</h3>
            <ul className="requests">
              {usage.recent.map((request) => {
                const at = new Date(request.at);
                return <li key={request.id}>
                  <span>{usageLabels[request.kind]}<small>{new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" }).format(at)} · {timeFormat.format(at)}</small></span>
                  {request.receipt ? <Bill receipt={request.receipt} /> : <small>Стоимость неизвестна</small>}
                </li>;
              })}
            </ul>
          </>}
        </>}
      </section>
    </div>
  </>;
}
