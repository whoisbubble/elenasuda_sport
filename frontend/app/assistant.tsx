"use client";

import { CalendarRange, ChefHat, Dumbbell, HeartPulse, Plus, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, count, dollars, macros, message, number, query, readable, RequestError, shift, type Nutrition, type Receipt } from "./model";
import "./assistant.css";

export type AssistantMode = "food" | "workout" | "day" | "health";
type FoodOption = Nutrition & { name: string; portion: string };
type Exercise = { name: string; dose: string; rest: string };
type Workout = { title: string; minutes: number; steps: Exercise[] };
type ScheduleLine = { id?: string; version?: string; kind?: "task" | "workout"; title: string; time: string; day: string };
type Answer = { answer: string; meals?: FoodOption[]; workout?: Workout; plan?: ScheduleLine[]; balance?: { entries: number; remaining: Nutrition }; receipt: Receipt };
type Memory = { summary: string; weekStart: string | null };
type AssistantProfile = { context: string; shareWellbeing: boolean };

const scenarios = {
  health: { label: "Здоровье и привычки", icon: HeartPulse, hint: "Вопрос о здоровье или привычках", example: "Последние дни хуже сплю. Что видно по моим записям?" },
  food: { label: "Что поесть дальше?", icon: ChefHat, hint: "Продукты, предпочтения или что хочется съесть", example: "Дома есть курица, рис и брокколи…" },
  workout: { label: "Составь тренировку", icon: Dumbbell, hint: "Цель, опыт, время, инвентарь и ограничения", example: "30 минут дома, новичок, есть гантели…" },
  day: { label: "Помоги распланировать день", icon: CalendarRange, hint: "Приоритеты и время, когда вы свободны", example: "После 16:00 свободен, главное — подготовить отчёт…" },
};

function followUpContext(questions: string[], answer: Answer): string {
  const details = answer.meals?.map(({ name }) => name).join(", ") ??
    answer.workout?.steps.map(({ name, dose }) => name + " " + dose).join(", ") ??
    answer.plan?.map(({ time, title }) => time + " " + title).join(", ") ?? "";
  return Array.from([questions.map((question) => question.slice(0, 110)).join(" / "), answer.answer, details].filter(Boolean).join(" / ")).slice(0, 1200).join("");
}

