import { themeBootScript } from "@/lib/theme";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

const title = "Bindu";
const description = "Fast, open source Grok Bot alternative.";
const preview = {
  url: "/bindu-preview.png",
  width: 1200,
  height: 630,
  type: "image/png",
  alt: "Bindu’s smiling sun with two bot friends above a hand-drawn landscape.",
};

export const metadata: Metadata = {
  // The static homepage is built before Compose supplies the runtime origin.
  metadataBase: new URL(process.env.BINDU_PUBLIC_ORIGIN || "https://bindu.mittalparth.dev"),
  title,
  description,
  icons: { apple: "/bindu-apple.png", icon: { url: "/bindu.svg", type: "image/svg+xml", sizes: "any" } },
  openGraph: { type: "website", siteName: title, title, description, images: [preview] },
  twitter: { card: "summary_large_image", title, description, images: [preview] },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" data-style="doodle" className="h-full antialiased" suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{ __html: themeBootScript }} /></head>
    <body className="min-h-full">{children}</body>
  </html>;
}
