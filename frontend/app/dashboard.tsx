"use client";

import { ArrowRight, CalendarDays, Heart, Plus, Sparkles, Utensils, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, empty, kinds, macros, message, number, query, readable, sum, weekday, type Meal, type Nutrition } from "./model";
import { CalendarFriend } from "./tracker-art";

export type DashboardFood = {
  goals: Nutrition;
  reload: number;
  onMeal: (meal?: Meal) => void;
  onDiary: () => void;
};

export function DashboardHeading({ today }: { today: string }) {
  const love = useRef<HTMLDialogElement>(null);
  return <div className="dashboard-heading">
    <div>
      <p className="today-date"><CalendarDays size={17} aria-hidden="true" /><time dateTime={today}>{weekday(today)}, {readable(today)}</time></p>
      <h1>Сегодня</h1>
    </div>
    <div className="dashboard-heading-actions">
      <CalendarFriend />
      <button type="button" className="secondary love-button" onClick={() => love.current?.showModal()}>
        <Heart size={17} aria-hidden="true" /> Люблю
      </button>
    </div>
    <dialog ref={love} className="editor love-dialog" aria-labelledby="love-title">
      <form method="dialog">
        <button type="submit" className="icon-button love-close" aria-label="Закрыть"><X size={20} aria-hidden="true" /></button>
        <span className="today-stamp love-stamp"><Heart size={22} aria-hidden="true" /></span>
        <h2 id="love-title">Люблю</h2>
        <p>Разработчик этого инструмента сильно любит Елену Колосову.</p>
      </form>
    </dialog>
  </div>;
}

export function DashboardNutrition({ today, goals, reload, onMeal, onDiary }: DashboardFood & { today: string }) {
  const [result, setResult] = useState<{ today: string; reload: number; meals?: Meal[]; error?: string }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<Meal[]>("meals?" + query(today), { signal: controller.signal }).then((meals) => {
      if (!controller.signal.aborted) setResult({ today, reload, meals });
    }).catch((failure) => {
      if (!controller.signal.aborted) setResult({ today, reload, error: message(failure) });
    });
    return () => controller.abort();
  }, [today, reload, retry]);

  const current = result?.today === today && result.reload === reload ? result : undefined;
  const meals = current?.meals;
  const total = meals ? sum(meals) : empty;
  const delta = goals.kcal - total.kcal;
  const recent = (meals ?? []).slice().sort((a, b) => Date.parse(b.eatenAt) - Date.parse(a.eatenAt)).slice(0, 2);

  return <section className="dashboard-food" aria-labelledby="dashboard-food-title">
    <div className="dashboard-food-head">
      <span className="today-stamp food"><Utensils size={21} aria-hidden="true" /></span>
      <h2 id="dashboard-food-title">Питание сегодня</h2>
    </div>
    <div className="dashboard-balances">
      <div className="dashboard-energy">
        <span>Калории</span>
        <div className="dashboard-energy-value">
          <strong>{meals ? number.format(total.kcal) : "—"}</strong>
          <span>из {number.format(goals.kcal)} ккал</span>
        </div>
        <progress value={Math.min(total.kcal, goals.kcal)} max={goals.kcal} aria-label="Дневная цель по калориям" />
        {meals && <p>{delta < 0 ? "Выше цели на " + number.format(-delta) + " ккал" :
          delta === 0 ? "Дневная цель достигнута" : "До цели " + number.format(delta) + " ккал"}</p>}
      </div>
      <dl className="dashboard-macros">
        {macros.map(({key, label}) => <div key={key} className={key}>
          <dt>{label}</dt>
          <dd><strong>{meals ? number.format(total[key]) : "—"}</strong><span> / {number.format(goals[key])} г</span>
            <progress value={Math.min(total[key], goals[key])} max={goals[key]} aria-label={"Дневная цель: " + label} />
            {meals && total[key] > goals[key] + 0.05 && <small>Выше на {number.format(total[key] - goals[key])} г</small>}
          </dd>
        </div>)}
      </dl>
    </div>
    <div className="dashboard-food-actions">
      <button type="button" className="primary" onClick={() => onMeal()}><Plus size={19} aria-hidden="true" /> Добавить еду</button>
      <a className="link" href="#diary" onClick={onDiary}>Дневник <ArrowRight size={17} aria-hidden="true" /></a>
      <a className="link" href="#assistant/food"><Sparkles size={17} aria-hidden="true" /> Что поесть?</a>
    </div>
    {!current && <p className="dashboard-food-status" role="status">Загружаем питание…</p>}
    {current?.error && <div className="dashboard-food-status dashboard-food-retry">
      <p role="alert">{current.error}</p>
      <button type="button" className="link" onClick={() => { setResult(undefined); setRetry(retry + 1); }}>Повторить</button>
    </div>}
    {meals?.length === 0 && <p className="dashboard-food-status">За сегодня ещё нет приёмов пищи.</p>}
    {recent.length > 0 && <ul className="dashboard-meals" aria-label="Последние приёмы пищи">
      {recent.map((meal) => <li key={meal.id}>
        <button type="button" onClick={() => onMeal(meal)}>
          <span><small>{kinds[meal.kind]}</small><b>{meal.name}</b></span>
          <strong>{number.format(meal.kcal)} ккал</strong>
        </button>
      </li>)}
    </ul>}
  </section>;
}
