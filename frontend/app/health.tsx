"use client";

import { Activity, ArrowLeft, ArrowRight, Bell, CalendarDays, Moon, Ruler, Sparkles } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, message, number, query, readable, shift } from "./model";
import "./health.css";

type SleepWindow = { bed: string; wake: string };
type Sleep = SleepWindow & { minutes: number };
type Measurement = { weight: number | null; height: number | null; waist: number | null; day: string | null };
type Reminder = { enabled: boolean; weekday: number; time: string; zone: string };
type HealthLog = {
  sleep: Sleep | null;
  wellbeing: string;
  measurement: Measurement | null;
  recordedMeasurement: Measurement | null;
  defaults: SleepWindow;
  reminder: Reminder;
  recentMeasurements: Measurement[];
};

type Resource = "sleep" | "wellbeing" | "measurement" | "defaults" | "reminder";
type Save = (resource: Resource, body: unknown) => Promise<void>;
type View = "sleep" | "wellbeing" | "measure";

const tools = {
  sleep: { label: "Сон", icon: Moon, analysis: "sleep" },
  wellbeing: { label: "Самочувствие", icon: Activity, analysis: "wellbeing" },
  measure: { label: "Замеры", icon: Ruler, analysis: "measurements" },
} as const;
const views = Object.keys(tools) as View[];
const weekdays = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
const metrics = [
  { key: "weight", label: "Вес", unit: "кг", min: 35, max: 350, step: 0.1 },
  { key: "height", label: "Рост", unit: "см", min: 120, max: 235, step: 1 },
  { key: "waist", label: "Талия", unit: "см", min: 30, max: 300, step: 0.1 },
] as const;
const noMeasurements = { weight: null, height: null, waist: null };

function sleepDuration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return [hours && hours + " ч", minutes % 60 && minutes % 60 + " мин"].filter(Boolean).join(" ");
}

function useHealth(date: string) {
  const [snapshot, setSnapshot] = useState<{ date: string; data?: HealthLog; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<HealthLog>("health-log?" + query(date), { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setSnapshot({ date, data });
    }).catch((issue) => {
      if (!controller.signal.aborted) setSnapshot({ date, error: message(issue) });
    });
    return () => controller.abort();
  }, [date, attempt]);

  async function save(resource: Resource, body: unknown) {
    const data = await api<HealthLog>("health-log/" + resource + "?" + query(date), { method: "PUT", body });
    setSnapshot((previous) => previous?.date === date ? { date, data } : previous);
  }

  return {
    snapshot: snapshot?.date === date ? snapshot : undefined,
    save,
    retry: () => { setSnapshot(undefined); setAttempt((value) => value + 1); },
  };
}

export function HealthQuick({ today }: { today: string }) {
  const { snapshot } = useHealth(today);
  const data = snapshot?.data;
  const labels = {
    sleep: data?.sleep ? sleepDuration(data.sleep.minutes) : "Записать сон",
    wellbeing: data?.wellbeing ? "Есть заметка за день" : "Как самочувствие?",
    measure: [data?.measurement?.weight ? number.format(data.measurement.weight) + " кг" : "", data?.measurement?.height ? number.format(data.measurement.height) + " см" : ""].filter(Boolean).join(" · ") || "Вес, рост и талия",
  };

  return <section className="health-quick" aria-labelledby="health-quick-title">
    <div className="health-quick-heading">
      <h2 id="health-quick-title">Здоровье</h2>
      <div className="heading-actions">
        <a className="tracker-link" href="#analysis"><Sparkles size={17} aria-hidden="true" /> Анализы</a>
        <a className="tracker-link" href="#health">Дневник <ArrowRight size={17} aria-hidden="true" /></a>
      </div>
    </div>
    <div className="health-quick-grid">
      {views.map((view) => {
        const { label, icon: Icon } = tools[view];
        return <a className={"health-quick-card health-" + view} href={"#health/" + view} key={view}>
          <span className="health-symbol"><Icon size={20} aria-hidden="true" /></span>
          <span className="health-quick-copy"><strong>{label}</strong><small>{labels[view]}</small></span>
          <ArrowRight size={17} aria-hidden="true" className="health-quick-arrow" />
        </a>;
      })}
    </div>
  </section>;
}

