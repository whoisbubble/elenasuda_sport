import type { Metadata, Viewport } from "next";
import "@fontsource-variable/manrope";
import "@fontsource/balsamiq-sans/700.css";
import "./style.css";

export const viewport: Viewport = { themeColor: "#f8efdc", viewportFit: "cover" };

export const metadata: Metadata = {
  title: "Как жизнь?",
  description: "Дела, заметки, тренировки и питание",
  robots: { index: false, follow: false },
};

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ru"><body>{children}</body></html>;
}
