"use client";
/** Wallets created in this browser, plus the deployment the server ships. */
import type { WalletRecord } from "./flows";

const KEY = "capflow.wallets.v1";

export function loadLocal(): WalletRecord[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as WalletRecord[];
  } catch {
    return [];
  }
}

export function saveLocal(record: WalletRecord): void {
  try {
    const all = loadLocal().filter((r) => r.config.walletSeed.txHash !== record.config.walletSeed.txHash || r.config.walletSeed.outputIndex !== record.config.walletSeed.outputIndex);
    localStorage.setItem(KEY, JSON.stringify([record, ...all]));
  } catch {
    // Storage blocked: the wallet still exists on-chain; download its record instead.
  }
}

export interface AppConfig {
  network: "devnet" | "preprod";
  explorer: string | null;
  deployment: (WalletRecord & { stablecoin?: { ticker: string } }) | null;
}

export async function fetchConfig(): Promise<AppConfig> {
  return (await fetch("/api/config")).json();
}

/** Every wallet the app can show: the shipped demo first, then local ones. */
export function allWallets(cfg: AppConfig | null): WalletRecord[] {
  const local = typeof window === "undefined" ? [] : loadLocal().filter((r) => r.network === cfg?.network);
  const shipped = cfg?.deployment?.config
    ? [{ ...cfg.deployment, label: "Demo wallet", network: cfg.network, ticker: cfg.deployment.stablecoin?.ticker ?? "tUSDM" }]
    : [];
  return [...shipped, ...local];
}

export function walletId(r: WalletRecord): string {
  return `${r.config.walletSeed.txHash}#${r.config.walletSeed.outputIndex}`;
}
