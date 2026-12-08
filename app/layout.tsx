import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const manrope = Inter({
  variable: "--font-manrope",
  subsets: ["latin"],
});

const jakarta = Inter({
  variable: "--font-jakarta",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Medby Pharmacy & Medicine Delivery",
  description: "A trusted multitenant marketplace for pharmacy management, medicine ordering and local delivery.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/medby-favicon.ico",
    apple: "/medby-app-icon.png",
  },
  other: {
    "codex-preview": "development",
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className={`${manrope.variable} ${jakarta.variable}`}>{children}</body>
    </html>
  );
}
