import "./globals.css";
import type { Metadata } from "next";
import { Bricolage_Grotesque, Geist } from "next/font/google";

// Handoff's web fonts (same as handoff.ai): Geist body, Bricolage display.
const geist = Geist({ subsets: ["latin"], variable: "--font-geist" });
const bricolage = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-bricolage" });

export const metadata: Metadata = {
  title: "Handoff Takeoff Benchmark",
  description: "Read-only leaderboard for the Handoff Takeoff Benchmark — frontier LLMs turning raw blueprints into construction takeoffs.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${bricolage.variable}`}>
      {/* Warm ivory "paper" ground (see src/lib/palette.ts TOKENS.paper). */}
      <body className="bg-[#F4F1EA] text-[#252420]">{children}</body>
    </html>
  );
}