export function Assistant({ today, ai, initialMode = "health" }: { today: string; ai: boolean; initialMode?: AssistantMode }) {
  const [mode, setMode] = useState(initialMode);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<Answer>();
  const [questions, setQuestions] = useState<string[]>([]);
  const [generation, setGeneration] = useState(0);
  const [rejectedReceipt, setRejectedReceipt] = useState<Receipt>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const answerHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (generation) answerHeading.current?.focus();
  }, [generation]);

  function choose(next: AssistantMode) {
    if (busy || next === mode) return;
    setMode(next);
    setQuestion("");
    setAnswer(undefined);
    setQuestions([]);
    setError("");
    setRejectedReceipt(undefined);
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = question.trim();
    if (busy || ((answer || mode === "health") && !text)) return;
    setBusy(true);
    setError("");
    setRejectedReceipt(undefined);
    try {
      const result = await api<Answer>("assistant?" + query(today), {
        method: "POST",
        body: { mode, question: text, followUp: answer ? followUpContext(questions, answer) : "" },
      });
      if (text) setQuestions((previous) => previous.length < 3 ? [...previous, text] : [previous[0], previous[2], text]);
      setAnswer(result);
      setGeneration((value) => value + 1);
      setQuestion("");
    } catch (issue) {
      setError(message(issue));
      if (issue instanceof RequestError) setRejectedReceipt(issue.receipt);
    } finally { setBusy(false); }
  }

  const scenario = scenarios[mode];
  return <section className="assistant-space" aria-labelledby="assistant-heading">
    <div className="assistant-banner">
      <span className="today-stamp"><Sparkles size={25} aria-hidden="true" /></span>
      <div>
        <h1 id="assistant-heading">Ассистент</h1>
        <p>Обсудите питание, тренировки, планы и самочувствие.</p>
      </div>
    </div>

    {ai ? <div className="assistant-modes" role="group" aria-label="Что поручить ассистенту">
      {(Object.keys(scenarios) as AssistantMode[]).map((value) => {
        const { icon: Icon, label } = scenarios[value];
        return <button type="button" className="secondary" key={value} aria-pressed={mode === value} disabled={busy} onClick={() => choose(value)}>
          <Icon size={20} aria-hidden="true" />{label}
        </button>;
      })}
    </div> : <p className="panel">Администратор ещё не подключил DeepSeek.</p>}
    <AssistantPersonalContext />

    {answer && <div className="assistant-result" aria-label="Ответ ассистента">
      <div className="panel assistant-card">
        <div className="assistant-result-heading"><h2 ref={answerHeading} tabIndex={-1}>Ответ DeepSeek</h2><AssistantBill receipt={answer.receipt} /></div>
        <p className="assistant-answer">{answer.answer}</p>
      </div>
      {answer.balance && <AssistantBalance balance={answer.balance} />}
      {answer.meals && <section className="assistant-meals" aria-label="Варианты еды">{answer.meals.map((option, index) => <article className="panel assistant-card" key={index}>
        <h3>{option.name}</h3>
        <p>{option.portion}</p>
        <p className="assistant-macros">≈ {number.format(option.kcal)} ккал · Б {number.format(option.protein)} г · Ж {number.format(option.fat)} г · У {number.format(option.carbs)} г</p>
      </article>)}</section>}
      {answer.workout && <AssistantWorkout key={generation} workout={answer.workout} today={today} />}
      {mode === "day" && answer.plan && <AssistantPlan key={generation} plan={answer.plan} today={today} />}
    </div>}

    {ai && <form className="panel assistant-card" onSubmit={(event) => void ask(event)}>
      <label htmlFor="assistant-question">{answer ? "Что уточнить в ответе?" : scenario.hint}</label>
      <textarea id="assistant-question" name="question" value={question} onChange={(event) => setQuestion(event.currentTarget.value)}
        maxLength={700} rows={3} disabled={busy} placeholder={answer ? "Например, сделай вариант на 20 минут…" : scenario.example}
        aria-describedby="assistant-context-note" autoComplete="off" />
      <p id="assistant-context-note" className="field-note">{mode === "health"
        ? "Ассистент опирается на записи и ваш личный контекст. Он может помочь заметить закономерности и подготовить вопросы врачу. При внезапных тяжёлых симптомах обращайтесь за срочной помощью."
        : "По запросу DeepSeek получит короткую сводку из вашего дневника или планов."}</p>
      <div className="assistant-actions">
        <button type="submit" className="primary" disabled={busy || Boolean((answer || mode === "health") && !question.trim())}>
          <Sparkles size={17} aria-hidden="true" />{answer ? "Уточнить ответ" : "Спросить DeepSeek"}
        </button>
        {answer && <button type="button" className="secondary" disabled={busy} onClick={() => { setAnswer(undefined); setQuestions([]); setQuestion(""); setError(""); setRejectedReceipt(undefined); }}>Новый запрос</button>}
      </div>
      {busy && <p role="status">DeepSeek готовит ответ…</p>}
      {error && <div role="alert" className="error">{error}{rejectedReceipt && <AssistantBill receipt={rejectedReceipt} />}</div>}
    </form>}

    <AssistantMemory />
  </section>;
}

function AssistantBalance({ balance }: { balance: NonNullable<Answer["balance"]> }) {
  const values = [{ key: "kcal", label: "Калории" } as const, ...macros];
  return <section className="panel assistant-card" aria-labelledby="assistant-balance-title">
    <h2 id="assistant-balance-title">Баланс на сегодня</h2>
    <p className="field-note">Записей о еде: {balance.entries}</p>
    <dl className="assistant-balance">
      {values.map(({ key, label }) => {
        const value = balance.remaining[key];
        return <div key={key}><dt>{label}</dt>
          <dd><strong>{number.format(Math.abs(value))} {key === "kcal" ? "ккал" : "г"}</strong>
            <small>{value < 0 ? "выше цели" : "до цели"}</small></dd>
        </div>;
      })}
    </dl>
  </section>;
}

function AssistantBill({ receipt }: { receipt: Receipt }) {
  return <span className="bill">{count.format(receipt.input + receipt.output)} токенов · {dollars.format(receipt.usd)}</span>;
}

