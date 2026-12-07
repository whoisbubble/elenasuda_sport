"use client";

import { Activity, ArrowLeft, ArrowRight, CalendarCheck, Dumbbell, Moon, Ruler, Sparkles, Utensils } from "lucide-react";
import { useEffect, useState } from "react";
import { api, count, dollars, message, query, readable, RequestError, shift, type Insight, type Receipt } from "./model";
import "./health.css";

const scopes = {
  overall: { label: "Всё вместе", icon: Sparkles, help: "Питание, активность, сон, самочувствие, замеры и планы за выбранный период." },
  food: { label: "Еда", icon: Utensils, help: "Записанные приёмы пищи, калории и БЖУ относительно ваших целей." },
  workout: { label: "Тренировки", icon: Dumbbell, help: "Завершённые тренировки и другая записанная активность." },
  sleep: { label: "Сон", icon: Moon, help: "Длительность и время сна по вашим записям." },
  wellbeing: { label: "Самочувствие", icon: Activity, help: "Для этого разбора DeepSeek получит короткие выдержки из ваших заметок о самочувствии." },
  measurements: { label: "Замеры", icon: Ruler, help: "Записанные значения веса, роста и талии за выбранный период." },
  plans: { label: "Планы", icon: CalendarCheck, help: "Что было запланировано и что удалось выполнить." },
};
type Scope = keyof typeof scopes;
type Period = "week" | "day";
type Analysis = { scope: Scope; period: Period; start: string; end: string; hasData: boolean; insight: Insight | null };

const scopeKeys = Object.keys(scopes) as Scope[];

function AnalysisBill({ receipt }: { receipt: Receipt }) {
  return <p className="bill">{count.format(receipt.input + receipt.output)} токенов · {dollars.format(receipt.usd)}</p>;
}

export function HealthAnalysis({ today, ai, target = "" }: { today: string; ai: boolean; target?: string }) {
  const [requestedScope, requestedDate] = target.split("/");
  const scope = scopeKeys.find((key) => key === requestedScope) ?? "overall";
  const routeDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate ?? "") && requestedDate >= "2000-01-01" && requestedDate <= today ? requestedDate : today;
  const [picked, setPicked] = useState<string>();
  const [period, setPeriod] = useState<Period>("week");
  const [retry, setRetry] = useState(0);
  const day = picked ?? routeDate;
  const path = "insights?" + query(day) + "&scope=" + scope + "&period=" + period;
  const [result, setResult] = useState<{ path: string; data?: Analysis; error?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<Receipt>();
  const current = result?.path === path ? result : undefined;
  const data = current?.data;

  useEffect(() => {
    const controller = new AbortController();
    api<Analysis>(path, { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setResult({ path, data });
    }).catch((issue) => {
      if (!controller.signal.aborted) setResult({ path, error: message(issue) });
    });
    return () => controller.abort();
  }, [path, retry]);

  async function analyze() {
    setBusy(true);
    setError("");
    setReceipt(undefined);
    try {
      const updated = await api<Analysis>(path, { method: "POST" });
      setResult((previous) => previous?.path === path ? { path, data: updated } : previous);
    } catch (issue) {
      setError(message(issue));
      if (issue instanceof RequestError) setReceipt(issue.receipt);
    } finally { setBusy(false); }
  }

  const next = shift(day, period === "week" ? 7 : 1);
  const previous = shift(day, period === "week" ? -7 : -1);
  return <section className="health-analysis" aria-labelledby="insights-title">
    <div className="health-page-head"><div><h1 id="insights-title">Анализы</h1>
      <p className="health-analysis-intro">{scopes[scope].help}</p>
    </div><a className="secondary" href="#assistant/health"><Sparkles size={18} aria-hidden="true" /> Спросить ассистента</a></div>
    <nav className="health-tabs" aria-label="Разделы анализа">
      {scopeKeys.map((key) => {
        const { label, icon: Icon } = scopes[key];
        return <a className="secondary" href={"#analysis/" + key + "/" + day} key={key} aria-current={key === scope ? "page" : undefined}>
          <Icon size={18} aria-hidden="true" />{label}
        </a>;
      })}
    </nav>
    <section className="panel health-panel" aria-label="Период анализа">
      <div className="health-analysis-period" role="group" aria-label="Длительность периода">
        {([{key: "day", label: "День"}, {key: "week", label: "Неделя"}] as const).map(({ key, label }) => <button
          key={key} type="button" className={period === key ? "primary" : "secondary"} aria-pressed={period === key} disabled={busy}
          onClick={() => { setPeriod(key); setError(""); setReceipt(undefined); }}>{label}</button>)}
      </div>
      <div className="health-date" role="group" aria-label="Дата анализа">
        <button className="icon-button" type="button" aria-label="Предыдущий период" disabled={busy || previous < "2000-01-01"}
          onClick={() => { setPicked(previous); setError(""); setReceipt(undefined); }}><ArrowLeft size={18} aria-hidden="true" /></button>
        <label>{period === "week" ? "Дата в выбранной неделе" : "Дата анализа"}
          <input type="date" name="insight-date" min="2000-01-01" max={today} value={day} disabled={busy} onChange={(event) => {
            if (event.currentTarget.validity.valid && event.currentTarget.value) {
              setPicked(event.currentTarget.value); setError(""); setReceipt(undefined);
            }
          }} />
        </label>
        <button className="icon-button" type="button" aria-label="Следующий период" disabled={busy || day >= today}
          onClick={() => { setPicked(next > today ? today : next); setError(""); setReceipt(undefined); }}><ArrowRight size={18} aria-hidden="true" /></button>
      </div>
    </section>
    <section className="panel health-panel" aria-labelledby="insight-result-title">
      <h2 id="insight-result-title">{scopes[scope].label}</h2>
      {data && <p className="health-analysis-range">
        <time dateTime={data.start}>{readable(data.start)}</time>
        {data.end !== data.start && <> — <time dateTime={data.end}>{readable(data.end)}</time></>}
      </p>}
      {!current && <p role="status">Загружаем данные…</p>}
      {current?.error && <><p className="error" role="alert">{current.error}</p>
        <button className="secondary" type="button" onClick={() => { setResult(undefined); setRetry((value) => value + 1); }}>Повторить</button>
      </>}
      {data && (data.insight ? <>
        <AnalysisBill receipt={data.insight.receipt} />
        <p className="health-analysis-answer">{data.insight.advice}</p>
      </> : !data.hasData ? <p className="subtle">За этот период пока нет записей для анализа.</p> : ai ?
        <button className="primary" type="button" disabled={busy} onClick={() => void analyze()}><Sparkles size={18} aria-hidden="true" />
          {busy ? "DeepSeek анализирует…" : "Получить анализ"}
        </button> : <p className="subtle">DeepSeek ещё не подключён.</p>)}
      {error && <div role="alert" className="error"><p>{error}</p>{receipt && <AnalysisBill receipt={receipt} />}</div>}
    </section>
  </section>;
}
