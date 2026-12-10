/**
 * CapFlow end to end on a Yaci devnet: create → fund stream → refill → agent
 * pays → every policy rejection → window rollover → tampered refills →
 * freeze → unfreeze → close. Skips (green) when no devnet is configured
 * (INDEXER_URL blank); `just test` runs it against an ephemeral devnet.
 *
 * Rejection tests build with `force: true`, which skips the SDK's off-chain
 * policy check, so what rejects the transaction is the on-chain script (the
 * builder evaluates every script before returning a transaction).
 */
import { deserializeDatum, mint, output, stringToHex, YaciProvider } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import {
  Capflow,
  type CapflowConfig,
  type Deployment,
  REF_GROUPS,
  testStablecoin,
} from "../src/index.js";
import { createBuilder, resolveNetwork } from "../src/node.js";
import {
  type Account,
  ADMIN_URL,
  devnetReachable,
  fundedAccount,
  STORE_URL,
  waitForTx,
  waitUntilWallClock,
} from "./devnet.js";

// Validity bounds come from the wall clock, not the latest block's time: a
// freshly started Yaci node lags wall-clock time while it catches up, and the
// ledger checks validity against its current slot, which tracks the wall
// clock. Using the tip time there gave an already-expired upper bound.

const reachable = await devnetReachable();
const WINDOW_MS = 60_000;
const CAP = 100;
const THRESHOLD = 50;

