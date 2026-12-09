import type { Metadata } from "next";
import "./globals.css";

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
      <body>{children}</body>
    </html>
  );
}
