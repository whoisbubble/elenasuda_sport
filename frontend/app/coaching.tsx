"use client";

import { ScanLine, Target } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Dictation, appendDictation } from "./dictation";
import { api, dollars, macros, message, number, type CoachState, type CoachingProfile, type Nutrition } from "./model";

const aimOptions = { maintain: "Поддерживать вес", lose: "Плавно снижать вес", gain: "Плавно набирать вес", performance: "Поддерживать тренировки" };
const activityOptions = { low: "В основном сижу", light: "Немного хожу или изредка тренируюсь", moderate: "Регулярно тренируюсь или много двигаюсь", high: "Много двигаюсь почти каждый день" };
const measurements = [
  { key: "age", title: "Возраст, лет", min: 18, max: 90, step: 1 },
  { key: "height", title: "Рост, см", min: 120, max: 235, step: 1 },
  { key: "weight", title: "Вес, кг", min: 35, max: 350, step: .1 },
] as const;

export function CoachingSettings({ ai, onUse }: { ai: boolean; onUse: (goals: Nutrition) => void }) {
  const [profile, setProfile] = useState<CoachingProfile>();
  const [draft, setDraft] = useState<CoachingProfile>();
  const [report, setReport] = useState<CoachState>();
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [formError, setFormError] = useState("");
  const [coachError, setCoachError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [version, reload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api<CoachingProfile>("coaching", { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) { setProfile(data); setDraft(data); }
    }).catch((error) => { if (!controller.signal.aborted) setFormError(message(error)); });
    if (ai) {
      api<CoachState>("coach", { signal: controller.signal }).then((data) => {
        if (!controller.signal.aborted) setReport(data);
      }).catch((error) => { if (!controller.signal.aborted) setCoachError(message(error)); });
    }
    return () => controller.abort();
  }, [ai, version]);

  const suggestion = report?.suggestion;
  const changed = JSON.stringify(draft) !== JSON.stringify(profile);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || busy) return;
    setBusy("profile");
    setFormError("");
    setNotice("");
    try {
      const result = await api<CoachingProfile>("coaching", { method:"PUT", body:draft });
      setProfile(result);
      setDraft(result);
      setNotice("Цель и параметры сохранены.");
    } catch (error) { setFormError(message(error)); }
    finally { setBusy(""); }
  }

  async function refreshCoach() {
    setBusy("check");
    setCoachError("");
    try { setReport(await api<CoachState>("coach")); }
    catch (error) { setCoachError(message(error)); }
    finally { setBusy(""); }
  }

  async function ask() {
    setBusy("coach");
    setCoachError("");
    try {
      const result = await api<CoachState>("coach", { method:"POST", body:{confirmed} });
      setReport(result);
    } catch (error) { setCoachError(message(error)); }
    finally { setBusy(""); }
  }

  return <section className="panel coaching-settings" aria-labelledby="coaching-title">
    <h2 id="coaching-title"><Target size={21} aria-hidden="true" /> Цель и активность</h2>
    {!draft && !formError && <p className="subtle" role="status">Загружаем настройки…</p>}
    {!draft && formError && <button className="secondary" type="button" onClick={() => {setFormError("");setCoachError("");reload(version+1);}}>Повторить</button>}
    {draft && <form className="coaching-form" onSubmit={save} autoComplete="off">
      <fieldset disabled={!!busy}>
        <label>Моя цель
          <select name="aim" value={draft.aim} onChange={(event) => setDraft({...draft,aim:event.target.value as CoachingProfile["aim"]})}>
            {Object.entries(aimOptions).map(([key,title]) => <option key={key} value={key}>{title}</option>)}
          </select>
        </label>
        <label>Обычная активность
          <select name="activity-level" value={draft.activity} onChange={(event) => setDraft({...draft,activity:event.target.value as CoachingProfile["activity"]})}>
            {Object.entries(activityOptions).map(([key,title]) => <option key={key} value={key}>{title}</option>)}
          </select>
        </label>
        <label>Как я занимаюсь
          <textarea name="routine" rows={2} maxLength={240} value={draft.routine} onChange={(event) => setDraft({...draft,routine:event.target.value})}
            placeholder="Например, зал по вторникам и прогулки после работы…" />
        </label>
        <Dictation disabled={!!busy} onText={(text) => setDraft((current) => current && {...current,routine:appendDictation(current.routine,text,240)})} />
        <details className="measurements">
          <summary>Параметры для расчёта нормы</summary>
          <div className="numeric-fields">
            {measurements.map(({key,title,min,max,step}) => <label key={key}>{title}
              <input type="number" name={key} inputMode={step === 1 ? "numeric" : "decimal"} value={draft[key] || ""}
                min={min} max={max} step={step} onChange={(event) => setDraft({...draft,[key]:Number(event.target.value)})} />
            </label>)}
          </div>
          <label>Вариант формулы
            <select name="formula" value={draft.formula} onChange={(event) => setDraft({...draft,formula:event.target.value as CoachingProfile["formula"]})}>
              <option value="">Не выбрано</option>
              <option value="female">Женская</option>
              <option value="male">Мужская</option>
            </select>
          </label>
          <p className="field-note">Параметры нужны для приблизительного расчёта. Другие участники их не видят.</p>
        </details>
      </fieldset>
      <button className="primary" type="submit" disabled={!!busy}>{busy === "profile" ? "Сохраняем…" : "Сохранить цель и параметры"}</button>
    </form>}
    {formError && <p className="error" role="alert">{formError}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    <div className="coach-card">
      <h3><ScanLine size={19} aria-hidden="true" /> Ориентир от DeepSeek</h3>
      <p className="subtle">Раз в день по Владивостоку. Расчёт использует вес, рост, возраст и обычную активность. DeepSeek получит цель, уровень активности и рассчитанные КБЖУ.</p>
      {suggestion ? <>
        <dl className="average-values">
          <div><dt>Калории</dt><dd>{number.format(suggestion.goals.kcal)} ккал</dd></div>
          {macros.map(({key,label}) => <div key={key}><dt>{label}</dt><dd>{number.format(suggestion.goals[key])} г</dd></div>)}
        </dl>
        <p className="field-note">По параметрам на момент запроса.</p>
        <p className="advice-text">{suggestion.advice}</p>
        {!suggestion.fromAi && <p className="subtle">Базовый расчёт готов. Пояснение DeepSeek сейчас недоступно.</p>}
        {suggestion.receipt && <p className="bill">{dollars.format(suggestion.receipt.usd)} · {suggestion.receipt.input + suggestion.receipt.output} токенов</p>}
        <button className="secondary" type="button" disabled={!!busy} onClick={() => onUse(suggestion.goals)}>Подставить в дневные цели</button>
      </> : !ai ? <p className="subtle">Для совета подключи ключ DeepSeek.</p> :
        report?.attempted ? <>
          <p className="subtle">Сегодняшний запрос уже использован.</p>
          <button className="secondary" type="button" disabled={!!busy} onClick={refreshCoach}>{busy === "check" ? "Проверяем…" : "Обновить результат"}</button>
        </> :
        report && <div>
          <label className="checkbox">
            <input type="checkbox" checked={confirmed} disabled={!!busy} onChange={(event) => setConfirmed(event.target.checked)} />
            <span>Мне 18 лет или больше. У меня нет беременности, грудного вскармливания или потребности в лечебной диете.</span>
          </label>
          {changed && <p className="field-note">Сначала сохрани настройки.</p>}
          <button className="secondary" type="button" disabled={!confirmed || changed || !profile || !!busy} onClick={ask}>{busy === "coach" ? "Готовим ориентир…" : "Спросить про мою норму"}</button>
        </div>}
      {coachError && <p className="error" role="alert">{coachError}</p>}
      {ai && !report && coachError && <button className="secondary" type="button" disabled={!!busy} onClick={refreshCoach}>Повторить загрузку</button>}
      {ai && !report && !coachError && <p className="subtle" role="status">Проверяем доступность совета…</p>}
      <p className="field-note coach-sources">Источники расчёта и принципов. <a href="https://pubmed.ncbi.nlm.nih.gov/2305711/" target="_blank" rel="noreferrer">Миффлин — Сан Жеор</a>, <a href="https://www.niddk.nih.gov/bwp" target="_blank" rel="noreferrer">NIDDK</a>, <a href="https://www.nal.usda.gov/human-nutrition-and-food-safety/dri-calculator" target="_blank" rel="noreferrer">USDA DRI</a>.</p>
    </div>
  </section>;
}
