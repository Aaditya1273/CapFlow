/**
 * Transaction builders for a CapFlow wallet. Each method returns an unsigned,
 * balanced Mesh `BuiltTx` and a plain-English preview of what the chain will
 * check. Wallet, spender and depositor scripts are used through reference
 * scripts (a payment runs six scripts, too many to attach inline under the
 * 16 KB transaction limit); the settings launch and vesting builders come
 * straight from `@contracts-library/meshjs`.
 */
import {
  type BuiltTx,
  certificate,
  ForgeScript,
  guard,
  type IFetcher,
  mConStr0,
  mint,
  output,
  type PartEntry,
  referenceInput,
  resolveScriptHash,
  serializePlutusScript,
  spend,
  type TxBuilder,
  type TxInput,
  type UTxO,
  validity,
  withdrawal,
} from "@meshsdk/core";
import {
  claimParts,
  launchParts,
  lockParts,
  requiredRemainder,
  SETTINGS_TOKEN_NAME,
  spendingPeriodStateToData,
  type VestingDatum,
  walletBurnRedeemer,
  walletCloseRedeemer,
  walletConfigToData,
  type WalletDatum,
  walletDatumToData,
  walletDepositRedeemer,
  walletMintRedeemer,
  walletSpendRedeemer,
  walletUpdatePermissionsRedeemer,
} from "@contracts-library/meshjs";

import {
  type Bounds,
  checkPayment,
  type Decision,
  nextAdaState,
  type PaymentRequest,
  readWallet,
  type WalletView,
  adaPeriodEnd,
} from "./policy.js";
import {
  budgetStateToData,
  type CapflowConfig,
  type CapflowScripts,
  capflowScripts,
  initialWalletDatum,
  type NamedScript,
  spenderScripts,
} from "./scripts.js";

/** Scripts published as reference scripts, by name. */
export const REF_GROUPS = [
  ["wallet", "budget", "escalation"],
  ["recipients", "assets", "ada", "deposits"],
  ["denyAll", "gate", "vesting"],
] as const;
export type RefName = (typeof REF_GROUPS)[number][number];

/** A wallet's configuration plus where its reference scripts live. */
export interface Deployment {
  config: CapflowConfig;
  refs: Partial<Record<RefName, TxInput>>;
}

/** Lovelace put on each payee output (covers min-UTxO of a token output). */
export const PAYEE_LOVELACE = 1_500_000;
/** Lovelace the wallet UTxO is created with. */
export const WALLET_LOVELACE = 20_000_000n;
/**
 * Lovelace on a stream UTxO. The library default (1.5 ADA) is below the
 * min-UTxO of a vesting datum plus one native token (~1.68 ADA).
 */
export const STREAM_LOVELACE = 2_500_000n;
/** Fee headroom added on top of the measured minimum fee. */
const FEE_MARGIN = 10_000n;

const UNIT = mConStr0([]);
const WALLET_OUTPUT = "wallet";

export interface Built {
  tx: BuiltTx;
  preview: string[];
}

/** Whole seconds: on devnet and preprod every whole second is a slot start. */
export function slotAligned(ms: number): number {
  return Math.floor(ms / 1000) * 1000;
}

/** A test stablecoin: a native-script token the owner key alone can mint. */
export function testStablecoin(ownerAddress: string, nameHex: string) {
  const script = ForgeScript.withOneSignature(ownerAddress);
  return { script, policy: resolveScriptHash(script), name: nameHex };
}

export class Capflow {
  readonly scripts: CapflowScripts;
  readonly config: CapflowConfig;

  constructor(
    private readonly builder: TxBuilder,
    private readonly fetcher: IFetcher,
    readonly deployment: Deployment,
  ) {
    this.config = deployment.config;
    this.scripts = capflowScripts(deployment.config);
  }

  // ------------------------------------------------------------- chain reads

  async ref(name: RefName): Promise<UTxO> {
    const at = this.deployment.refs[name];
    if (!at) throw new Error(`reference script ${name} is not published yet`);
    const [utxo] = await this.fetcher.fetchUTxOs(at.txHash, at.outputIndex);
    if (!utxo) throw new Error(`reference script ${name} not found at ${at.txHash}#${at.outputIndex}`);
    return utxo;
  }

