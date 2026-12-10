/**
 * Deploy a demo CapFlow wallet and run its happy path once: mint a test
 * stablecoin, launch settings, publish reference scripts, create the wallet,
 * fund a stream, refill, and make one agent payment. Every step records its
 * transaction in ../deployments/<network>.json, so a rerun resumes where it
 * stopped.
 *
 *   npx tsx scripts/deploy.ts          (just deploy-preprod)
 *
 * Network: INDEXER_URL set → the local devnet ("devnet"), otherwise
 * CARDANO_NETWORK (default preprod) through BLOCKFROST_PROJECT_ID or KOIOS_URL.
 * Keys: OWNER_MNEMONIC, AGENT_MNEMONIC, PAYEE_MNEMONIC in ../.env.local
 * (`just keys` creates them). Only the owner needs tADA (about 400): the script
 * funds the agent's collateral itself.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import {
  deserializeAddress,
  type IFetcher,
  mint,
  type MeshWallet,
  output,
  stringToHex,
  YaciProvider,
} from "@meshsdk/core";

import {
  Capflow,
  type CapflowConfig,
  type Deployment,
  REF_GROUPS,
  testStablecoin,
} from "../src/index.js";
import {
  createBuilder,
  createProvider,
  isDevnet,
  loadEnvFiles,
  networkName,
  resolveNetwork,
  walletFrom,
} from "../src/node.js";

loadEnvFiles();
const label = isDevnet() ? "devnet" : networkName();
const FILE = `../deployments/${label}.json`;
const UNITS = 1_000_000; // tUSDM has 6 decimals

interface State extends Partial<Deployment> {
  network: string;
  stablecoin?: { policy: string; name: string; ticker: string };
  stream?: { total: string; startTime: number; endTime: number; recoveryTime: number };
  addresses?: Record<string, string>;
  scriptHashes?: Record<string, string>;
  txs: Record<string, string>;
}

const state: State = existsSync(FILE)
  ? JSON.parse(readFileSync(FILE, "utf8"))
  : { network: label, txs: {} };
const save = () => {
  mkdirSync("../deployments", { recursive: true });
  writeFileSync(FILE, `${JSON.stringify(state, null, 2)}\n`);
};

function secret(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`${name} is not set: run \`just keys\` and fund the owner and agent`);
  return v;
}

const provider = createProvider();
const network = await resolveNetwork(provider);
const builder = await createBuilder(provider, network);
const owner = await walletFrom(provider, secret("OWNER_MNEMONIC"));
const agent = await walletFrom(provider, secret("AGENT_MNEMONIC"));
const payee = await walletFrom(provider, secret("PAYEE_MNEMONIC"));
const ownerAddr = await owner.getChangeAddress();
const agentAddr = await agent.getChangeAddress();
const payeeAddr = await payee.getChangeAddress();
const keyHash = (a: string) => deserializeAddress(a).pubKeyHash;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fetcher: IFetcher, hash: string): Promise<void> {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetcher.fetchUTxOs(hash)).length > 0) return;
    } catch {
      // not yet indexed
    }
    await sleep(3000);
  }
  throw new Error(`transaction ${hash} not seen after 6 minutes`);
}

async function step(
  name: string,
  run: () => Promise<{ tx: { sign: Function; submit: Function; txHash: string } }>,
  signers: MeshWallet[] = [owner],
): Promise<string> {
  if (state.txs[name]) {
    console.log(`✓ ${name.padEnd(10)} ${state.txs[name]} (already done)`);
    return state.txs[name];
  }
  const { tx } = await run();
  await tx.sign({ signers });
  await tx.submit();
  console.log(`… ${name.padEnd(10)} ${tx.txHash} submitted, waiting`);
  await waitFor(provider, tx.txHash);
  state.txs[name] = tx.txHash;
  save();
  console.log(`✓ ${name.padEnd(10)} ${tx.txHash}`);
  return tx.txHash;
}

if (provider instanceof YaciProvider && !state.txs.split) {
  // The devnet faucet intermittently answers 500 "Topup failed"; retry.
  for (const a of [ownerAddr, ownerAddr, ownerAddr]) {
    for (let attempt = 1; ; attempt++) {
      try {
        await provider.addressTopup(a, "5000");
        break;
      } catch (err) {
        if (attempt >= 6) throw err;
        await sleep(2000 * attempt);
      }
    }
  }
  await sleep(5000);
}

// 1. Test stablecoin (owner-minted native token).
const usd = testStablecoin(ownerAddr, stringToHex("tUSDM"));
state.stablecoin = { policy: usd.policy, name: usd.name, ticker: "tUSDM" };
await step("stablecoin", async () => ({
  tx: await builder.build(
    [
      mint.native({ script: usd.script, assets: { [usd.name]: 1_000_000n * BigInt(UNITS) } }),
      output({ address: ownerAddr, value: { [usd.policy + usd.name]: 1_000_000n * BigInt(UNITS) } }),
    ],
    { payer: ownerAddr },
  ),
}));

// 2. Two ADA-only owner UTxOs for the one-shot seeds, and collateral for the
// agent, so only the owner address needs funding from the faucet.
await step("split", async () => ({
  tx: await builder.build(
    [
      output({ address: ownerAddr, value: { lovelace: 20_000_000n } }),
      output({ address: ownerAddr, value: { lovelace: 20_000_000n } }),
      output({ address: agentAddr, value: { lovelace: 20_000_000n } }),
    ],
    { payer: ownerAddr },
  ),
}));

// Configuration: two owner UTxOs without tokens become the one-shot seeds.
if (!state.config) {
  const plain = (await provider.fetchAddressUTxOs(ownerAddr)).filter((u) => u.output.amount.length === 1);
  if (plain.length < 2) throw new Error("owner needs two ADA-only UTxOs");
  const config: CapflowConfig = {
    networkId: 0,
    owner: keyHash(ownerAddr),
    agent: keyHash(agentAddr),
    settingsSeed: plain[0].input,
    walletSeed: plain[1].input,
    applyDelayMs: 10 * 60_000,
    stablecoin: { policy: usd.policy, name: usd.name },
    budget: { windowMs: 3_600_000, cap: 10 * UNITS },
    escalation: { threshold: 5 * UNITS, owners: [keyHash(ownerAddr)] },
    payees: [payeeAddr],
    ada: { intervalMs: 86_400_000, maxSpend: 40_000_000 },
  };
  state.config = config;
  state.refs = {};
  save();
}
const deployment = (): Deployment => ({ config: state.config!, refs: state.refs ?? {} });

// 3. Settings and reference scripts.
let cf = new Capflow(builder, provider, deployment());
await step("settings", () => cf.launchSettings(ownerAddr));
for (let g = 0; g < REF_GROUPS.length; g++) {
  const hash = await step(`refs${g}`, () => cf.publishRefs(g, ownerAddr));
  const outs = await provider.fetchUTxOs(hash);
  for (const name of REF_GROUPS[g]) {
    const want = (cf.scripts[name] as { hash: string }).hash;
    const found = outs.find((o) => o.output.scriptHash === want);
    if (!found) throw new Error(`reference ${name} missing from ${hash}`);
    state.refs![name] = found.input;
  }
  save();
}
cf = new Capflow(builder, provider, deployment());

// 4. Wallet, stream, refill, one payment.
await step("wallet", () => cf.createWallet(ownerAddr));
if (!state.stream) {
  const now = Date.now();
  // Started 3 days ago over 30 days: 10% (100 tUSDM) is claimable at once.
  state.stream = {
    total: String(1_000 * UNITS),
    startTime: now - 3 * 86_400_000,
    endTime: now + 27 * 86_400_000,
    recoveryTime: now + 37 * 86_400_000,
  };
  save();
}
const terms = { ...state.stream, total: BigInt(state.stream.total) };
await step("stream", () => cf.fundStream(ownerAddr, terms));
await step("refill", async () => {
  const [stream] = await cf.streams();
  return cf.refill(ownerAddr, stream, cf.streamDatum(terms), Date.now());
});
await step("pay", () => cf.pay(agentAddr, { to: payeeAddr, amount: 1 * UNITS }, Date.now()), [agent]);

const s = cf.scripts;
state.addresses = {
  owner: ownerAddr,
  agent: agentAddr,
  payee: payeeAddr,
  wallet: s.walletAddress,
  referenceScripts: s.refHolderAddress,
  vesting: s.vestingAddress,
};
state.scriptHashes = Object.fromEntries(
  (["settings", "wallet", "budget", "escalation", "recipients", "assets", "ada", "deposits", "denyAll", "gate", "vesting"] as const).map(
    (n) => [n, s[n].hash],
  ),
);
save();
const view = await cf.view();
console.log(`\nwallet ${s.walletAddress}`);
console.log(`balance ${Number(view.stablecoin) / UNITS} tUSDM, budget used ${view.budget.spent / UNITS}/${state.config!.budget.cap / UNITS} this window`);
console.log(`deployment written to ${FILE}`);