function AssistantWorkout({ workout, today }: { workout: Workout; today: string }) {
  const [steps, setSteps] = useState(() => workout.steps.map((step) =>
    [step.name, step.dose, step.rest ? "отдых " + step.rest : ""].filter(Boolean).join(" · ")));
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || saved) return;
    const draft = new FormData(event.currentTarget);
    const title = String(draft.get("title") ?? "").trim();
    const edited = steps.map((step) => step.trim()).filter(Boolean);
    if (!title || !edited.length) {
      setError("Укажите название и хотя бы одно упражнение.");
      return;
    }
    setPending(true);
    setError("");
    try {
      await api("tracker", { method: "POST", body: { kind: "workout", title,
        body: "", day: String(draft.get("day") || "") || null, reminder: null, plannedTime: null,
        done: false, minutes: Number(draft.get("minutes") || 0), steps: edited.map((label) => ({ label, done: false })),
      } });
      setSaved(true);
    } catch (issue) { setError(message(issue)); }
    finally { setPending(false); }
  }

  return <form className="panel assistant-card" onSubmit={(event) => void save(event)}>
    <h2>Черновик тренировки</h2>
    <p className="subtle">Можно изменить дату, длительность и упражнения перед сохранением.</p>
    <fieldset className="assistant-workout" disabled={pending || saved}>
      <label>Название<input name="title" defaultValue={workout.title} required maxLength={140} /></label>
      <div className="assistant-fields">
        <label>Дата<input name="day" type="date" defaultValue={today} min="2000-01-01" max="2100-12-31" /></label>
        <label>Длительность, мин<input name="minutes" type="number" defaultValue={workout.minutes} min={1} max={1440} inputMode="numeric" required /></label>
      </div>
      <fieldset className="assistant-exercises">
        <legend>Упражнения</legend>
        {steps.map((step, index) => <div className="exercise-field" key={index}>
          <textarea value={step} rows={2} maxLength={140} aria-label={"Упражнение " + (index + 1)} name={"exercise-" + (index + 1)}
            onChange={(event) => { const next = event.currentTarget.value; setSteps((previous) => previous.map((value, i) => i === index ? next : value)); }} />
          <button type="button" className="icon-button" aria-label={"Убрать упражнение " + (index + 1)}
            onClick={() => setSteps((previous) => previous.filter((_, i) => i !== index))}><X size={18} aria-hidden="true" /></button>
        </div>)}
        <button type="button" className="secondary" disabled={steps.length >= 24} onClick={() => setSteps((previous) => [...previous, ""])}>
          <Plus size={17} aria-hidden="true" /> Добавить упражнение
        </button>
      </fieldset>
    </fieldset>
    {!saved && <div className="assistant-actions"><button className="primary" type="submit" disabled={pending}>{pending ? "Сохраняем…" : "Сохранить тренировку"}</button></div>}
    {error && <p role="alert" className="error">{error}</p>}
    {saved && <div role="status" className="assistant-actions"><span>Тренировка сохранена.</span><a className="secondary" href="#workouts">К тренировкам</a></div>}
  </form>;
}

function AssistantPlan({ plan, today }: { plan: ScheduleLine[]; today: string }) {
  const [rows, setRows] = useState(() => plan.map((line) => ({ ...line, selected: false })));
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [applied, setApplied] = useState(0);
  const selected = rows.filter((row) => row.selected && row.id && row.version);
  function alter(index: number, patch: Partial<ScheduleLine & { selected: boolean }>) {
    setRows((current) => current.map((row, i) => i === index ? { ...row, ...patch } : row));
  }

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || applied || !selected.length) return;
    setPending(true);
    setError("");
    try {
      const result = await api<{ applied: number }>("assistant/apply?" + query(today), { method: "POST", body: {
        changes: selected.map(({ id, version, day, time }) => ({ id, version, day, time })),
      } });
      setApplied(result.applied);
    } catch (issue) { setError(message(issue)); }
    finally { setPending(false); }
  }

  return <form className="panel assistant-card" onSubmit={(event) => void apply(event)}>
    <h2>Черновик дня</h2>
    <p className="subtle">Отметьте записи, которые хотите перенести. Паузы и идеи остаются подсказками.</p>
    <fieldset disabled={pending || applied > 0}>
      <ol className="assistant-timeline">{rows.map((row, index) => <li key={index}>
        {row.id ? <>
          <label className="checkbox"><input type="checkbox" checked={row.selected} onChange={(event) => alter(index, { selected: event.currentTarget.checked })} />
            <span>{row.title}{row.kind === "workout" && <small> · тренировка</small>}</span>
          </label>
          <div className="assistant-fields">
            <label>Дата<input type="date" name={"day-" + index} value={row.day} required={row.selected} min={today} max={shift(today, 6)}
              disabled={!row.selected} onChange={(event) => alter(index, { day: event.currentTarget.value })} /></label>
            <label>Время<input type="time" name={"time-" + index} value={row.time} required={row.selected}
              disabled={!row.selected} onChange={(event) => alter(index, { time: event.currentTarget.value })} /></label>
          </div>
        </> : <p className="assistant-timeline-tip"><time dateTime={row.time}>{row.time}</time> <span>{row.title}</span></p>}
      </li>)}</ol>
    </fieldset>
    {!applied && selected.length > 0 && <button className="primary" type="submit" disabled={pending}>{pending ? "Сохраняем…" : "Применить выбранное (" + selected.length + ")"}</button>}
    {applied > 0 && <div role="status" className="assistant-actions"><span>Обновлено записей: {applied}.</span><a className="secondary" href="#plans">К планам</a></div>}
    {error && <p role="alert" className="error">{error}</p>}
  </form>;
}

