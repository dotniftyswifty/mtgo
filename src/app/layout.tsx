import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Commander Table",
  description: "Play real Magic: The Gathering Commander remotely with 2 to 4 players.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
