/**
 * Every script one CapFlow wallet uses, derived deterministically from its
 * configuration. Library scripts come from `@contracts-library/meshjs`;
 * CapFlow's own four are parameterized here from the bundled blueprint.
 */
import {
  applyParamsToScript,
  type Data,
  mConStr0,
  type PlutusScript,
  resolveScriptHash,
  serializePlutusScript,
  type TxInput,
} from "@meshsdk/core";
import {
  assetAllowListScript,
  assetDepositAllowListScript,
  type Credential,
  credentialToData,
  fullRecipientAllowListScript,
  lovelaceSpendingPeriodLimitScript,
  nftNameFromRef,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  smartWalletScript,
  smartWalletScriptAddress,
  spendingPeriodStateToData,
  vestingScript,
  vestingScriptAddress,
  type WalletDatum,
} from "@contracts-library/meshjs";

import { validatorCode } from "./blueprint.js";

/** Everything that defines one CapFlow wallet. Store it; scripts derive from it. */
export interface CapflowConfig {
  /** 0 for test networks (devnet, preprod), 1 for mainnet. */
  networkId: 0 | 1;
  /** Owner payment key hash: wallet admin, settings authority, stream locker. */
  owner: string;
  /** Agent payment key hash: the wallet's only M-of-N member. */
  agent: string;
  /** Owner UTxO the settings launch spends (makes the settings NFT unique). */
  settingsSeed: TxInput;
  /** Owner UTxO the wallet mint spends (makes the wallet NFT unique). */
  walletSeed: TxInput;
  /** Delay (ms) before a proposed settings change (e.g. agent rotation) applies. */
  applyDelayMs: number;
  /** The stablecoin the budget is denominated in. `name` is hex. */
  stablecoin: { policy: string; name: string };
  budget: { windowMs: number; cap: number };
  escalation: { threshold: number; owners: string[] };
  /** Bech32 payee addresses the agent may pay. */
  payees: string[];
  /** ADA the wallet may lose per fixed period (fees + payee min-UTxO). */
  ada: { intervalMs: number; maxSpend: number };
}

export interface NamedScript {
  script: PlutusScript;
  hash: string;
}

export interface CapflowScripts {
  settings: NamedScript;
  wallet: NamedScript;
  walletTokenName: string;
  walletAddress: string;
  /** The wallet's spenders, in datum order. */
  budget: NamedScript;
  escalation: NamedScript;
  recipients: NamedScript;
  assets: NamedScript;
  ada: NamedScript;
  /** The wallet's only depositor. */
  deposits: NamedScript;
  /** The freeze switch; its (always failing) spend address holds the reference scripts. */
  denyAll: NamedScript;
  refHolderAddress: string;
  /** Beneficiary of the allowance streams. */
  gate: NamedScript;
  vesting: NamedScript;
  vestingAddress: string;
}

function named(script: PlutusScript): NamedScript {
  return { script, hash: resolveScriptHash(script.code, script.version) };
}

function capflowScript(name: string, params: Data[]): PlutusScript {
  return {
    code: applyParamsToScript(validatorCode(name), params, "Mesh"),
    version: "V3",
  };
}

export function capflowScripts(cfg: CapflowConfig): CapflowScripts {
  const ownerKey: Credential = { kind: "key", hash: cfg.owner };
  const settings = named(
    settingsScript({
      seedUtxo: cfg.settingsSeed,
      proposeAuth: ownerKey,
      applyAuth: ownerKey,
      applyDelay: cfg.applyDelayMs,
      settingsTokenName: SETTINGS_TOKEN_NAME,
    }),
  );
  const walletTokenName = nftNameFromRef(cfg.walletSeed);
  const wallet = named(
    smartWalletScript({
      seedUtxo: cfg.walletSeed,
      settingsPolicy: settings.hash,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName,
      admin: ownerKey,
    }),
  );
  const walletCred: Credential = { kind: "script", hash: wallet.hash };
  const pinned = { wallet: walletCred, walletTokenName };
  const { policy, name } = cfg.stablecoin;
  const walletData = credentialToData(walletCred);

  const vesting = named(vestingScript());
  const denyAll = named(
    capflowScript("deny_all.deny_all", [walletData, walletTokenName]),
  );
  return {
    settings,
    wallet,
    walletTokenName,
    walletAddress: smartWalletScriptAddress(wallet.script, cfg.networkId),
    budget: named(
      capflowScript("budget_window.budget_window", [
        walletData,
        walletTokenName,
        policy,
        name,
        cfg.budget.windowMs,
        cfg.budget.cap,
      ]),
    ),
    escalation: named(
      capflowScript("escalation.escalation", [
        walletData,
        walletTokenName,
        policy,
        name,
        cfg.escalation.threshold,
        cfg.escalation.owners,
      ]),
    ),
    recipients: named(
      fullRecipientAllowListScript({ ...pinned, allowed: cfg.payees }),
    ),
    assets: named(assetAllowListScript({ ...pinned, allowed: [[policy, [name]]] })),
    ada: named(
      lovelaceSpendingPeriodLimitScript({
        ...pinned,
        interval: cfg.ada.intervalMs,
        maxSpend: cfg.ada.maxSpend,
      }),
    ),
    deposits: named(
      assetDepositAllowListScript({ ...pinned, allowed: [[policy, [name]]] }),
    ),
    denyAll,
    refHolderAddress: serializePlutusScript(
      denyAll.script,
      undefined,
      cfg.networkId,
    ).address,
    gate: named(
      capflowScript("refill_gate.refill_gate", [
        walletData,
        walletTokenName,
        vesting.hash,
        policy,
        name,
      ]),
    ),
    vesting,
    vestingAddress: vestingScriptAddress(cfg.networkId),
  };
}

// ------------------------------------------------------------ datum helpers

/** `budget_window` state, mirroring `BudgetState` in `lib/capflow/budget.ak`. */
export interface BudgetState {
  windowStart: number;
  spent: number;
}

export function budgetStateToData(s: BudgetState): Data {
  return mConStr0([s.windowStart, s.spent]);
}

/** `lovelace_spending_period_limit` state (library). */
export interface AdaPeriodState {
  period: number;
  accSpend: number;
}

const STATELESS: Data = 0;

/** The datum a new (unfrozen) wallet starts with. */
export function initialWalletDatum(s: CapflowScripts): WalletDatum {
  return {
    spenders: [
      { scriptHash: s.budget.hash, data: budgetStateToData({ windowStart: 0, spent: 0 }) },
      { scriptHash: s.escalation.hash, data: STATELESS },
      { scriptHash: s.recipients.hash, data: STATELESS },
      { scriptHash: s.assets.hash, data: STATELESS },
      {
        scriptHash: s.ada.hash,
        data: spendingPeriodStateToData({ period: 0, accSpend: 0 }),
      },
    ],
    depositors: [{ scriptHash: s.deposits.hash, data: STATELESS }],
  };
}

/** Scripts in the order they appear in `spenders` (deny_all last when frozen). */
export function spenderScripts(s: CapflowScripts, frozen: boolean): NamedScript[] {
  const base = [s.budget, s.escalation, s.recipients, s.assets, s.ada];
  return frozen ? [...base, s.denyAll] : base;
}
