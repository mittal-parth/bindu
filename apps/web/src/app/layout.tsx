import { themeBootScript } from "@/lib/theme";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
export const metadata: Metadata = { title: "Bindu", description: "Your personal assistant that keeps working." };
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" className="h-full antialiased" suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{ __html: themeBootScript }} /></head>
    <body className="min-h-full">{children}</body>
  </html>;
}
