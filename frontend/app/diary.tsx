"use client";

import { Activity, Menu, X, BookOpen, CalendarDays, ChartNoAxesColumn, ClipboardList, Dumbbell, ChevronLeft, ChevronRight, CirclePlus, Coffee, Cookie, Moon, Plus, MessageCircle, Sparkles, UserRound, Sun, UsersRound, Utensils } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Health } from "./health";
import { HealthAnalysis } from "./health-analysis";
import { Assistant } from "./assistant";
import { Chats, useChatUnread } from "./chats";
import { Brand } from "./auth";
import { FoodTable } from "./food-table";
import { MealEditor, type Editor } from "./meal-editor";
import { Settings, Weekly } from "./panels";
import { Recipes } from "./recipes";
import { MealPlan } from "./meal-plan";
import { Tracker } from "./tracker";
import { api, dateKey, empty, kinds, localDate, macros, message, monday, number, query, readable, RequestError, shift, sum, timeFormat, weekday, type Kind, type Meal, type Nutrition, type User } from "./model";

const icons = { breakfast: Coffee, lunch: Sun, dinner: Moon, snack: Cookie };
const foodPages = [
  { id: "diary", label: "Дневник", icon: BookOpen },
  { id: "week", label: "Неделя", icon: ChartNoAxesColumn },
  { id: "recipes", label: "Рецепты", icon: Utensils },
  { id: "table", label: "Таблица", icon: UsersRound },
] as const;
const pages = [
  { id: "today", label: "Сегодня", icon: CalendarDays },
  { id: "plans", label: "Планы", icon: ClipboardList },
  { id: "workouts", label: "Тренировки", icon: Dumbbell },
  { id: "diary", label: "Еда", icon: Utensils },
  { id: "chats", label: "Чаты", icon: MessageCircle },
] as const;
type Page = typeof pages[number]["id"] | typeof foodPages[number]["id"] | "assistant" | "settings" | "health" | "analysis";
const dayNames = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

