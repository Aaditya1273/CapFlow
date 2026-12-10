/**
 * Off-chain mirror of the rules the wallet's spender scripts enforce. The MCP
 * server runs `checkPayment` before building a transaction so the agent gets
 * a plain reason (`{ denied, rule, detail }`) instead of a script failure.
 * The ledger still enforces every rule; this mirror is a courtesy, not a
 * security boundary.
 */
import { deserializeDatum, type UTxO } from "@meshsdk/core";

import type {
  AdaPeriodState,
  BudgetState,
  CapflowConfig,
  CapflowScripts,
} from "./scripts.js";

/** What the wallet UTxO currently holds and records. */
export interface WalletView {
  utxo: UTxO;
  stablecoin: bigint;
  lovelace: bigint;
  budget: BudgetState;
  ada: AdaPeriodState;
  frozen: boolean;
}

type Json = {
  constructor?: number;
  fields?: Json[];
  map?: { k: Json; v: Json }[];
  int?: number | bigint;
  bytes?: string;
};

function int(j: Json | undefined): number {
  if (j?.int === undefined) throw new Error("expected an integer in the wallet datum");
  return Number(j.int);
}

function quantity(utxo: UTxO, unit: string): bigint {
  return BigInt(utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
}

/** Decode the wallet UTxO's datum and value. */
export function readWallet(
  utxo: UTxO,
  cfg: CapflowConfig,
  s: CapflowScripts,
): WalletView {
  if (!utxo.output.plutusData) throw new Error("wallet UTxO has no inline datum");
  const datum = deserializeDatum<Json>(utxo.output.plutusData);
  const spenders = datum.fields?.[0]?.map ?? [];
  const entry = (hash: string) =>
    spenders.find((p) => p.k.bytes === hash)?.v;
  const budget = entry(s.budget.hash);
  const ada = entry(s.ada.hash);
  if (!budget || !ada) throw new Error("wallet datum lacks CapFlow spenders");
  return {
    utxo,
    stablecoin: quantity(utxo, cfg.stablecoin.policy + cfg.stablecoin.name),
    lovelace: quantity(utxo, "lovelace"),
    budget: {
      windowStart: int(budget.fields?.[0]),
      spent: int(budget.fields?.[1]),
    },
    ada: { period: int(ada.fields?.[0]), accSpend: int(ada.fields?.[1]) },
    frozen: entry(s.denyAll.hash) !== undefined,
  };
}

/** `budget_window`'s transition (`next_state` in `lib/capflow/budget.ak`). */
export function nextBudgetState(
  cur: BudgetState,
  lower: number,
  upper: number,
  outflow: number,
  window: number,
): BudgetState {
  return lower >= cur.windowStart + window
    ? { windowStart: upper, spent: outflow }
    : { windowStart: cur.windowStart, spent: cur.spent + outflow };
}

/** End of the fixed `[start, end)` ADA period containing `time` (library rule). */
export function adaPeriodEnd(time: number, interval: number): number {
  return (Math.floor(time / interval) + 1) * interval;
}

/** `lovelace_spending_period_limit`'s transition (library). */
export function nextAdaState(
  cur: AdaPeriodState,
  lower: number,
  outflow: number,
  interval: number,
): AdaPeriodState {
  const period = adaPeriodEnd(lower, interval);
  return period === cur.period
    ? { period, accSpend: cur.accSpend + outflow }
    : { period, accSpend: outflow };
}

export interface PaymentRequest {
  /** Bech32 payee address. */
  to: string;
  /** Stablecoin units (smallest unit). */
  amount: number;
  /** An owner key co-signs this payment. */
  ownerSigns?: boolean;
}

export interface Bounds {
  lower: number;
  upper: number;
}

export type Decision =
  | {
      denied: false;
      /** What the chain will check, in words. */
      preview: string[];
      nextBudget: BudgetState;
    }
  | { denied: true; rule: string; detail: string };

/**
 * Apply the wallet's rules to one payment. `adaOutflow` is the lovelace the
 * transaction takes from the wallet (payee min-UTxO plus fee); pass an upper
 * estimate before the fee is known.
 */
export function checkPayment(
  cfg: CapflowConfig,
  view: WalletView,
  req: PaymentRequest,
  bounds: Bounds,
  adaOutflow: number,
): Decision {
  const deny = (rule: string, detail: string): Decision => ({
    denied: true,
    rule,
    detail,
  });
  if (view.frozen) return deny("deny_all", "wallet is frozen by its owner");
  if (!cfg.payees.includes(req.to)) {
    return deny("full_recipient_allow_list", `payee ${req.to} is not on the allow-list`);
  }
  if (!Number.isSafeInteger(req.amount) || req.amount <= 0) {
    return deny("asset_allow_list", "amount must be a positive whole number of stablecoin units");
  }
  if (BigInt(req.amount) > view.stablecoin) {
    return deny("balance", `wallet holds ${view.stablecoin} units, payment needs ${req.amount}`);
  }
  if (req.amount > cfg.escalation.threshold && !req.ownerSigns) {
    return deny(
      "escalation",
      `${req.amount} units is above the ${cfg.escalation.threshold}-unit threshold: an owner must co-sign`,
    );
  }
  const { windowMs, cap } = cfg.budget;
  if (bounds.upper - bounds.lower > windowMs) {
    return deny("budget_window", "validity range is longer than the budget window");
  }
  const nextBudget = nextBudgetState(view.budget, bounds.lower, bounds.upper, req.amount, windowMs);
  if (nextBudget.spent > cap) {
    const left = Math.max(0, cap - (nextBudget.spent - req.amount));
    return deny(
      "budget_window",
      `${req.amount} units would exceed the ${cap}-unit budget for this window (${left} left, window resets at ${new Date(view.budget.windowStart + windowMs).toISOString()})`,
    );
  }
  const nextAda = nextAdaState(view.ada, bounds.lower, adaOutflow, cfg.ada.intervalMs);
  if (nextAda.accSpend > cfg.ada.maxSpend) {
    return deny(
      "lovelace_spending_period_limit",
      `fees and min-UTxO (${adaOutflow} lovelace) would exceed the ADA allowance for this period`,
    );
  }
  return {
    denied: false,
    nextBudget,
    preview: [
      `payee ${req.to} is allow-listed`,
      `only ${cfg.stablecoin.name} leaves the wallet`,
      `budget: ${nextBudget.spent}/${cap} units used in this window`,
      req.amount > cfg.escalation.threshold
        ? "above escalation threshold: owner co-signs"
        : `at or below escalation threshold (${cfg.escalation.threshold})`,
      `ADA allowance: ${nextAda.accSpend}/${cfg.ada.maxSpend} lovelace this period`,
    ],
  };
}
