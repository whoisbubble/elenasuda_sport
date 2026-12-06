"use client";

import { History } from "lucide-react";
import { useEffect, useState } from "react";
import { api, message, number, type Portion } from "./model";

export function RecentMeals({ disabled, onUse }: { disabled: boolean; onUse: (portion: Portion) => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Portion[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api<Portion[]>("meals/recent", { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) { setItems(data); setError(""); }
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(message(failure));
    });
    return () => controller.abort();
  }, [open]);

  return <details className="recent-meals" onToggle={(event) => {
    setOpen(event.currentTarget.open);
  }}>
    <summary><History size={17} aria-hidden="true" /> Недавние блюда</summary>
    {open && !items && !error && <p className="field-note" role="status">Загружаем блюда…</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {items?.length === 0 && <p className="field-note">Здесь появятся блюда из твоего дневника.</p>}
    {!!items?.length && <ul>
      {items.map((item) => <li key={item.name}>
        <button className="entry" type="button" disabled={disabled} onClick={(event) => {
          onUse(item);
          const disclosure = event.currentTarget.closest("details");
          if (disclosure) {
            disclosure.open = false;
            disclosure.querySelector("summary")?.focus();
          }
        }}>
          <span>{item.name}</span><span>{number.format(item.kcal)} ккал{item.grams > 0 ? " · " + number.format(item.grams) + " г" : ""}</span>
        </button>
      </li>)}
    </ul>}
  </details>;
}