export function Diary({ user }: { user: User }) {
  const [location, setLocation] = useState<{ page: Page; target: string }>({ page: "today", target: "" });
  const { page, target } = location;
  const { unread, refreshUnread } = useChatUnread();
  const [today, setToday] = useState("");
  const [date, setDate] = useState("");
  const [targets, setTargets] = useState(user.goals);
  const [reload, setReload] = useState(0);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [notice, setNotice] = useState("");
  const directory = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const scrolling = useRef<HTMLElement>(null);

  useEffect(() => {
    const initialDay = dateKey(new Date());
    setToday(initialDay);
    setDate(initialDay);
    const refreshDay = () => setToday(dateKey(new Date()));
    const timer = window.setInterval(refreshDay, 30_000);
    window.addEventListener("focus", refreshDay);
    function followHash() {
      const [current, ...rest] = window.location.hash.slice(1).split("/");
      const item = [...pages, ...foodPages].find(({ id }) => id === current);
      const page = current === "settings" || current === "assistant" || current === "health" || current === "analysis" ? current : item?.id ?? "today";
      setLocation({ page, target: rest.join("/") });
      if (page !== "diary" && page !== "today") setNotice("");
    }
    followHash();
    const onHashChange = () => { directory.current?.close(); followHash(); scrolling.current?.scrollTo(0, 0); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", onHashChange);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      window.removeEventListener("focus", refreshDay);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const viewport = window.visualViewport;
    const element = frame.current;
    if (!viewport || !element) return;
    let animation = 0;
    function resize() {
      cancelAnimationFrame(animation);
      animation = requestAnimationFrame(() => {
        if (!element || !viewport) return;
        const editing = document.activeElement?.matches("textarea, [contenteditable='true'], input:not([type='checkbox']):not([type='radio']):not([type='file'])");
        const keyboard = editing && viewport.scale === 1 && window.innerHeight - viewport.height > 125;
        if (keyboard) {
          element.dataset.keyboard = "true";
          element.style.setProperty("--app-visual-height", Math.floor(viewport.height) + "px");
        } else {
          delete element.dataset.keyboard;
          element.style.removeProperty("--app-visual-height");
        }
      });
    }
    viewport.addEventListener("resize", resize);
    document.addEventListener("focusin", resize);
    document.addEventListener("focusout", resize);
    return () => {
      cancelAnimationFrame(animation);
      viewport.removeEventListener("resize", resize);
      document.removeEventListener("focusin", resize);
      document.removeEventListener("focusout", resize);
    };
  }, []);

  function saved(nextDate: string, text: string) {
    setEditor(null);
    setDate(nextDate);
    setNotice(text);
    setReload((value) => value + 1);
    if (page === "recipes") window.location.hash = "diary";
  }

  const food = foodPages.some(({ id }) => id === page);
  function navigation(variant: "desktop" | "mobile") {
    return <nav className={"site-nav site-nav--" + variant} aria-label="Основные разделы">
      {pages.map(({id, icon: Icon, label}) => <a key={id} href={"#" + id} aria-current={(page === id || (id === "diary" && food)) ? "page" : undefined}
        onClick={() => { if (id === "diary" && page === "today") setDate(today); }}>
        <Icon size={19} aria-hidden="true" /><span>{label}</span>
        {id === "chats" && unread > 0 && <span className="nav-unread"><span className="sr-only">Непрочитанных: </span>{unread > 99 ? "99+" : unread}</span>}
      </a>)}
    </nav>;
  }

  return <div className="app-frame" ref={frame}>
    <a className="skip" href="#content" onClick={(event) => {
      event.preventDefault();
      const target = document.getElementById("content");
      target?.focus();
      target?.scrollIntoView();
    }}>Перейти к содержимому</a>
    <header className="site-header">
      <div className="shell header-layout">
        <a className="brand-home" href="#today" aria-label="Как жизнь? · Сегодня"><Brand /></a>
        {navigation("desktop")}
        <div className="header-actions">
          <a className="header-assistant secondary" href="#assistant/health" aria-current={page === "assistant" ? "page" : undefined} aria-label="Ассистент">
            <Sparkles size={19} aria-hidden="true" /><span>Ассистент</span>
          </a>
          <button type="button" className="icon-button directory-trigger" aria-haspopup="dialog" aria-label="Все разделы" title="Все разделы" onClick={() => directory.current?.showModal()}><Menu size={21} aria-hidden="true" /></button>
          <a className="icon-button" href="#settings" aria-current={page === "settings" ? "page" : undefined} aria-label="Профиль" title="Профиль">
            <UserRound size={20} aria-hidden="true" />
          </a>
        </div>
      </div>
    </header>
    <dialog className="editor directory" ref={directory} aria-labelledby="directory-title">
      <div className="editor-header"><h2 id="directory-title">Все разделы</h2><button className="icon-button" type="button" aria-label="Закрыть меню" onClick={() => directory.current?.close()}><X size={20} /></button></div>
      <nav className="directory-groups" aria-label="Все разделы">
        {[
          {title:"Мой день", links:[pages[0],pages[1],pages[2],{id:"health",label:"Дневник здоровья",icon:Activity}]},
          {title:"Питание", links:foodPages},
          {title:"Помощь и общение", links:[{id:"analysis",label:"Анализы",icon:ChartNoAxesColumn},{id:"assistant",label:"Ассистент",icon:Sparkles},pages[4],{id:"settings",label:"Профиль",icon:UserRound}]}
        ].map(({title,links}) => <section key={title}><h3>{title}</h3><div>{links.map(({id,label,icon:Icon}) =>
          <a key={id} href={"#"+id} aria-current={page === id ? "page" : undefined} onClick={() => directory.current?.close()}><Icon size={18} aria-hidden="true" />{label}</a>)}</div></section>)}
      </nav>
    </dialog>
    <main className="app-content" id="content" tabIndex={-1} ref={scrolling}>
      <div className="shell main">
      {food && <nav className="food-nav" aria-label="Питание">{foodPages.map(({ id, label, icon: Icon }) =>
        <a key={id} href={"#" + id} aria-current={page === id ? "page" : undefined}><Icon size={17} aria-hidden="true" />{label}</a>)}</nav>}
      {notice && <p className="notice" role="status">{notice}</p>}
      {date === "" ? <p role="status">Открываем ежедневник…</p> :
        page === "today" ? <Tracker key="today" section="today" today={today} food={{ goals: targets, reload,
          onMeal: (meal) => { setDate(today); setEditor(meal ? { meal } : {}); },
          onDiary: () => setDate(today),
        }} /> :
        page === "plans" || page === "workouts" ? <Tracker key={page + "/" + target} section={page} today={today} openHistory={page === "workouts" && target === "history"} /> :
        page === "diary" ? <DayView date={date} today={today} goals={targets} reload={reload} onDate={setDate} onEditor={setEditor} onEaten={() => saved(date, "Блюдо перенесено в дневник.")} /> :
        page === "week" ? <Weekly initialDate={date} goals={targets} ai={user.ai} /> :
        page === "recipes" ? <Recipes ai={user.ai} onPortion={(recipe, planned) => { setDate(dateKey(new Date())); setEditor({ recipe, planned }); }} /> :
        page === "table" ? <FoodTable initialDate={date} threadTarget={target} /> :
        page === "chats" ? <Chats peerID={target} onUnreadChange={refreshUnread} /> :
        page === "assistant" ? <Assistant key={target} today={today} ai={user.ai}
          initialMode={target === "workout" || target === "day" || target === "food" ? target : "health"} /> :
        page === "health" ? <Health today={today} target={target} /> :
        page === "analysis" ? <HealthAnalysis today={today} ai={user.ai} target={target} /> :
        <Settings user={{ ...user, goals: targets }} onGoals={setTargets} />}
      </div>
    </main>
    {navigation("mobile")}
    {editor && <MealEditor entry={editor} date={date} ai={user.ai} onClose={() => setEditor(null)} onSaved={saved} />}
  </div>;
}

function DayView({date, today, goals, reload, onDate, onEditor, onEaten}: {
  date: string; today: string; goals: Nutrition; reload: number;
  onDate: (date: string) => void; onEditor: (entry: Editor) => void;
  onEaten: () => void;
}) {
  const [data, setData] = useState<{ date: string; reload: number; meals: Meal[]; error: string }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<Meal[]>("meals?" + query(date), { signal: controller.signal }).then((meals) => {
      if (!controller.signal.aborted) setData({ date, reload, meals, error: "" });
    }).catch((error) => {
      if (controller.signal.aborted) return;
      if (error instanceof RequestError && error.status === 401) { window.location.replace("/"); return; }
      setData({ date, reload, meals: [], error: message(error) });
    });
    return () => controller.abort();
  }, [date, reload, retry]);

  const result = data?.date === date && data.reload === reload ? data : undefined;
  const start = monday(date);
  const dateTitle = date === today ? "Сегодня" : date === shift(today, -1) ? "Вчера" : weekday(date);
  const total = result ? sum(result.meals) : empty;


  return <>
    <div className="page-heading">
      <div><p className="date-line">{readable(date)}<span> / </span>{localDate(date).getFullYear()}</p><h1 className="diary-date-title">{dateTitle}</h1></div>
      <div className="heading-actions">
        <a className="secondary" href="#assistant/food"><Sparkles size={18} aria-hidden="true" />Что поесть?</a>
        <button className="primary" type="button" onClick={() => onEditor({})}><Plus size={20} aria-hidden="true" /> Добавить еду</button>
      </div>
    </div>
    <div className="calendar" aria-label="Дни недели">
      <button className="icon-button" type="button" aria-label="Предыдущий день" disabled={date <= "2000-01-01"} onClick={() => onDate(shift(date, -1))}><ChevronLeft size={20} aria-hidden="true" /></button>
      <div className="week-strip">
        {dayNames.map((day, index) => {
          const key = shift(start, index);
          return <button type="button" className="day-button" key={key} aria-pressed={key === date}
            aria-description={weekday(key) + ", " + readable(key)} aria-current={key === today ? "date" : undefined}
            disabled={key < "2000-01-01" || key > "2100-12-31"} onClick={() => onDate(key)}>
            <span>{day}</span>{" "}<b>{localDate(key).getDate()}</b>
          </button>;
        })}
      </div>
      <button className="icon-button" type="button" aria-label="Следующий день" disabled={date >= "2100-12-31"} onClick={() => onDate(shift(date, 1))}><ChevronRight size={20} aria-hidden="true" /></button>
      <label className="date-picker"><span className="sr-only">Перейти к дате</span><input type="date" min="2000-01-01" max="2100-12-31" value={date}
        onChange={(event) => { if (event.currentTarget.validity.valid && event.currentTarget.value) onDate(event.currentTarget.value); }} /></label>
    </div>
    {!result && <p className="panel" role="status">Загружаем записи…</p>}
    {result?.error && <div className="panel"><p className="error" role="alert">{result.error}</p><button className="secondary" type="button" onClick={() => { setData(undefined); setRetry(retry + 1); }}>Повторить</button></div>}
    {result && !result.error && <div className="day-layout">
      <Energy total={total} goals={goals} />
      <section className="meal-list" aria-labelledby="meals-title">
        <div className="section-heading"><h2 id="meals-title">Приёмы пищи</h2>{result.meals.length === 0 && <span>Записей пока нет</span>}</div>
        {(Object.keys(kinds) as Kind[]).map((kind) => {
          const Icon = icons[kind];
          const meals = result.meals.filter((meal) => meal.kind === kind);
          return <section className="meal-group" key={kind} aria-labelledby={"group-" + kind}>
            <div className="meal-group-head">
              <span className={"meal-icon " + kind}><Icon size={20} aria-hidden="true" /></span>
              <h3 id={"group-" + kind}>{kinds[kind]}</h3>
              <span className="group-total">{meals.length > 0 ? number.format(sum(meals).kcal) + " ккал" : ""}</span>
              <button type="button" className="icon-button" aria-label={"Добавить запись в раздел «" + kinds[kind] + "»"} onClick={() => onEditor({ kind })}><CirclePlus size={21} aria-hidden="true" /></button>
            </div>
            {meals.length > 0 && <ul className="entries">
              {meals.map((meal) => <li key={meal.id}>
                <button className="entry" type="button" onClick={() => onEditor({ meal })}>
                  <span><b>{meal.name}</b><small>{timeFormat.format(new Date(meal.eatenAt))}{meal.grams ? " · " + number.format(meal.grams) + " г" : ""}</small></span>
                  <span><b>{number.format(meal.kcal)} ккал</b><small>{macros.map(({key,short}) => short + " " + number.format(meal[key])).join(" · ")}</small></span>
                </button>
              </li>)}
            </ul>}
          </section>;
        })}
        <MealPlan key={date} date={date} reload={reload} onEditor={onEditor} onEaten={onEaten} />

      </section>
    </div>}
  </>;
}