  /** Address UTxOs, inline-datum hashes dropped (see `inlineOnly`). */
  private async utxosAt(address: string): Promise<UTxO[]> {
    return (await this.fetcher.fetchAddressUTxOs(address)).map(inlineOnly);
  }

  private async withNft(address: string, unit: string): Promise<UTxO> {
    const utxos = await this.utxosAt(address);
    const found = utxos.find((u) => u.output.amount.some((a) => a.unit === unit));
    if (!found) throw new Error(`no UTxO holding ${unit} at ${address}`);
    return found;
  }

  walletUtxo(): Promise<UTxO> {
    const s = this.scripts;
    return this.withNft(s.walletAddress, s.wallet.hash + s.walletTokenName);
  }

  settingsUtxo(): Promise<UTxO> {
    const { settings } = this.scripts;
    return this.withNft(
      settingsAddress(settings, this.config.networkId),
      settings.hash + SETTINGS_TOKEN_NAME,
    );
  }

  async view(): Promise<WalletView> {
    return readWallet(await this.walletUtxo(), this.config, this.scripts);
  }

  /** Stream UTxOs naming this wallet's gate as beneficiary. */
  async streams(): Promise<UTxO[]> {
    const utxos = await this.utxosAt(this.scripts.vestingAddress);
    return utxos.filter((u) => u.output.plutusData?.includes(this.scripts.gate.hash));
  }

  // ------------------------------------------------------------- part helpers

  private async refPart(name: RefName) {
    return { reference: await this.ref(name) };
  }

  private async withdraw0(name: RefName) {
    return withdrawal.plutus({
      script: await this.refPart(name),
      redeemer: { data: UNIT },
      amount: 0n,
    });
  }

  private async register(name: RefName, s: NamedScript) {
    return certificate.stakeRegistration({
      stake: { type: "SCRIPT", value: s.hash },
      witness: { plutus: await this.refPart(name), redeemer: { data: UNIT } },
    });
  }

  private async deregister(name: RefName, s: NamedScript) {
    return certificate.stakeDeregistration({
      stake: { type: "SCRIPT", value: s.hash },
      witness: { plutus: await this.refPart(name), redeemer: { data: UNIT } },
    });
  }

  private refNameOf(s: NamedScript): RefName {
    const sc = this.scripts;
    const names: RefName[] = ["budget", "escalation", "recipients", "assets", "ada", "deposits", "denyAll", "gate"];
    const found = names.find((n) => (sc[n] as NamedScript).hash === s.hash);
    if (!found) throw new Error(`unknown script ${s.hash}`);
    return found;
  }

  private walletOutput(value: Record<string, bigint>, datum: WalletDatum) {
    return output({
      label: WALLET_OUTPUT,
      address: this.scripts.walletAddress,
      value,
      datum: { type: "inline", data: walletDatumToData(datum) },
    });
  }

  /**
   * Build with `payer` paying and taking change. The two seed UTxOs are never
   * picked by coin selection (only spent where a part names them), so an
   * earlier setup transaction cannot consume the seed a later one needs.
   */
  private build(parts: PartEntry[], payer: string, fee?: bigint): Promise<BuiltTx> {
    const seeds = [this.config.settingsSeed, this.config.walletSeed];
    return this.builder.build(parts, {
      payer,
      canSelect: (u) =>
        !seeds.some((s) => s.txHash === u.txHash && s.outputIndex === u.outputIndex),
      ...(fee === undefined ? {} : { fee }),
    });
  }

  // ------------------------------------------------------------- owner setup

  /** A1: launch the settings UTxO holding `{ members: [agent], threshold: 1 }`. */
  async launchSettings(owner: string): Promise<Built> {
    const seed = await this.utxoAt(this.config.settingsSeed);
    const parts = launchParts({
      script: this.scripts.settings.script,
      seedUtxo: seed,
      applyAuth: { kind: "key", hash: this.config.owner },
      datum: {
        current: walletConfigToData({ members: [this.config.agent], threshold: 1 }),
        next: null,
        nextApply: null,
      },
      networkId: this.config.networkId,
    });
    return {
      tx: await this.build(parts, owner),
      preview: [`settings: agent ${this.config.agent} is the only signer (1 of 1)`],
    };
  }