export function Health({ today, target = "" }: { today: string; target?: string }) {
  const view: View = target === "wellbeing" || target === "measure" ? target : "sleep";
  const [selection, setSelection] = useState<string>();
  const day = selection ?? today;
  const { snapshot, retry, save } = useHealth(day);
  const data = snapshot?.data;

  return <section className="health-space" aria-labelledby="health-title">
    <div className="health-page-head"><div><h1 id="health-title">Дневник здоровья</h1></div>
      <a className="secondary" href="#analysis"><Sparkles size={18} aria-hidden="true" /> Анализ</a>
    </div>
    <nav className="health-tabs" aria-label="Разделы здоровья">
      {views.map((value) => {
        const { label, icon: Icon } = tools[value];
        return <a className="secondary" key={value} href={"#health/" + value} aria-current={value === view ? "page" : undefined}>
          <Icon size={18} aria-hidden="true" />{label}
        </a>;
      })}
    </nav>
    <div className="health-date panel" role="group" aria-label="Дата записи">
      <button className="icon-button" type="button" aria-label="Предыдущий день" disabled={day <= "2000-01-01"} onClick={() => setSelection(shift(day, -1))}><ArrowLeft size={18} aria-hidden="true" /></button>
      <label>{view === "sleep" ? "Дата пробуждения" : "Дата записи"}
        <input type="date" name="health-date" min="2000-01-01" max={today} value={day} onChange={(event) => {
          if (event.currentTarget.validity.valid && event.currentTarget.value) setSelection(event.currentTarget.value);
        }} />
      </label>
      <button className="icon-button" type="button" aria-label="Следующий день" disabled={day >= today} onClick={() => setSelection(shift(day, 1))}><ArrowRight size={18} aria-hidden="true" /></button>
    </div>
    {!snapshot && <p className="panel" role="status">Загружаем записи…</p>}
    {snapshot?.error && <div className="panel health-panel"><p className="error" role="alert">{snapshot.error}</p>
      <button type="button" className="secondary" onClick={retry}>Повторить</button>
    </div>}
    {data && <div className="health-layout" key={view + "/" + day}>
      {view === "sleep" && <>
        <SleepEditor data={data} save={save} />
        <SleepDefaults defaults={data.defaults} save={save} />
      </>}
      {view === "wellbeing" && <WellbeingEditor note={data.wellbeing} save={save} />}
      {view === "measure" && <>
        <MeasurementEditor data={data} save={save} />
        <div className="health-aside">
          <MeasurementReminder reminder={data.reminder} save={save} />
          <MeasurementHistory rows={data.recentMeasurements} onDay={setSelection} />
        </div>
      </>}
    </div>}
    <a className="tracker-link" href={"#analysis/" + tools[view].analysis}><Sparkles size={18} aria-hidden="true" /> Анализ раздела «{tools[view].label}»</a>
  </section>;
}

function useSave(save: Save) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function perform(resource: Resource, body: unknown, success: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await save(resource, body);
      setNotice(success);
      return true;
    } catch (issue) {
      setError(message(issue));
      return false;
    } finally { setBusy(false); }
  }
  return { busy, error, notice, perform };
}

function Feedback({ error, notice }: { error: string; notice: string }) {
  if (error) return <p className="error" role="alert">{error}</p>;
  return <p className="health-feedback" role="status">{notice}</p>;
}

function ClearRecord({ what, busy, onClear }: { what: string; busy: boolean; onClear: () => Promise<boolean> }) {
  const [confirm, setConfirm] = useState(false);
  if (!confirm) return <button type="button" className="danger" disabled={busy} onClick={() => setConfirm(true)}>Удалить запись</button>;
  return <div className="delete-confirm">
    <p>{what}</p>
    <button type="button" className="danger" disabled={busy} onClick={async () => { if (await onClear()) setConfirm(false); }}>Удалить</button>
    <button type="button" className="secondary" disabled={busy} onClick={() => setConfirm(false)}>Отмена</button>
  </div>;
}

function TimeFields({ bed, wake, onChange }: SleepWindow & { onChange: (key: keyof SleepWindow, value: string) => void }) {
  return <div className="health-fields">
    <label>Лёг спать<input type="time" name="bed" value={bed} onChange={(event) => onChange("bed", event.currentTarget.value)} required /></label>
    <label>Проснулся<input type="time" name="wake" value={wake} onChange={(event) => onChange("wake", event.currentTarget.value)} required /></label>
  </div>;
}

