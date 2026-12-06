import { macros, number, type EstimateItem } from "./model";

const units = {"100g":"г","100ml":"мл",serving:"порц."};
const sources = {label:"Этикетка или введённые данные",manufacturer:"Производитель",reference:"Справочная оценка",visual:"Оценка по фото"};

export function EstimateBreakdown({ items }: { items: EstimateItem[] }) {
  if (items.length === 0) return null;
  return <details className="estimate-breakdown">
    <summary>Как посчитано</summary>
    <ul>{items.map((item, index) => <li key={index}>
      <strong>{item.name} · {number.format(item.quantity)} {units[item.basis]}</strong>
      <span>{sources[item.source]} · {number.format(item.kcal)} ккал · {macros.map(({key,short}) => short + " " + number.format(item[key])).join(" · ")}</span>
    </li>)}</ul>
  </details>;
}
