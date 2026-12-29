import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { instance } from "@/instance.config";
import { siteUrl } from "@/lib/site-url";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  // Absolute links in shared previews (set SITE_URL before a production build).
  metadataBase: new URL(siteUrl()),
  openGraph: { type: "website", siteName: instance.name, title: instance.title, description: instance.description },
  title: { default: instance.title, template: `%s · ${instance.name}` },
  description: instance.description,
};

export const viewport: Viewport = {
  themeColor: "#f4f3ef",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // The portal's frame marks <html data-js> before React starts (Frame.tsx), so the attribute differs from the server's by design.
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <body className="min-h-svh bg-porcelain font-sans text-obsidian antialiased">{children}</body>
    </html>
  );
}