function SleepEditor({ data, save }: { data: HealthLog; save: Save }) {
  const [times, setTimes] = useState<SleepWindow>(data.sleep ?? data.defaults);
  const state = useSave(save);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void state.perform("sleep", { bed: times.bed, wake: times.wake }, "Сон записан.");
  }

  return <form className="panel health-panel" onSubmit={submit}>
    <h2><Moon size={21} aria-hidden="true" /> Сон</h2>
    <p className="subtle">{data.sleep ? sleepDuration(data.sleep.minutes) + " · " + data.sleep.bed + " — " + data.sleep.wake : "Если легли вечером, выберите день, в который проснулись."}</p>
    <fieldset disabled={state.busy}>
      <TimeFields {...times} onChange={(key, value) => setTimes((before) => ({ ...before, [key]: value }))} />
      <div className="health-actions">
        <button type="submit" className="primary">{state.busy ? "Сохраняем…" : "Записать сон"}</button>
        {data.defaults.bed && data.defaults.wake && <button className="secondary" type="button" onClick={() => setTimes(data.defaults)}>Подставить обычное время</button>}
      </div>
    </fieldset>
    {data.sleep && <ClearRecord what="Удалить сон за выбранную дату?" busy={state.busy}
      onClear={async () => {
        const success = await state.perform("sleep", { bed: "", wake: "" }, "Запись о сне удалена.");
        if (success) setTimes(data.defaults);
        return success;
      }} />}
    <Feedback {...state} />
  </form>;
}

function SleepDefaults({ defaults, save }: { defaults: SleepWindow; save: Save }) {
  const [times, setTimes] = useState(defaults);
  const state = useSave(save);

  return <form className="panel health-panel" onSubmit={(event) => {
    event.preventDefault();
    void state.perform("defaults", times, "Обычное время сна сохранено.");
  }}>
    <h2>Обычное время сна</h2>
    <p className="subtle">Подставим это время при создании записи. Можно поправить перед сохранением.</p>
    <fieldset disabled={state.busy}>
      <TimeFields {...times} onChange={(key, value) => setTimes((before) => ({ ...before, [key]: value }))} />
      <div className="health-actions">
        <button type="submit" className="primary">Сохранить время</button>
        {defaults.bed && <button type="button" className="secondary" onClick={async () => {
          const value = { bed: "", wake: "" };
          if (await state.perform("defaults", value, "Обычное время сна очищено.")) setTimes(value);
        }}>Очистить</button>}
      </div>
    </fieldset>
    <Feedback {...state} />
  </form>;
}

function WellbeingEditor({ note, save }: { note: string; save: Save }) {
  const [text, setText] = useState(note);
  const state = useSave(save);
  return <form className="panel health-panel" onSubmit={(event) => {
    event.preventDefault();
    void state.perform("wellbeing", { note: text.trim() }, "Самочувствие записано.");
  }}>
    <h2><Activity size={21} aria-hidden="true" /> Самочувствие</h2>
    <label>Заметка за этот день<textarea name="wellbeing" rows={6} maxLength={1500} value={text} disabled={state.busy}
      onChange={(event) => setText(event.currentTarget.value)} placeholder="Например, проснулся бодрым, устал к вечеру…" required /></label>
    <div className="health-actions">
      <button type="submit" className="primary" disabled={state.busy || !text.trim()}>{state.busy ? "Сохраняем…" : "Сохранить заметку"}</button>
      {note && <ClearRecord what="Удалить заметку о самочувствии за выбранную дату?" busy={state.busy}
        onClear={async () => {
          const success = await state.perform("wellbeing", { note: "" }, "Заметка удалена.");
          if (success) setText("");
          return success;
        }} />}
    </div>
    <Feedback {...state} />
  </form>;
}