  /** A2: publish one group of reference scripts (see `REF_GROUPS`). */
  async publishRefs(group: number, owner: string): Promise<Built> {
    const names = REF_GROUPS[group];
    const parts = names.map((n) =>
      output({
        address: this.scripts.refHolderAddress,
        value: {},
        scriptRef: (this.scripts[n] as NamedScript).script,
      }),
    );
    return {
      tx: await this.build(parts, owner),
      preview: names.map((n) => `reference script ${n} (locked forever at the deny_all address)`),
    };
  }

  /** A3: mint the wallet with every spender and the depositor published. */
  async createWallet(owner: string): Promise<Built> {
    const s = this.scripts;
    const seed = await this.utxoAt(this.config.walletSeed);
    const datum = initialWalletDatum(s);
    const registered = [...spenderScripts(s, false), s.deposits];
    const parts: PartEntry[] = [
      guard.pubKey({ keyHash: this.config.owner }),
      ...(await Promise.all(registered.map((x) => this.register(this.refNameOf(x), x)))),
      // The gate only needs its stake credential to exist; registering it here
      // saves a transaction later.
      await this.register("gate", s.gate),
      mint.plutus({
        script: await this.refPart("wallet"),
        redeemer: { data: (tx) => walletMintRedeemer(tx.output(WALLET_OUTPUT)) },
        assets: { [s.walletTokenName]: 1n },
      }),
      spend.pubKey({ utxo: seed }),
      this.walletOutput(
        { lovelace: WALLET_LOVELACE, [s.wallet.hash + s.walletTokenName]: 1n },
        datum,
      ),
    ];
    return {
      tx: await this.build(parts, owner),
      preview: [
        `wallet ${s.walletAddress}`,
        `budget: ${this.config.budget.cap} units per ${this.config.budget.windowMs} ms`,
        `owner co-signs above ${this.config.escalation.threshold} units`,
        `payees: ${this.config.payees.join(", ")}`,
      ],
    };
  }

  /** A4: lock `total` stablecoin in a linear stream that only refills this wallet. */
  async fundStream(
    owner: string,
    terms: { total: bigint; startTime: number; endTime: number; recoveryTime: number },
  ): Promise<Built> {
    const datum = this.streamDatum(terms);
    return {
      tx: await this.build(
        lockParts({ datum, networkId: this.config.networkId, minUtxoLovelace: STREAM_LOVELACE }),
        owner,
      ),
      preview: [
        `stream of ${terms.total} units vesting ${new Date(terms.startTime).toISOString()} → ${new Date(terms.endTime).toISOString()}`,
        "beneficiary: refill_gate (claims can only go into the wallet)",
        `owner can recover the remainder after ${new Date(terms.recoveryTime).toISOString()}`,
      ],
    };
  }

  streamDatum(terms: {
    total: bigint;
    startTime: number;
    endTime: number;
    recoveryTime: number;
  }): VestingDatum {
    const { policy, name } = this.config.stablecoin;
    return {
      beneficiary: { kind: "script", hash: this.scripts.gate.hash },
      locker: { kind: "key", hash: this.config.owner },
      vesting: [{ policyId: policy, assetName: name, total: terms.total }],
      startTime: terms.startTime,
      endTime: terms.endTime,
      recoveryTime: terms.recoveryTime,
    };
  }

