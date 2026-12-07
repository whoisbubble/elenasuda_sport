"use client";

import { ChevronDown, ChevronLeft, ChevronRight, MessageCircle } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { Avatar } from "./profile";
import { CommentThread } from "./comment-thread";
import { api, kinds, macros, message, number, query, readable, shift, timeFormat, type FoodTableData } from "./model";

export function FoodTable({ initialDate, threadTarget }: { initialDate: string; threadTarget?: string | null }) {
  const match = /^(\d+)(?:\/(\d+))?$/.exec(threadTarget ?? "");
  const targetMember = match ? Number(match[1]) : undefined;
  const targetComment = match?.[2];
  const [date, setDate] = useState(initialDate);
  const [data, setData] = useState<FoodTableData>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState<number | undefined>(targetMember);
  useEffect(() => { setExpanded(targetMember); }, [targetMember, targetComment]);

  useEffect(() => {
    const controller = new AbortController();
    api<FoodTableData>("table?" + query(date), { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setData(result);
    }).catch((error) => {
      if (!controller.signal.aborted) setError(message(error));
    });
    return () => controller.abort();
  }, [date, retry]);

  function changeDate(next: string) {
    if (date === next) return;
    setData(undefined);
    setError("");
    setExpanded(undefined);
    setDate(next);
  }

  return <>
    <div className="page-heading">
      <div><p className="date-line">{readable(date)}</p><h1>Таблица хавчика</h1></div>
      {data?.participating !== false && <div className="table-date">
        <button className="icon-button" type="button" aria-label="Предыдущий день таблицы" disabled={date === "2000-01-01"} onClick={() => changeDate(shift(date, -1))}><ChevronLeft size={20} aria-hidden="true" /></button>
        <label><span className="sr-only">День таблицы</span>
          <input type="date" name="table-date" value={date} min="2000-01-01" max="2100-12-31"
            onChange={(event) => { if (event.currentTarget.validity.valid && event.currentTarget.value) changeDate(event.currentTarget.value); }} />
        </label>
        <button className="icon-button" type="button" aria-label="Следующий день таблицы" disabled={date === "2100-12-31"} onClick={() => changeDate(shift(date, 1))}><ChevronRight size={20} aria-hidden="true" /></button>
      </div>}
    </div>
    {!data && !error && <p className="panel" role="status">Загружаем таблицу…</p>}
    {error && <div className="panel"><p className="error" role="alert">{error}</p>
      <button className="secondary" type="button" onClick={() => { setError(""); setRetry(retry + 1); }}>Повторить</button>
    </div>}
    {data && !data.participating && <section className="panel table-empty">
      <h2>Присоединяйся к таблице</h2>
      <p className="subtle">Чтобы увидеть, что ели другие участники, задай имя и открой свой дневник в настройках профиля.</p>
      <a className="primary" href="#settings">Открыть настройки</a>
    </section>}
    {data?.participating && <section className="panel food-table" aria-labelledby="standings-heading">
      <h2 id="standings-heading">Кто ведёт дневник</h2>
      <p className="subtle">{readable(data.weekStart)} – {readable(data.weekEnd)}. Место зависит от числа дней с записями за неделю.</p>
      <p className="subtle">Открой строку участника, чтобы посмотреть блюда и оставить комментарий.</p>
      <table className="standings">
        <caption className="sr-only">Участники и их приёмы пищи за {readable(date)}</caption>
        <thead><tr><th scope="col">Участник</th><th scope="col">Дни недели</th><th scope="col">Ккал за день</th></tr></thead>
        <tbody>
          {data.members.map((member) => <Fragment key={member.id}>
            <tr>
              <th scope="row">
                <button className="member-button" type="button" aria-expanded={expanded === member.id} aria-controls={"food-" + member.id}
                  onClick={() => setExpanded(expanded === member.id ? undefined : member.id)}>
                  <Avatar name={member.name} url={member.avatarUrl} />
                  <span><strong>{member.name}</strong><small>{member.rank ? "Место " + member.rank : "Пока без места"}{member.own ? " · ты" : ""}</small></span>
                  <ChevronDown size={16} aria-hidden="true" />
                </button>
              </th>
              <td><strong>{member.days}</strong><span> / 7</span></td>
              <td><strong>{number.format(member.kcal)}</strong></td>
            </tr>
            <tr className="member-food" id={"food-" + member.id} hidden={expanded !== member.id}>
              <td colSpan={3}>
                {member.meals.length === 0 ? <p className="subtle">За этот день записей нет.</p> : <ul>
                  {member.meals.map((meal) => <li key={meal.id}>
                    <span><strong>{meal.name}</strong><small>{kinds[meal.kind]} · {timeFormat.format(new Date(meal.eatenAt))}{meal.grams ? " · " + number.format(meal.grams) + " г" : ""}</small></span>
                    <span><strong>{number.format(meal.kcal)} ккал</strong><small>{macros.map(({key, short}) => short + " " + number.format(meal[key])).join(" · ")}</small></span>
                  </li>)}
                </ul>}
                {expanded === member.id && <>
                  {!member.own && <a className="secondary table-chat-link" href={"#chats/" + member.id}><MessageCircle size={17} aria-hidden="true" />Написать</a>}
                  <CommentThread memberID={member.id} focusComment={targetMember === member.id ? targetComment : undefined} />
                </>}
              </td>
            </tr>
          </Fragment>)}
        </tbody>
      </table>
    </section>}
  </>;
}
