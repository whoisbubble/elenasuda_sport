import type { Metadata, Viewport } from "next";
import "@fontsource-variable/manrope";
import "./style.css";

export const viewport: Viewport = { themeColor: "#f4f4fa", viewportFit: "cover" };

export const metadata: Metadata = {
  title: "Порция — дневник питания",
  description: "Личный дневник питания",
  robots: { index: false, follow: false },
};

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ru"><body>{children}</body></html>;
}
