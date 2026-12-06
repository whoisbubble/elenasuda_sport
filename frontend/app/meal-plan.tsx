"use client";

import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import type { Editor } from "./meal-editor";
import { api, kinds, message, number, query, RequestError, timeFormat, type Meal } from "./model";

export function MealPlan({ date, reload, onEditor, onEaten }: {
  date: string; reload: number; onEditor: (entry: Editor) => void; onEaten: () => void;
}) {
  const [items, setItems] = useState<Meal[]>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [moving, setMoving] = useState<number>();

  useEffect(() => {
    const controller = new AbortController();
    api<Meal[]>("plan?" + query(date), { signal: controller.signal }).then(setItems).catch((error) => {
      if (!controller.signal.aborted) setError(message(error));
    });
    return () => controller.abort();
  }, [date, reload, retry]);

  async function eat(id: number) {
    setMoving(id); setError("");
    try {
      await api(`plan/${id}/eat`, { method: "POST" });
      onEaten();
    } catch (error) {
      setError(message(error));
      if (error instanceof RequestError && error.status === 404) setRetry((old) => old + 1);
    } finally { setMoving(undefined); }
  }

  return <section className="panel recipe-card" aria-labelledby="plan-title">
    <div className="section-heading"><h2 id="plan-title">План питания</h2></div>
    {items?.length === 0 && <p className="field-note">На этот день блюд пока нет.</p>}
    {!items && !error && <p role="status">Загружаем план…</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {!items && error && <button className="secondary" type="button" onClick={() => { setError(""); setRetry(retry + 1); }}>Повторить</button>}
    {items && items.length > 0 && <ul className="plan-items">{items.map((item) => <li key={item.id}>
      <button className="entry" type="button" onClick={() => onEditor({ meal: item, planned: true })} disabled={moving !== undefined}>
        <span><b>{item.name}</b><small>{kinds[item.kind]} · {timeFormat.format(new Date(item.eatenAt))}</small></span>
        <span><b>{number.format(item.kcal)} ккал</b></span>
      </button>
      <button className="secondary" type="button" onClick={() => void eat(item.id)} disabled={moving !== undefined} aria-label={`Съедено: ${item.name}`}>{moving === item.id ? "Переносим…" : "Съедено"}</button>
    </li>)}</ul>}
    <div className="editor-actions">
      <button className="secondary" type="button" onClick={() => onEditor({ planned: true })} disabled={moving !== undefined}><Plus size={18} aria-hidden="true" /> Запланировать блюдо</button>
      <a className="secondary" href="#recipes">Выбрать рецепт</a>
    </div>
  </section>;
}
