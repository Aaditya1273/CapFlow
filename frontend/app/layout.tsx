import type { Metadata } from "next";
import { Atkinson_Hyperlegible } from "next/font/google";
import type { ReactNode } from "react";

import { Header } from "./header";
import { WalletProvider } from "@/lib/wallet";

import "./globals.css";

const atkinson = Atkinson_Hyperlegible({ subsets: ["latin"], weight: ["400", "700"], variable: "--font-atkinson" });

export const metadata: Metadata = {
  title: "CapFlow",
  description: "Capped, streaming budgets for AI agents, enforced on-chain.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={atkinson.variable}>
      <body className="min-h-screen font-sans antialiased">
        <WalletProvider>
          <Header />
          <main className="mx-auto max-w-[960px] px-4 pb-24 sm:px-6">{children}</main>
        </WalletProvider>
      </body>
    </html>
  );
}
