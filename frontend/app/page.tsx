import { cookies } from "next/headers";
import { Auth, Brand } from "./auth";
import { Diary } from "./diary";
import type { User } from "./model";

export default async function Page() {
  const session = (await cookies()).get("portsiya_session")?.value;
  if (!session) return <Auth />;

  try {
    const origin = process.env.INTERNAL_API_URL ?? "http://127.0.0.1:8080";
    const response = await fetch(origin + "/api/me", {
      headers: { Cookie: "portsiya_session=" + session },
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (response.status === 401) return <Auth />;
    if (response.ok) return <Diary user={await response.json() as User} />;
  } catch {
    // The session remains active while the backend is temporarily unreachable.
  }

  return <main className="portal"><section className="auth-card">
    <Brand /><h1>Дневник временно недоступен</h1>
    <a className="primary" href="/">Обновить страницу</a>
  </section></main>;
}