describe.skipIf(!reachable).sequential("CapFlow on a Yaci devnet", () => {
  const provider = new YaciProvider(STORE_URL, ADMIN_URL);
  let owner: Account;
  let agent: Account;
  let payee: Account;
  let stranger: Account;
  let cf: Capflow;
  let usd: ReturnType<typeof testStablecoin>;
  let unit: string;

  /** Sign with `signers`, submit, wait for inclusion. */
  async function land(
    built: { tx: { sign: Function } },
    ...signers: Account[]
  ): Promise<string> {
    const tx = built.tx as Awaited<ReturnType<Capflow["close"]>>["tx"];
    await tx.sign({ signers: signers.map((s) => s.wallet) });
    try {
      await tx.submit();
    } catch (err) {
      // Surface the ledger's own reason (Mesh wraps it in a TxPlanError).
      const e = err as Error & { cause?: unknown; details?: unknown };
      throw new Error(`${e.message}\ncause: ${String((e.cause as Error)?.message ?? e.cause)}\ndetails: ${JSON.stringify(e.details)}`);
    }
    await waitForTx(provider, tx.txHash);
    return tx.txHash;
  }

  /**
   * The transaction is refused by an on-chain script: the builder's script
   * evaluation fails (rather than, say, coin selection or a malformed part).
   */
  async function rejectedByScript(
    attempt: Promise<unknown>,
    label: string,
    culprit?: { expected: string; invoked: string[] },
  ): Promise<string> {
    const err = await attempt.then(
      () => null,
      (e: unknown) => e as Error & { code?: string; details?: unknown },
    );
    expect(err, `${label} should be rejected`).not.toBeNull();
    const text = `${err!.code ?? ""} ${err!.message} ${JSON.stringify(err!.details ?? "")}`;
    if (process.env.CAPFLOW_E2E_VERBOSE) console.log(`[${label}]`, text.slice(0, 600));
    expect(text).toMatch(/EVALUATION_FAILED/);
    if (culprit) {
      // Withdrawals are ordered by reward address, i.e. by script hash here,
      // so `Reward[i]` names the i-th invoked script in hash order.
      const index = Number(/Reward\[(\d+)\]/.exec(text)?.[1]);
      expect([...culprit.invoked].sort()[index], `${label}: failing script`).toBe(culprit.expected);
    }
    return text;
  }

  /** Hashes of the spenders an agent payment invokes. */
  const spenders = (frozen = false) =>
    [cf.scripts.budget, cf.scripts.escalation, cf.scripts.recipients, cf.scripts.assets, cf.scripts.ada]
      .concat(frozen ? [cf.scripts.denyAll] : [])
      .map((x) => x.hash);

  async function rebuild(deployment: Deployment): Promise<Capflow> {
    const builder = await createBuilder(provider, await resolveNetwork(provider));
    return new Capflow(builder, provider, deployment);
  }

  async function balance(address: string, u: string): Promise<bigint> {
    const utxos = await provider.fetchAddressUTxOs(address);
    return utxos.reduce(
      (n, x) => n + BigInt(x.output.amount.find((a) => a.unit === u)?.quantity ?? "0"),
      0n,
    );
  }

  beforeAll(async () => {
    [owner, agent, payee, stranger] = await Promise.all([
      fundedAccount(provider, [5_000, 5_000, 5_000]),
      fundedAccount(provider, [100]),
      fundedAccount(provider, [10]),
      fundedAccount(provider, [100]),
    ]);
    usd = testStablecoin(owner.address, stringToHex("USDM"));
    unit = usd.policy + usd.name;
    // Mint the test stablecoin to the owner.
    const builder = await createBuilder(provider, await resolveNetwork(provider));
    const minted = await builder.build(
      [
        mint.native({ script: usd.script, assets: { [usd.name]: 10_000n } }),
        output({ address: owner.address, value: { [unit]: 10_000n } }),
      ],
      { payer: owner.address },
    );
    await land({ tx: minted }, owner);
  }, 240_000);

  it("creates the wallet: settings, reference scripts, mint", async () => {
    const utxos = await provider.fetchAddressUTxOs(owner.address);
    const plain = utxos.filter((u) => u.output.amount.length === 1);
    expect(plain.length).toBeGreaterThanOrEqual(2);
    const config: CapflowConfig = {
      networkId: 0,
      owner: owner.keyHash,
      agent: agent.keyHash,
      settingsSeed: plain[0].input,
      walletSeed: plain[1].input,
      applyDelayMs: 60_000,
      stablecoin: { policy: usd.policy, name: usd.name },
      budget: { windowMs: WINDOW_MS, cap: CAP },
      escalation: { threshold: THRESHOLD, owners: [owner.keyHash] },
      payees: [payee.address],
      ada: { intervalMs: 3_600_000, maxSpend: 50_000_000 },
    };
    const deployment: Deployment = { config, refs: {} };
    cf = await rebuild(deployment);

    await land(await cf.launchSettings(owner.address), owner);
    for (let g = 0; g < REF_GROUPS.length; g++) {
      const hash = await land(await cf.publishRefs(g, owner.address), owner);
      const outs = await provider.fetchUTxOs(hash);
      for (const name of REF_GROUPS[g]) {
        const want = (cf.scripts[name] as { hash: string }).hash;
        const found = outs.find((o) => o.output.scriptHash === want);
        expect(found, `reference ${name}`).toBeDefined();
        deployment.refs[name] = found!.input;
      }
    }
    cf = await rebuild(deployment);
    await land(await cf.createWallet(owner.address), owner);
    const view = await cf.view();
    expect(view.frozen).toBe(false);
    expect(view.budget).toEqual({ windowStart: 0, spent: 0 });
  }, 300_000);

  it("funds a stream and refills the wallet in one composed transaction", async () => {
    const now = Date.now();
    const terms = {
      total: 1_000n,
      startTime: now - 300_000,
      endTime: now + 300_000,
      recoveryTime: now + 360_000,
    };
    await land(await cf.fundStream(owner.address, terms), owner);
    const [stream] = await cf.streams();
    const refill = await cf.refill(stranger.address, stream, cf.streamDatum(terms), Date.now());
    await land(refill, stranger);
    const view = await cf.view();
    expect(view.stablecoin).toBeGreaterThan(400n);
    expect(await balance(stranger.address, unit)).toBe(0n);
  }, 180_000);

  it("agent pays an allow-listed payee within budget", async () => {
    const built = await cf.pay(agent.address, { to: payee.address, amount: 30 }, Date.now());
    await land(built, agent);
    expect(await balance(payee.address, unit)).toBe(30n);
    expect((await cf.view()).budget.spent).toBe(30);
  }, 120_000);

  it("pay to a non-allow-listed address is rejected", async () => {
    const req = { to: stranger.address, amount: 10 };
    const decision = await cf.check(req, Date.now());
    expect(decision).toMatchObject({ denied: true, rule: "full_recipient_allow_list" });
    await rejectedByScript(cf.pay(agent.address, req, Date.now(), { force: true }), "non-allow-listed payee", {
      expected: cf.scripts.recipients.hash,
      invoked: spenders(),
    });
  }, 120_000);

  it("escalation without owner is rejected", async () => {
    const req = { to: payee.address, amount: 60 };
    expect(await cf.check(req, Date.now())).toMatchObject({ denied: true, rule: "escalation" });
    await rejectedByScript(cf.pay(agent.address, req, Date.now(), { force: true }), "escalation without owner", {
      expected: cf.scripts.escalation.hash,
      invoked: spenders(),
    });
  }, 120_000);

  it("escalation with the owner co-signing is accepted", async () => {
    const built = await cf.pay(
      agent.address,
      { to: payee.address, amount: 60, ownerSigns: true },
      Date.now(),
    );
    await land(built, agent, owner);
    expect((await cf.view()).budget.spent).toBe(90);
  }, 120_000);

  it("over-budget pay is rejected", async () => {
    const req = { to: payee.address, amount: 20 };
    expect(await cf.check(req, Date.now())).toMatchObject({ denied: true, rule: "budget_window" });
    await rejectedByScript(cf.pay(agent.address, req, Date.now(), { force: true }), "over budget", {
      expected: cf.scripts.budget.hash,
      invoked: spenders(),
    });
  }, 120_000);

  it("agent change output is rejected", async () => {
    await rejectedByScript(cf.pay(agent.address, { to: payee.address, amount: 5 }, Date.now(), {
        force: true,
        extraOutputs: [{ address: agent.address, value: { lovelace: 2_000_000n } }],
      }), "agent change output", {
      expected: cf.scripts.recipients.hash,
      invoked: spenders(),
    });
  }, 120_000);

  it("depositing a junk token is rejected", async () => {
    const junk = testStablecoin(stranger.address, stringToHex("JUNK"));
    await rejectedByScript(cf.deposit(stranger.address, { [junk.policy + junk.name]: 1n }, [
        mint.native({ script: junk.script, assets: { [junk.name]: 1n } }),
      ]), "junk deposit", {
      expected: cf.scripts.deposits.hash,
      invoked: [cf.scripts.deposits.hash],
    });
  }, 120_000);

  it("diverted refill is rejected", async () => {
    const [stream] = await cf.streams();
    const terms = cf.streamDatum({ total: 1_000n, startTime: 0, endTime: 0, recoveryTime: 0 });
    const datum = { ...terms, ...decodeTerms(stream) };
    await rejectedByScript(cf.refill(stranger.address, stream, datum, Date.now(), { divertTo: stranger.address }), "diverted refill", {
      expected: cf.scripts.gate.hash,
      invoked: [cf.scripts.gate.hash, cf.scripts.deposits.hash],
    });
  }, 120_000);

  it("tampered refill (over-claim) is rejected", async () => {
    const [stream] = await cf.streams();
    const terms = cf.streamDatum({ total: 1_000n, startTime: 0, endTime: 0, recoveryTime: 0 });
    const datum = { ...terms, ...decodeTerms(stream) };
    await rejectedByScript(cf.refill(stranger.address, stream, datum, Date.now(), { claimDelta: 50n }), "over-claim refill");
    // Rejected by the library vesting validator itself (its remainder rule).
  }, 120_000);

  it("the window rolls over and the budget is available again", async () => {
    const { windowStart } = (await cf.view()).budget;
    // Bounds start 30 s before now: wait until that lower bound is a window past the start.
    await waitUntilWallClock(windowStart + WINDOW_MS + 31_000);
    const built = await cf.pay(agent.address, { to: payee.address, amount: 20 }, Date.now());
    await land(built, agent);
    const view = await cf.view();
    expect(view.budget.spent).toBe(20);
    expect(view.budget.windowStart).toBeGreaterThan(windowStart);
  }, 300_000);

  it("pay while frozen is rejected, and works again after unfreeze", async () => {
    await land(await cf.setFrozen(owner.address, true), owner);
    expect((await cf.view()).frozen).toBe(true);
    const req = { to: payee.address, amount: 5 };
    expect(await cf.check(req, Date.now())).toMatchObject({ denied: true, rule: "deny_all" });
    await rejectedByScript(cf.pay(agent.address, req, Date.now(), { force: true }), "pay while frozen", {
      expected: cf.scripts.denyAll.hash,
      invoked: spenders(true),
    });
    await land(await cf.setFrozen(owner.address, false), owner);
    await land(await cf.pay(agent.address, req, Date.now()), agent);
    expect((await cf.view()).budget.spent).toBe(25);
  }, 300_000);

  it("the owner closes the wallet and recovers the funds", async () => {
    const before = await balance(owner.address, unit);
    const left = (await cf.view()).stablecoin;
    await land(await cf.close(owner.address), owner);
    expect(await balance(owner.address, unit)).toBe(before + left);
    await expect(cf.view()).rejects.toThrow();
  }, 180_000);
});

/** The schedule fields of a stream UTxO's datum (Constr 0 [ben, locker, bundle, start, end, recovery]). */
function decodeTerms(stream: { output: { plutusData?: string } }) {
  // Re-derive from the on-chain datum so a test never guesses the schedule.
  const d = deserializeDatum<{ fields: { int?: number | bigint }[] }>(stream.output.plutusData!);
  return {
    startTime: Number(d.fields[3].int),
    endTime: Number(d.fields[4].int),
    recoveryTime: Number(d.fields[5].int),
  };
}
