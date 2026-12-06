import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Как жизнь?",
    short_name: "Как жизнь?",
    description: "Дела, заметки, тренировки и питание",
    lang: "ru",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f8efdc",
    theme_color: "#f8efdc",
    icons: [
      { src: "/icons/calendar-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/calendar-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/calendar-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
