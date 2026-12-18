import type { ReactNode } from "react";
import "./globals.css";

export const metadata = { title: "API Monitor", description: "Monitor API traffic, latency, errors and raw events." };
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
