import { NextRequest } from "next/server";

const routes = /^(?:health|login|register|logout|me|goals|(?:meals|recipes)(?:\/[1-9][0-9]*)?|plan(?:\/[1-9][0-9]*(?:\/eat)?)?|products\/(?:[0-9]{8,14}|search)|label|meals\/recent|estimate|week|usage|profile(?:\/avatar)?|avatars\/[1-9][0-9]*|table|coaching|coach|activity(?:\/[1-9][0-9]*)?|tracker(?:\/[1-9][0-9]*)?|push\/(?:key|subscription|preferences)|health-log(?:\/(?:sleep|wellbeing|measurement|defaults|reminder))?|insights|assistant(?:\/(?:apply|memory|profile))?|chats(?:\/(?:unread|[1-9][0-9]*(?:\/read)?))?|comments\/[1-9][0-9]*(?:\/[1-9][0-9]*)?)$/;

async function proxy(request: NextRequest, context: RouteContext<"/api/[...path]">) {
  const { path } = await context.params;
  const endpoint = path.join("/");
  if (!routes.test(endpoint)) {
    return Response.json({ error: "Страница не найдена." }, { status: 404 });
  }

  const headers = new Headers();
  for (const name of ["content-type", "cookie", "origin"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const options: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers,
    cache: "no-store",
    redirect: "error",
    signal: request.signal,
  };
  if (request.body) {
    options.body = request.body;
    options.duplex = "half";
  }

  try {
    const origin = process.env.INTERNAL_API_URL ?? "http://127.0.0.1:8080";
    const response = await fetch(origin + "/api/" + endpoint + request.nextUrl.search, options);
    const outgoing = new Headers({ "Cache-Control": "no-store" });
    for (const name of ["content-type", "set-cookie", "retry-after", "allow"]) {
      const value = response.headers.get(name);
      if (value) outgoing.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers: outgoing });
  } catch {
    return Response.json({ error: "Сервис сейчас недоступен. Попробуйте ещё раз." }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as DELETE };