  /**
   * A5: claim what has vested from `stream` into the wallet. Anyone may
   * submit it (`payer` covers the fee). `claimDelta` > 0 builds a *tampered*
   * refill that leaves less than the vesting schedule requires; the chain
   * must reject it (used by the adversarial tests).
   */
  async refill(
    payer: string,
    stream: UTxO,
    datum: VestingDatum,
    now: number,
    opts: { claimDelta?: bigint; divertTo?: string } = {},
  ): Promise<Built> {
    const validFrom = slotAligned(now - 30_000);
    const unit = this.config.stablecoin.policy + this.config.stablecoin.name;
    const held = BigInt(stream.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
    const remainder = requiredRemainder(datum, validFrom).reduce((n, a) => n + a.total, 0n);
    const claimable = held - remainder;
    if (claimable <= 0n) throw new Error("nothing has vested since the last refill");
    const claim = claimable + (opts.claimDelta ?? 0n);
    const toWallet = opts.divertTo ? 0n : claim;

    let claimSide = claimParts({
      vestingUtxo: stream,
      datum,
      validFrom,
      authorizer: { reference: await this.ref("gate"), scriptHash: this.scripts.gate.hash },
      minUtxoLovelace: STREAM_LOVELACE,
    });
    if (opts.claimDelta) {
      // Hand-build the continuation with too little left in it.
      const { policy, name } = this.config.stablecoin;
      claimSide = [
        ...claimSide.filter((p) => !(p && typeof p === "object" && "kind" in p && p.kind === "output")),
        output({
          address: stream.output.address,
          value: { [policy + name]: held - claim },
          datum: { type: "inline", data: stream.output.plutusData! },
        }),
      ];
    }
    const wallet = await this.walletUtxo();
    const view = readWallet(wallet, this.config, this.scripts);
    const value = valueOf(wallet);
    value[unit] = (value[unit] ?? 0n) + toWallet;
    const parts: PartEntry[] = [
      ...claimSide,
      await this.withdraw0("deposits"),
      spend.plutus({
        utxo: wallet,
        script: await this.refPart("wallet"),
        redeemer: { data: (tx) => walletDepositRedeemer(tx.output(WALLET_OUTPUT)) },
      }),
      this.walletOutput(value, currentDatum(this.scripts, view)),
      opts.divertTo ? output({ address: opts.divertTo, value: { [unit]: claim } }) : false,
    ];
    return {
      tx: await this.build(parts, payer),
      preview: [
        `claim ${claim} vested units`,
        opts.divertTo ? `send them to ${opts.divertTo}` : `deposit them into the wallet (balance → ${view.stablecoin + claim})`,
      ],
    };
  }

  /**
   * Deposit `add` into the wallet (anyone may; only the stablecoin and ADA
   * pass the depositor allow-list). `extra` parts are appended, e.g. a mint
   * of the deposited token in the same transaction.
   */
  async deposit(payer: string, add: Record<string, bigint>, extra: PartEntry[] = []): Promise<Built> {
    const wallet = await this.walletUtxo();
    const view = readWallet(wallet, this.config, this.scripts);
    const value = valueOf(wallet);
    for (const [unit, q] of Object.entries(add)) value[unit] = (value[unit] ?? 0n) + q;
    const parts: PartEntry[] = [
      ...extra,
      await this.withdraw0("deposits"),
      spend.plutus({
        utxo: wallet,
        script: await this.refPart("wallet"),
        redeemer: { data: (tx) => walletDepositRedeemer(tx.output(WALLET_OUTPUT)) },
      }),
      this.walletOutput(value, currentDatum(this.scripts, view)),
    ];
    return {
      tx: await this.build(parts, payer),
      preview: Object.entries(add).map(([u, q]) => `deposit ${q} of ${u}`),
    };
  }

  // ------------------------------------------------------------- agent

  /** Validity bounds for a spend at `now`, inside one budget window and one ADA period. */
  bounds(now: number): Bounds {
    const lower = slotAligned(now - 30_000);
    let upper = lower + Math.min(this.config.budget.windowMs, 150_000);
    upper = Math.min(upper, adaPeriodEnd(lower, this.config.ada.intervalMs));
    return { lower, upper };
  }

  /** The off-chain policy check for a payment, before anything is built. */
  async check(req: PaymentRequest, now: number): Promise<Decision> {
    const view = await this.view();
    return checkPayment(this.config, view, req, this.bounds(now), PAYEE_LOVELACE + 1_500_000);
  }

  /**
   * A6/A7: the agent pays `req.amount` stablecoin to `req.to`. The fee comes
   * out of the wallet's ADA, so the transaction has no change output (the
   * recipient allow-list would reject one). `agent` is the agent's address,
   * used for collateral only. With `req.ownerSigns` the owner must also
   * sign. `force` skips the off-chain check (adversarial tests use it to
   * prove the chain rejects what the check would have caught); `extraOutputs`
   * likewise lets a test add a change output or a second payee.
   */
  async pay(
    agent: string,
    req: PaymentRequest,
    now: number,
    opts: { force?: boolean; tokenUnit?: string; extraOutputs?: { address: string; value: Record<string, bigint> }[] } = {},
  ): Promise<Built & { decision: Decision }> {
    const bounds = this.bounds(now);
    const view = await this.view();
    const decision = checkPayment(this.config, view, req, bounds, PAYEE_LOVELACE + 1_500_000);
    if (decision.denied && !opts.force) {
      throw Object.assign(new Error(`${decision.rule}: ${decision.detail}`), { decision });
    }
    const build = async (fee: bigint) =>
      this.build(await this.payParts(view, req, bounds, fee, opts), agent, fee);
    let fee = 2_000_000n;
    try {
      // First pass with a token fee: the builder evaluates every script and
      // reports the real minimum.
      await build(1n);
    } catch (err) {
      const minFee = (err as { details?: { minFee?: bigint } }).details?.minFee;
      if (minFee === undefined) throw err;
      fee = BigInt(minFee) + FEE_MARGIN;
    }
    const tx = await build(fee);
    return {
      tx,
      decision,
      preview: decision.denied
        ? [`FORCED past off-chain denial (${decision.rule}): the chain should reject this`]
        : [...decision.preview, `fee ${fee} lovelace, paid from the wallet`],
    };
  }

  private async payParts(
    view: WalletView,
    req: PaymentRequest,
    bounds: Bounds,
    fee: bigint,
    opts: { tokenUnit?: string; extraOutputs?: { address: string; value: Record<string, bigint> }[] },
  ): Promise<PartEntry[]> {
    const s = this.scripts;
    const unit = opts.tokenUnit ?? this.config.stablecoin.policy + this.config.stablecoin.name;
    const paysStablecoin = unit === this.config.stablecoin.policy + this.config.stablecoin.name;
    const amount = BigInt(req.amount);
    const extraLovelace = (opts.extraOutputs ?? []).reduce((n, o) => n + (o.value.lovelace ?? 0n), 0n);
    const adaOut = BigInt(PAYEE_LOVELACE) + fee + extraLovelace;
    const stableOut = paysStablecoin ? req.amount : 0;
    const budgetNext = {
      windowStart: bounds.lower >= view.budget.windowStart + this.config.budget.windowMs ? bounds.upper : view.budget.windowStart,
      spent: (bounds.lower >= view.budget.windowStart + this.config.budget.windowMs ? 0 : view.budget.spent) + stableOut,
    };
    const adaNext = nextAdaState(view.ada, bounds.lower, Number(adaOut), this.config.ada.intervalMs);
    const datum = currentDatum(s, view);
    datum.spenders = datum.spenders.map((e) =>
      e.scriptHash === s.budget.hash
        ? { ...e, data: budgetStateToData(budgetNext) }
        : e.scriptHash === s.ada.hash
          ? { ...e, data: spendingPeriodStateToData(adaNext) }
          : e,
    );
    const value = valueOf(view.utxo);
    value.lovelace -= adaOut;
    value[unit] = (value[unit] ?? 0n) - amount;
    for (const o of opts.extraOutputs ?? []) {
      for (const [u, q] of Object.entries(o.value)) if (u !== "lovelace") value[u] = (value[u] ?? 0n) - q;
    }
    const spenders = spenderScripts(s, view.frozen);
    return [
      guard.pubKey({ keyHash: this.config.agent }),
      req.ownerSigns ? guard.pubKey({ keyHash: this.config.owner }) : false,
      ...(await Promise.all(spenders.map((x) => this.withdraw0(this.refNameOf(x))))),
      validity({ from: bounds.lower, until: bounds.upper }),
      spend.plutus({
        utxo: view.utxo,
        script: await this.refPart("wallet"),
        redeemer: { data: walletSpendRedeemer() },
      }),
      referenceInput({ utxo: await this.settingsUtxo() }),
      output({
        address: req.to,
        value: { lovelace: BigInt(PAYEE_LOVELACE), [unit]: amount },
      }),
      ...(opts.extraOutputs ?? []).map((o) => output({ address: o.address, value: o.value })),
      this.walletOutput(value, datum),
    ];
  }

  // ------------------------------------------------------------- owner controls

  /** A8: freeze (add `deny_all`) or unfreeze (remove it). */
  async setFrozen(owner: string, frozen: boolean): Promise<Built> {
    const s = this.scripts;
    const view = await this.view();
    if (view.frozen === frozen) throw new Error(frozen ? "already frozen" : "not frozen");
    const datum = currentDatum(s, view);
    datum.spenders = frozen
      ? [...datum.spenders, { scriptHash: s.denyAll.hash, data: 0 }]
      : datum.spenders.filter((e) => e.scriptHash !== s.denyAll.hash);
    const parts: PartEntry[] = [
      guard.pubKey({ keyHash: this.config.owner }),
      frozen ? await this.register("denyAll", s.denyAll) : await this.deregister("denyAll", s.denyAll),
      spend.plutus({
        utxo: view.utxo,
        script: await this.refPart("wallet"),
        redeemer: { data: (tx) => walletUpdatePermissionsRedeemer(tx.output(WALLET_OUTPUT)) },
      }),
      this.walletOutput(valueOf(view.utxo), datum),
    ];
    return {
      tx: await this.build(parts, owner),
      preview: [frozen ? "freeze: every agent spend will fail until unfrozen" : "unfreeze: agent spends resume under the same policy"],
    };
  }

  /** A11: close the wallet; every remaining fund goes to the owner. */
  async close(owner: string): Promise<Built> {
    const s = this.scripts;
    const view = await this.view();
    const leaving = [...spenderScripts(s, view.frozen), s.deposits];
    const parts: PartEntry[] = [
      guard.pubKey({ keyHash: this.config.owner }),
      ...(await Promise.all(leaving.map((x) => this.deregister(this.refNameOf(x), x)))),
      spend.plutus({
        utxo: view.utxo,
        script: await this.refPart("wallet"),
        redeemer: { data: walletCloseRedeemer() },
      }),
      mint.plutus({
        script: await this.refPart("wallet"),
        redeemer: { data: walletBurnRedeemer() },
        assets: { [s.walletTokenName]: -1n },
      }),
    ];
    return {
      tx: await this.build(parts, owner),
      preview: [`close: ${view.stablecoin} units and ${view.lovelace} lovelace return to the owner`],
    };
  }

  private async utxoAt(ref: TxInput): Promise<UTxO> {
    const [utxo] = await this.fetcher.fetchUTxOs(ref.txHash, ref.outputIndex);
    if (!utxo) throw new Error(`UTxO ${ref.txHash}#${ref.outputIndex} not found`);
    return utxo;
  }
}

/**
 * Yaci Store's address endpoint reports a `data_hash` for inline datums that
 * is not the hash of the datum bytes it returns, and Mesh rejects such a UTxO.
 * An inline datum needs no hash, so drop it (see DEVEX_NOTES.md).
 */
function inlineOnly(utxo: UTxO): UTxO {
  if (!utxo.output.plutusData || !utxo.output.dataHash) return utxo;
  return { ...utxo, output: { ...utxo.output, dataHash: undefined } };
}

/** The wallet datum as it stands on-chain (from the decoded view). */
function currentDatum(s: CapflowScripts, view: WalletView): WalletDatum {
  const datum = initialWalletDatum(s);
  datum.spenders = datum.spenders.map((e) =>
    e.scriptHash === s.budget.hash
      ? { ...e, data: budgetStateToData(view.budget) }
      : e.scriptHash === s.ada.hash
        ? { ...e, data: spendingPeriodStateToData(view.ada) }
        : e,
  );
  if (view.frozen) datum.spenders.push({ scriptHash: s.denyAll.hash, data: 0 });
  return datum;
}

function valueOf(utxo: UTxO): Record<string, bigint> & { lovelace: bigint } {
  const v: Record<string, bigint> = {};
  for (const a of utxo.output.amount) v[a.unit] = (v[a.unit] ?? 0n) + BigInt(a.quantity);
  return { ...v, lovelace: v.lovelace ?? 0n };
}

function settingsAddress(settings: NamedScript, networkId: 0 | 1): string {
  return serializePlutusScript(settings.script, undefined, networkId).address;
}