function MeasurementEditor({ data, save }: { data: HealthLog; save: Save }) {
  const record = data.recordedMeasurement;
  const state = useSave(save);
  const [fields, setFields] = useState(() => Object.fromEntries(metrics.map(({ key }) => [key, String(record?.[key] ?? "")])) as Record<typeof metrics[number]["key"], string>);
  const hasValue = Object.values(fields).some(Boolean);
  function clearFields() {
    setFields({ weight: "", height: "", waist: "" });
  }

  return <form className="panel health-panel" onSubmit={(event) => {
    event.preventDefault();
    if (!hasValue) return;
    void state.perform("measurement", {
      weight: fields.weight ? Number(fields.weight) : null,
      height: fields.height ? Number(fields.height) : null,
      waist: fields.waist ? Number(fields.waist) : null,
    }, "Замеры записаны.");
  }}>
    <h2><Ruler size={21} aria-hidden="true" /> Замеры</h2>
    {data.measurement && <dl className="health-metrics" aria-label="Последние известные значения">
      {metrics.map(({ key, label, unit }) => <div key={key}>
        <dt>{label}</dt><dd>{data.measurement?.[key] == null ? "—" : number.format(data.measurement[key]) + " " + unit}</dd>
      </div>)}
    </dl>}
    <p className="subtle">Можно записать любой один замер или заполнить все поля.</p>
    <fieldset disabled={state.busy}>
      <div className="health-fields">
        {metrics.map(({ key, label, unit, min, max, step }) => <label key={key}>{label}, {unit}
          <input name={key} type="number" inputMode="decimal" min={min} max={max} step={step} value={fields[key]}
            onChange={(event) => { const value = event.currentTarget.value; setFields((before) => ({ ...before, [key]: value })); }} />
        </label>)}
      </div>
      <div className="health-actions">
        <button type="submit" className="primary" disabled={!hasValue}>{state.busy ? "Сохраняем…" : "Сохранить замеры"}</button>
        {record && <ClearRecord what="Удалить все замеры за выбранную дату?" busy={state.busy}
          onClear={async () => {
            const success = await state.perform("measurement", noMeasurements, "Замеры за эту дату удалены.");
            if (success) clearFields();
            return success;
          }} />}
      </div>
    </fieldset>
    <Feedback {...state} />
  </form>;
}

function MeasurementReminder({ reminder, save }: { reminder: Reminder; save: Save }) {
  const [draft, setDraft] = useState(reminder);
  const [localZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const state = useSave(save);

  return <form className="panel health-panel" onSubmit={(event) => {
    event.preventDefault();
    void state.perform("reminder", draft, draft.enabled ? "Еженедельное напоминание включено." : "Еженедельное напоминание выключено.");
  }}>
    <h2><Bell size={21} aria-hidden="true" /> Напомнить о замерах</h2>
    <fieldset disabled={state.busy}>
      <label className="checkbox"><input type="checkbox" checked={draft.enabled} onChange={(event) => {
        const enabled = event.currentTarget.checked;
        setDraft((before) => ({ ...before, enabled }));
      }} />Раз в неделю</label>
      {draft.enabled && <>
        <div className="health-fields">
          <label>День недели<select name="weekday" value={draft.weekday} onChange={(event) => {
            const weekday = Number(event.currentTarget.value);
            setDraft((before) => ({ ...before, weekday }));
          }}>{weekdays.map((name, index) => <option value={index + 1} key={name}>{name}</option>)}</select></label>
          <label>Время<input name="reminder-time" type="time" value={draft.time} required onChange={(event) => {
            const time = event.currentTarget.value;
            setDraft((before) => ({ ...before, time }));
          }} /></label>
        </div>
        {draft.zone !== localZone ? <div className="health-actions">
          <p className="field-note">Часовой пояс · {draft.zone}</p>
          <button type="button" className="secondary" onClick={() => setDraft((before) => ({ ...before, zone: localZone }))}>Использовать текущий</button>
        </div> : <p className="field-note">Часовой пояс · {localZone}</p>}
        <p className="field-note">Для доставки включите push и категорию «Напоминания». <a href="#settings">Настройки</a></p>
      </>}
      <div className="health-actions"><button type="submit" className="primary" disabled={draft.enabled === reminder.enabled && draft.weekday === reminder.weekday && draft.time === reminder.time && draft.zone === reminder.zone}>
        Сохранить напоминание
      </button></div>
    </fieldset>
    <Feedback {...state} />
  </form>;
}

function MeasurementHistory({ rows, onDay }: { rows: Measurement[]; onDay: (day: string) => void }) {
  return <section className="panel health-panel" aria-labelledby="measurement-history-heading">
    <h2 id="measurement-history-heading"><CalendarDays size={21} aria-hidden="true" /> Последние замеры</h2>
    {rows.length ? <ul className="measurement-history">{rows.map((row) => {
      if (!row.day) return null;
      const day = row.day;
      const values: ReactNode[] = [];
      for (const { key, label, unit } of metrics) {
        const value = row[key];
        if (value !== null) values.push(<span key={key}>{label} {number.format(value)} {unit}</span>);
      }
      return <li key={day}>
        <button type="button" className="entry measurement-history-link" onClick={() => onDay(day)}>
          <time dateTime={day}>{readable(day)}</time><span>{values}</span><ArrowRight size={17} aria-hidden="true" />
        </button>
      </li>;
    })}</ul> : <p className="subtle">Записей пока нет.</p>}
  </section>;
}
