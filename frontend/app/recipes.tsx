"use client";

import { ExternalLink, Plus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { EstimateBreakdown } from "./estimate-breakdown";
import { api, macros, message, number, type Estimate, type EstimateItem, type Nutrition, type Portion } from "./model";

type Recipe = Portion & { id: number; ingredients: string; method: string; source: string; servings: number; hasNutrition: boolean };
const labels = { kcal: "Калории, ккал", protein: "Белки, г", fat: "Жиры, г", carbs: "Углеводы, г" };
const limits = { kcal: 10000, protein: 1000, fat: 1000, carbs: 2000 };
const keys = ["kcal", "protein", "fat", "carbs"] as const;
const draftNutrition = (recipe?: Recipe) => Object.fromEntries(keys.map((key) => [key, recipe?.hasNutrition ? String(recipe[key]) : ""])) as Record<keyof Nutrition, string>;

function serving(recipe: Recipe, servings: number): Partial<Portion> {
  const factor = servings / recipe.servings;
  const own = { name: recipe.name, grams: Math.round(recipe.grams * factor * 10) / 10 };
  if (!recipe.hasNutrition) return own;
  return { ...own, kcal: Math.round(recipe.kcal * factor), protein: Math.round(recipe.protein * factor * 10) / 10,
    fat: Math.round(recipe.fat * factor * 10) / 10, carbs: Math.round(recipe.carbs * factor * 10) / 10 };
}

export function Recipes({ ai, onPlan }: { ai: boolean; onPlan: (portion: Partial<Portion>) => void }) {
  const [recipes, setRecipes] = useState<Recipe[]>();
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState<Recipe | null>();
  const [query, setQuery] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    api<Recipe[]>("recipes", { signal: controller.signal }).then(setRecipes).catch((error) => {
      if (!controller.signal.aborted) setLoadError(message(error));
    });
    return () => controller.abort();
  }, [retry]);

  return <section className="recipe-layout" aria-labelledby="recipes-title">
    <div className="page-heading"><h1 id="recipes-title">Рецепты</h1>
      <button className="primary" type="button" disabled={!recipes || editing !== undefined} onClick={() => setEditing(null)}><Plus size={19} aria-hidden="true" /> Новый рецепт</button>
    </div>
    <form className="panel inline-fields" action="https://www.google.com/search" method="get" target="_blank" rel="noreferrer">
      <label>Поиск рецептов в интернете<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Например, сырники без сахара" required maxLength={160} /></label>
      <input type="hidden" name="q" value={query.trim() + " рецепт ингредиенты"} />
      <button className="secondary" disabled={!query.trim()}><ExternalLink size={16} aria-hidden="true" /> Искать в Google</button>
    </form>
    {editing !== undefined && <RecipeForm key={editing?.id ?? "new"} recipe={editing ?? undefined} ai={ai}
      onClose={() => setEditing(undefined)} onSave={(recipe) => {
        setRecipes((old) => old?.some(({id}) => id === recipe.id) ? old.map((item) => item.id === recipe.id ? recipe : item) : [recipe, ...(old ?? [])]);
        setEditing(undefined);
      }} onRemove={(id) => { setRecipes((old) => old?.filter((item) => item.id !== id)); setEditing(undefined); }} />}
    {loadError ? <div className="panel"><p className="error" role="alert">{loadError}</p><button className="secondary" onClick={() => { setLoadError(""); setRetry(retry + 1); }}>Повторить</button></div>
      : !recipes ? <p className="panel" role="status">Загружаем рецепты…</p>
      : recipes.length === 0 && editing === undefined ? <p className="panel">Сохраните свой рецепт или найдите блюдо и перенесите ингредиенты, шаги и ссылку сюда.</p> : null}
    {recipes?.map((recipe) => <RecipeCard key={recipe.id} recipe={recipe} onEdit={() => { setEditing(recipe); document.getElementById("recipes-title")?.scrollIntoView(); }} onPlan={onPlan} editing={editing !== undefined} />)}
  </section>;
}

function RecipeCard({ recipe, onEdit, onPlan, editing }: {
  recipe: Recipe; onEdit: () => void; onPlan: (portion: Partial<Portion>) => void; editing: boolean;
}) {
  const [amount, setAmount] = useState("1");
  const portion = serving(recipe, 1);
  return <article className="panel recipe-card">
    <h2>{recipe.name}</h2>
    <p className="field-note">{number.format(recipe.servings)} порц. в рецепте{recipe.hasNutrition && ` · на порцию ${number.format(portion.kcal!)} ккал · ` + macros.map(({key, short}) => short + " " + number.format(portion[key]!)).join(" · ")}</p>
    <details><summary>Ингредиенты и приготовление</summary>
      <p className="recipe-text">{recipe.ingredients}</p>
      {recipe.method && <p className="recipe-text">{recipe.method}</p>}
    </details>
    {recipe.source && <a href={recipe.source} target="_blank" rel="noreferrer">Источник рецепта</a>}
    <form className="inline-fields" onSubmit={(event) => { event.preventDefault(); onPlan(serving(recipe, Number(amount))); }}>
      <label>Порций в план<input type="number" min="0.1" max="100" step="0.1" value={amount} onChange={(event) => setAmount(event.target.value)} required /></label>
      <button className="primary" disabled={editing}>Добавить в план</button>
      <button type="button" className="secondary" onClick={onEdit} disabled={editing}>Изменить рецепт</button>
    </form>
  </article>;
}