const overTitles = { protein: "Белки выше цели", fat: "Жирность дня", carbs: "Углеводный перебор" };

function Energy({ total, goals }: { total: Nutrition; goals: Nutrition }) {
  const delta = goals.kcal - total.kcal;
  const over = macros.filter(({key}) => Math.round((total[key] - goals[key]) * 10) > 0);
  return <section className="energy" aria-labelledby="energy-title">
    <h2 id="energy-title">Баланс дня</h2>
    <div className="plate" style={{ "--progress": Math.min(1, total.kcal / goals.kcal) + "turn" } as CSSProperties}>
      <div className="plate-rim"><div>
        <span className="plate-value">{number.format(total.kcal)}</span>
        <span className="plate-goal">из {number.format(goals.kcal)} ккал</span>
      </div></div>
    </div>
    <p className="energy-caption">{delta === 0 ? "Дневная цель достигнута" : delta > 0 ? "До цели " + number.format(delta) + " ккал" : "Сверх цели на " + number.format(-delta) + " ккал"}</p>
    <dl className="macros">
      {macros.map(({key, label}) => <div key={key} className={key}>
        <dt>{label}</dt><dd><strong>{number.format(total[key])}</strong> / {number.format(goals[key])} г
          <span className="macro-track" aria-hidden="true"><span style={{ width: Math.min(100, total[key] / goals[key] * 100) + "%" }} /></span>
        </dd>
      </div>)}
    </dl>
    {over.length > 0 && <ul className="macro-over" aria-label="Превышения дневных целей">
      {over.map(({key,label}) => <li key={key} className={key}>
        <strong>{overTitles[key]}</strong><span>{label} +{number.format(total[key] - goals[key])} г к цели</span>
      </li>)}
    </ul>}
  </section>;
}
