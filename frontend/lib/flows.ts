/**
 * Owner flows as plain async functions (no React), so the page and a headless
 * check share them. `signer` is a CIP-30 wallet (Mesh `BrowserWallet`) in the
 * browser, or a Mesh `MeshWallet` in a script.
 */
import {
  type BuiltTx,
  deserializeAddress,
  output,
  type Signer,
} from "@meshsdk/core";
import {
  Capflow,
  type CapflowConfig,
  type Deployment,
  REF_GROUPS,
} from "@capflow/sdk";

import { makeBuilder, makeProvider, type Net, waitForTx } from "./chain";

/** A wallet the app knows about: the CapFlow deployment plus setup progress. */
export interface WalletRecord extends Deployment {
  label: string;
  network: Net;
  ticker: string;
  txs: Record<string, string>;
  stream?: { total: string; startTime: number; endTime: number; recoveryTime: number };
}

export interface PolicyForm {
  label: string;
  agentAddress: string;
  payees: string[];
  stablecoin: { policy: string; name: string; ticker: string };
  units: number;
  capPerWindow: number;
  windowMinutes: number;
  escalationAbove: number;
  adaPerDay: number;
}

export type Progress = (step: string, detail: string) => void;

async function land(tx: BuiltTx, signer: Signer, provider: ReturnType<typeof makeProvider>): Promise<string> {
  await tx.sign({ signers: [signer] });
  await tx.submit();
  await waitForTx(provider, tx.txHash);
  return tx.txHash;
}

/**
 * Create a CapFlow wallet: split seed UTxOs, launch settings, publish the
 * reference scripts, mint the wallet. Resumable: `record.txs` remembers what
 * landed, and `save` is called after every step.
 */
export async function createWallet(opts: {
  net: Net;
  origin: string;
  owner: string;
  signer: Signer;
  form?: PolicyForm;
  record?: WalletRecord;
  save: (r: WalletRecord) => void;
  progress: Progress;
}): Promise<WalletRecord> {
  const { net, origin, owner, signer, save, progress } = opts;
  const provider = makeProvider(net, origin);
  const builder = await makeBuilder(net, origin, provider);
  let record = opts.record;

  if (!record) {
    const form = opts.form!;
    progress("seeds", "Preparing two one-time seed UTxOs");
    const split = await builder.build(
      [output({ address: owner, value: { lovelace: 5_000_000n } }), output({ address: owner, value: { lovelace: 5_000_000n } })],
      { payer: owner },
    );
    const splitHash = await land(split, signer, provider);
    const outs = await provider.fetchUTxOs(splitHash);
    const seeds = outs.filter((u) => u.output.address === owner && u.output.amount.length === 1).slice(0, 2);
    if (seeds.length < 2) throw new Error("Could not find the two seed UTxOs after the split.");
    const u = form.units;
    const config: CapflowConfig = {
      networkId: 0,
      owner: deserializeAddress(owner).pubKeyHash,
      agent: deserializeAddress(form.agentAddress).pubKeyHash,
      settingsSeed: seeds[0].input,
      walletSeed: seeds[1].input,
      applyDelayMs: 10 * 60_000,
      stablecoin: { policy: form.stablecoin.policy, name: form.stablecoin.name },
      budget: { windowMs: form.windowMinutes * 60_000, cap: Math.round(form.capPerWindow * u) },
      escalation: { threshold: Math.round(form.escalationAbove * u), owners: [deserializeAddress(owner).pubKeyHash] },
      payees: form.payees,
      ada: { intervalMs: 86_400_000, maxSpend: Math.round(form.adaPerDay * 1_000_000) },
    };
    record = { label: form.label, network: net, ticker: form.stablecoin.ticker, config, refs: {}, txs: { split: splitHash } };
    save(record);
  }

  let cf = new Capflow(builder, provider, record);
  const step = async (name: string, detail: string, build: () => Promise<{ tx: BuiltTx }>) => {
    if (record!.txs[name]) return record!.txs[name];
    progress(name, detail);
    const hash = await land((await build()).tx, signer, provider);
    record!.txs[name] = hash;
    save(record!);
    return hash;
  };

  await step("settings", "Launching the settings that name the agent as the only signer", () => cf.launchSettings(owner));
  for (let g = 0; g < REF_GROUPS.length; g++) {
    const hash = await step(`refs${g}`, `Publishing reference scripts (${g + 1} of ${REF_GROUPS.length})`, () => cf.publishRefs(g, owner));
    const outs = await provider.fetchUTxOs(hash);
    for (const name of REF_GROUPS[g]) {
      const want = (cf.scripts[name] as { hash: string }).hash;
      const found = outs.find((o) => o.output.scriptHash === want);
      if (!found) throw new Error(`Reference script ${name} is missing from ${hash}.`);
      record.refs[name] = found.input;
    }
    save(record);
  }
  cf = new Capflow(builder, provider, record);
  await step("wallet", "Minting the wallet with its spending rules", () => cf.createWallet(owner));
  progress("done", "Wallet created");
  return record;
}

/** Lock stablecoin in a stream that can only refill this wallet. */
export async function fundStream(opts: {
  cf: Capflow;
  record: WalletRecord;
  owner: string;
  signer: Signer;
  amount: number;
  units: number;
  days: number;
  provider: ReturnType<typeof makeProvider>;
}): Promise<string> {
  const now = Date.now();
  const terms = {
    total: BigInt(Math.round(opts.amount * opts.units)),
    startTime: now,
    endTime: now + opts.days * 86_400_000,
    recoveryTime: now + (opts.days + 7) * 86_400_000,
  };
  const { tx } = await opts.cf.fundStream(opts.owner, terms);
  const hash = await land(tx, opts.signer, opts.provider);
  opts.record.stream = { ...terms, total: String(terms.total) };
  return hash;
}

export async function refill(opts: {
  cf: Capflow;
  record: WalletRecord;
  payer: string;
  signer: Signer;
  provider: ReturnType<typeof makeProvider>;
}): Promise<string> {
  const s = opts.record.stream;
  if (!s) throw new Error("This wallet has no stream yet. Fund one first.");
  const [utxo] = await opts.cf.streams();
  if (!utxo) throw new Error("The stream is empty or was recovered by the owner.");
  const terms = { ...s, total: BigInt(s.total) };
  const { tx } = await opts.cf.refill(opts.payer, utxo, opts.cf.streamDatum(terms), Date.now());
  return land(tx, opts.signer, opts.provider);
}

export async function setFrozen(opts: {
  cf: Capflow;
  owner: string;
  signer: Signer;
  frozen: boolean;
  provider: ReturnType<typeof makeProvider>;
}): Promise<string> {
  const { tx } = await opts.cf.setFrozen(opts.owner, opts.frozen);
  return land(tx, opts.signer, opts.provider);
}