function RecipeForm({ recipe, ai, onClose, onSave, onRemove }: {
  recipe?: Recipe; ai: boolean; onClose: () => void; onSave: (recipe: Recipe) => void; onRemove: (id: number) => void;
}) {
  const [name, setName] = useState(recipe?.name ?? "");
  const [ingredients, setIngredients] = useState(recipe?.ingredients ?? "");
  const [method, setMethod] = useState(recipe?.method ?? "");
  const [source, setSource] = useState(recipe?.source ?? "");
  const [servings, setServings] = useState(String(recipe?.servings ?? 1));
  const [grams, setGrams] = useState(recipe?.grams ? String(recipe.grams) : "");
  const [values, setValues] = useState(() => draftNutrition(recipe));
  const [busy, setBusy] = useState<"save" | "estimate" | "delete">();
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [items, setItems] = useState<EstimateItem[]>([]);
  const hasNutrition = keys.some((key) => values[key] !== "");

  async function estimate() {
    setBusy("estimate"); setError(""); setNote(""); setItems([]);
    try {
      const description = `${name}\n${ingredients}${grams ? `\nВес всего готового блюда ${grams} г.` : ""}`;
      const result = await api<Estimate>("estimate", { method: "POST", body: { description, recipe: true } });
      setValues({ kcal: String(result.kcal), protein: String(result.protein), fat: String(result.fat), carbs: String(result.carbs) });
      setNote(result.note);
      setItems(result.items ?? []);
    } catch (error) { setError(message(error)); }
    finally { setBusy(undefined); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy("save"); setError("");
    try {
      const result = await api<Recipe>(recipe ? `recipes/${recipe.id}` : "recipes", { method: recipe ? "PUT" : "POST", body: {
        name, ingredients, method, source, servings: Number(servings), grams: Number(grams), hasNutrition,
        kcal: Number(values.kcal), protein: Number(values.protein), fat: Number(values.fat), carbs: Number(values.carbs),
      } });
      onSave(result);
    } catch (error) { setError(message(error)); setBusy(undefined); }
  }

  async function remove() {
    if (!recipe || !window.confirm(`Удалить рецепт «${recipe.name}»?`)) return;
    setBusy("delete"); setError("");
    try { await api(`recipes/${recipe.id}`, { method: "DELETE" }); onRemove(recipe.id); }
    catch (error) { setError(message(error)); setBusy(undefined); }
  }

  return <form className="panel recipe-card" onSubmit={save}>
    <h2>{recipe ? "Редактировать рецепт" : "Новый рецепт"}</h2>
    <fieldset disabled={!!busy}>
      <label>Название<input value={name} onChange={(event) => setName(event.target.value)} maxLength={160} required /></label>
      <label>Ингредиенты и количество<textarea rows={4} value={ingredients} onChange={(event) => setIngredients(event.target.value)} maxLength={3000} required /></label>
      <label>Приготовление<textarea rows={3} value={method} onChange={(event) => setMethod(event.target.value)} maxLength={5000} /></label>
      <label>Ссылка на источник<input type="url" value={source} onChange={(event) => setSource(event.target.value)} maxLength={1000} placeholder="https://…" /></label>
      <div className="inline-fields">
        <label>Количество порций<input type="number" min="1" max="100" step="1" value={servings} onChange={(event) => setServings(event.target.value)} required /></label>
        <label>Вес всего готового блюда, г<input type="number" min="0" max="10000" step="0.1" value={grams} onChange={(event) => setGrams(event.target.value)} /></label>
      </div>
    </fieldset>
    <fieldset disabled={!!busy}>
      <legend>КБЖУ всего рецепта</legend>
      <p className="field-note">Можно сохранить рецепт без КБЖУ и заполнить их при добавлении блюда в план.</p>
      <div className="numeric-fields">{keys.map((key) => <label key={key}>{labels[key]}
        <input type="number" min="0" max={limits[key]} step={key === "kcal" ? "1" : "0.1"} value={values[key]} required={hasNutrition}
          onChange={(event) => setValues({ ...values, [key]: event.target.value })} />
      </label>)}</div>
      {ai && <button className="secondary" type="button" disabled={!ingredients.trim()} onClick={estimate}>{busy === "estimate" ? "Считаем КБЖУ…" : "Оценить по ингредиентам в DeepSeek"}</button>}
      {note && <p className="field-note" role="status">{note}</p>}
      <EstimateBreakdown items={items} />
    </fieldset>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="editor-actions">
      <button className="primary" disabled={!!busy}>{busy === "save" ? "Сохраняем…" : "Сохранить рецепт"}</button>
      <button className="secondary" type="button" onClick={onClose} disabled={!!busy}>Отмена</button>
      {recipe && <button className="danger" type="button" onClick={remove} disabled={!!busy}>{busy === "delete" ? "Удаляем…" : "Удалить"}</button>}
    </div>
  </form>;
}