function AssistantPersonalContext() {
  const [profile, setProfile] = useState<AssistantProfile>();
  const [draft, setDraft] = useState<AssistantProfile>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api<AssistantProfile>("assistant/profile", { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) { setProfile(data); setDraft(data); }
    }).catch((issue) => {
      if (!controller.signal.aborted) setError(message(issue));
    });
    return () => controller.abort();
  }, [retry]);

  async function save(method: "PUT" | "DELETE") {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await api<AssistantProfile>("assistant/profile", { method, body: method === "PUT" ? draft : undefined });
      setProfile(updated);
      setDraft(updated);
      setConfirm(false);
      setNotice(method === "PUT" ? "Личный контекст сохранён." : "Личный контекст очищен.");
    } catch (issue) { setError(message(issue)); }
    finally { setBusy(false); }
  }

  return <details className="panel assistant-personal">
    <summary>Личный контекст ассистента</summary>
    <div className="assistant-personal-body">
      <p className="subtle">Укажите цели, привычный распорядок и то, что стоит учитывать в ответах. Эти сведения отправляются DeepSeek вместе с вопросом или общим анализом.</p>
      {!draft && !error && <p role="status">Загружаем настройки…</p>}
      {!draft && error && <button className="secondary" type="button" onClick={() => { setError(""); setRetry((value) => value + 1); }}>Повторить</button>}
      {draft && <form className="assistant-card" onSubmit={(event) => { event.preventDefault(); void save("PUT"); }}>
        <label htmlFor="assistant-profile-context">Что учесть в ответах</label>
        <textarea id="assistant-profile-context" name="context" rows={4} maxLength={1000} disabled={busy} value={draft.context}
          placeholder="Например, плаваю по средам, сменный график, хочу наладить сон…"
          onChange={(event) => { const context = event.currentTarget.value; setDraft({ ...draft, context }); }} />
        <label className="checkbox"><input type="checkbox" checked={draft.shareWellbeing} disabled={busy} onChange={(event) => {
          const shareWellbeing = event.currentTarget.checked;
          setDraft({ ...draft, shareWellbeing });
        }} />Добавлять заметки о самочувствии к вопросам о здоровье и общему анализу</label>
        <div className="assistant-actions">
          <button type="submit" className="primary" disabled={busy || (profile?.context === draft.context && profile?.shareWellbeing === draft.shareWellbeing)}>
            {busy ? "Сохраняем…" : "Сохранить контекст"}
          </button>
          {(profile?.context || profile?.shareWellbeing) && !confirm && <button type="button" className="secondary" disabled={busy}
            onClick={() => setConfirm(true)}>Очистить</button>}
        </div>
        {confirm && <div className="delete-confirm">
          <p>Удалить личный контекст и сбросить настройку отправки заметок?</p>
          <button type="button" className="danger" disabled={busy} onClick={() => void save("DELETE")}>Очистить контекст</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setConfirm(false)}>Отмена</button>
        </div>}
      </form>}
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
    </div>
  </details>;
}

function AssistantMemory() {
  const [memory, setMemory] = useState<Memory>();
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api<Memory>("assistant/memory", { signal: controller.signal }).then(setMemory).catch((issue) => {
      if (!controller.signal.aborted) setError(message(issue));
    });
    return () => controller.abort();
  }, []);

  async function clear() {
    setBusy(true);
    setError("");
    try {
      setMemory(await api<Memory>("assistant/memory", { method: "DELETE" }));
      setConfirm(false);
    } catch (issue) { setError(message(issue)); }
    finally { setBusy(false); }
  }

  return <section className="panel assistant-card" aria-labelledby="assistant-memory-heading">
    <h2 id="assistant-memory-heading">Что ассистент помнит</h2>
    {!memory && !error && <p role="status">Загружаем резюме…</p>}
    {memory && !memory.summary && <p>Короткое резюме появится после анализа недели.</p>}
    {memory && memory.summary && <>
      {memory.weekStart && <p className="field-note">Неделя с <time dateTime={memory.weekStart}>{readable(memory.weekStart)}</time></p>}
      <p className="assistant-answer">{memory.summary}</p>
      {!confirm ? <button className="secondary" type="button" onClick={() => setConfirm(true)}>Очистить резюме</button> :
        <div className="delete-confirm">
          <p>Удалить резюме из памяти ассистента?</p>
          <button type="button" className="danger" disabled={busy} onClick={() => void clear()}>Удалить резюме</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => { setConfirm(false); setError(""); }}>Отмена</button>
        </div>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
