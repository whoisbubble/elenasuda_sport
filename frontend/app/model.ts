export const kinds = {
  breakfast: "Завтрак",
  lunch: "Обед",
  dinner: "Ужин",
  snack: "Перекус",
} as const;
export type Kind = keyof typeof kinds;
export type Nutrition = { kcal: number; protein: number; fat: number; carbs: number };
export type Profile = { displayName: string; shareDiary: boolean; avatarUrl: string };
export type FoodTableData = {
  participating: boolean;
  weekStart: string;
  weekEnd: string;
  members: { id: number; name: string; avatarUrl: string; rank: number; days: number; kcal: number; own: boolean; meals: Meal[] }[];
};
export type ActivityNote = { id: number; title: string; body: string; minutes: number; fromDiary: boolean };
export type CoachingProfile = {
  aim: "maintain" | "lose" | "gain" | "performance";
  routine: string; age: number; height: number; weight: number;
  formula: "" | "female" | "male"; activity: "low" | "light" | "moderate" | "high";
};
export type CoachState = {
  attempted: boolean;
  suggestion: { goals: Nutrition; advice: string; fromAi: boolean; receipt: Receipt | null } | null;
};
export type User = { email: string; goals: Nutrition; ai: boolean };
export type Portion = Nutrition & { name: string; grams: number };
export type Meal = Portion & { id: number; kind: Kind; eatenAt: string };
export type Receipt = { input: number; cached: number; output: number; usd: number };
export type Source = { url: string; title: string };
export type EstimateItem = Nutrition & {
  name: string; basis: "100g" | "100ml" | "serving"; quantity: number;
  source: "label" | "manufacturer" | "reference" | "visual";
};
export type Estimate = Portion & { items: EstimateItem[]; note: string; receipt: Receipt; sources: Source[] };
export type Day = Nutrition & { date: string; count: number };
export type Insight = { advice: string; receipt: Receipt };
export type Week = { days: Day[]; insight: Insight | null; hasActivity: boolean };
export type Usage = {
  total: Receipt; today: number; limit: number; unknown: number;
  recent: { id: number; kind: "meal" | "week" | "goal" | "assistant"; at: string; receipt: Receipt | null }[];
};
export const macros = [
  { key: "protein", label: "Белки", short: "Б" },
  { key: "fat", label: "Жиры", short: "Ж" },
  { key: "carbs", label: "Углеводы", short: "У" },
] as const;
export const empty: Nutrition = { kcal: 0, protein: 0, fat: 0, carbs: 0 };

export class RequestError extends Error {
  constructor(message: string, public status: number, public receipt?: Receipt) { super(message); }
}

export async function api<T>(path: string, options?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const response = await fetch("/api/" + path, {
    method: options?.method,
    signal: options?.signal,
    headers: options?.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: options?.body === undefined ? undefined : JSON.stringify(options.body),
    cache: "no-store",
  });
  const result = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) throw new RequestError(result?.error ?? "Сервис сейчас недоступен.", response.status, result?.receipt);
  return result as T;
}

export function message(error: unknown) {
  return error instanceof RequestError ? error.message : "Проверьте соединение и попробуйте ещё раз.";
}

export const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
export const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 4, maximumFractionDigits: 8 });
export const count = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const dateFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });
const weekdayFormat = new Intl.DateTimeFormat("ru-RU", { weekday: "long" });
export const timeFormat = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });

export function dateKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}
export function localDate(key: string) { return new Date(key + "T12:00:00"); }
export function readable(key: string) { return dateFormat.format(localDate(key)); }
export function weekday(key: string) { return weekdayFormat.format(localDate(key)); }
export function shift(key: string, days: number) {
  const date = localDate(key);
  date.setDate(date.getDate() + days);
  return dateKey(date);
}
export function monday(key: string) { return shift(key, -((localDate(key).getDay() + 6) % 7)); }
export function query(date: string) {
  return new URLSearchParams({ date, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }).toString();
}
export function sum(items: readonly Nutrition[]) {
  return items.reduce((total, item) => ({
    kcal: total.kcal + item.kcal, protein: total.protein + item.protein,
    fat: total.fat + item.fat, carbs: total.carbs + item.carbs,
  }), empty);
}
