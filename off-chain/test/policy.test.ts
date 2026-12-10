/**
 * The off-chain policy mirror must agree with the on-chain rules. These cases
 * mirror the Aiken tests in `on-chain/lib/capflow/budget.test.ak` so a drift
 * between the two shows up here.
 */
import { describe, expect, it } from "vitest";

import {
  adaPeriodEnd,
  type CapflowConfig,
  checkPayment,
  nextAdaState,
  nextBudgetState,
  type WalletView,
} from "../src/index.js";

const WINDOW = 1_000;

const cfg = {
  networkId: 0,
  owner: "01".repeat(28),
  agent: "a1".repeat(28),
  settingsSeed: { txHash: "00".repeat(32), outputIndex: 0 },
  walletSeed: { txHash: "00".repeat(32), outputIndex: 1 },
  applyDelayMs: 60_000,
  stablecoin: { policy: "cc".repeat(28), name: "5553444d" },
  budget: { windowMs: WINDOW, cap: 100 },
  escalation: { threshold: 50, owners: ["01".repeat(28)] },
  payees: ["addr_test1payee"],
  ada: { intervalMs: 3_600_000, maxSpend: 10_000_000 },
} satisfies CapflowConfig;

function view(over: Partial<WalletView> = {}): WalletView {
  return {
    utxo: {} as WalletView["utxo"],
    stablecoin: 1_000n,
    lovelace: 20_000_000n,
    budget: { windowStart: 5_500, spent: 40 },
    ada: { period: 0, accSpend: 0 },
    frozen: false,
    ...over,
  };
}

const inWindow = { lower: 5_600, upper: 5_700 };

describe("nextBudgetState mirrors budget_window", () => {
  it("opens a window at the upper bound", () => {
    expect(nextBudgetState({ windowStart: 0, spent: 0 }, 5_000, 5_500, 40, WINDOW)).toEqual({
      windowStart: 5_500,
      spent: 40,
    });
  });
  it("accumulates inside the window", () => {
    expect(nextBudgetState({ windowStart: 5_500, spent: 40 }, 5_600, 5_700, 30, WINDOW)).toEqual({
      windowStart: 5_500,
      spent: 70,
    });
  });
  it("does not reset on a lower bound inside the window (backdating)", () => {
    expect(nextBudgetState({ windowStart: 20_000, spent: 100 }, 20_500, 21_000, 50, WINDOW).windowStart).toBe(
      20_000,
    );
  });
  it("resets once the lower bound is a full window past the start", () => {
    expect(nextBudgetState({ windowStart: 5_500, spent: 100 }, 6_500, 6_600, 90, WINDOW)).toEqual({
      windowStart: 6_600,
      spent: 90,
    });
  });
});

describe("ADA period mirrors lovelace_spending_period_limit", () => {
  it("uses [start, end) periods anchored at multiples of the interval", () => {
    expect(adaPeriodEnd(1_999, 1_000)).toBe(2_000);
    expect(adaPeriodEnd(2_000, 1_000)).toBe(3_000);
  });
  it("accumulates within a period and restarts in the next", () => {
    expect(nextAdaState({ period: 2_000, accSpend: 5 }, 1_500, 3, 1_000)).toEqual({ period: 2_000, accSpend: 8 });
    expect(nextAdaState({ period: 2_000, accSpend: 5 }, 2_000, 3, 1_000)).toEqual({ period: 3_000, accSpend: 3 });
  });
});

describe("checkPayment", () => {
  const pay = (amount: number, extra: Partial<Parameters<typeof checkPayment>[2]> = {}, v = view()) =>
    checkPayment(cfg, v, { to: "addr_test1payee", amount, ...extra }, inWindow, 3_000_000);

  it("allows a small payment to an allow-listed payee", () => {
    const d = pay(30);
    expect(d.denied).toBe(false);
    if (!d.denied) expect(d.nextBudget).toEqual({ windowStart: 5_500, spent: 70 });
  });
  it("denies a frozen wallet first", () => {
    expect(pay(1, {}, view({ frozen: true }))).toMatchObject({ denied: true, rule: "deny_all" });
  });
  it("denies a payee that is not allow-listed", () => {
    expect(pay(1, { to: "addr_test1attacker" })).toMatchObject({
      denied: true,
      rule: "full_recipient_allow_list",
    });
  });
  it("denies a payment above the threshold without the owner", () => {
    expect(pay(51)).toMatchObject({ denied: true, rule: "escalation" });
  });
  it("allows the same payment when the owner co-signs", () => {
    expect(pay(51, { ownerSigns: true }).denied).toBe(false);
  });
  it("denies a payment that would exceed the window cap", () => {
    expect(pay(61, { ownerSigns: true })).toMatchObject({ denied: true, rule: "budget_window" });
  });
  it("allows exactly the cap", () => {
    expect(pay(60, { ownerSigns: true }).denied).toBe(false);
  });
  it("denies more than the wallet holds", () => {
    expect(pay(10, {}, view({ stablecoin: 5n }))).toMatchObject({ denied: true, rule: "balance" });
  });
  it("denies non-integer or non-positive amounts", () => {
    expect(pay(0)).toMatchObject({ denied: true });
    expect(pay(1.5)).toMatchObject({ denied: true });
  });
  it("denies when the ADA allowance for the period is used up", () => {
    const v = view({ ada: { period: adaPeriodEnd(5_600, cfg.ada.intervalMs), accSpend: 9_000_000 } });
    expect(pay(10, {}, v)).toMatchObject({ denied: true, rule: "lovelace_spending_period_limit" });
  });
});
