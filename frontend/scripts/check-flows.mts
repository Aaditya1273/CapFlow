// Run with the app served against a devnet: INDEXER_URL=… npx next start, then
// INDEXER_URL=… npx tsx scripts/check-flows.mts
// Headless check of the browser flows against the devnet, signing with a
// MeshWallet in place of a CIP-30 extension. Same code path as the pages.
import { MeshWallet, YaciProvider } from "@meshsdk/core";
import { makeCapflow, makeProvider } from "../lib/chain";
import { createWallet, fundStream, refill, setFrozen, type WalletRecord } from "../lib/flows";

const origin = "http://localhost:3000";
const cfg = await (await fetch(`${origin}/api/config`)).json();
const yaci = new YaciProvider("http://localhost:8080/api/v1/", "http://localhost:10000");
const mk = async () => { const w = new MeshWallet({ networkId: 0, fetcher: yaci, submitter: yaci, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } }); await w.init(); return w; };
const owner = await mk(); const agent = await mk();
const ownerAddr = await owner.getChangeAddress();
for (let i = 0; ; i++) { try { await yaci.addressTopup(ownerAddr, "3000"); break; } catch (e) { if (i > 5) throw e; await new Promise(r => setTimeout(r, 2000)); } }
await new Promise(r => setTimeout(r, 4000));
let record: WalletRecord | undefined;
const t0 = Date.now();
record = await createWallet({
  net: "devnet", origin, owner: ownerAddr, signer: owner,
  form: { label: "UI check", agentAddress: await agent.getChangeAddress(), payees: [cfg.deployment.addresses.payee],
    stablecoin: { ...cfg.deployment.stablecoin }, units: 1_000_000, capPerWindow: 10, windowMinutes: 60, escalationAbove: 5, adaPerDay: 40 },
  save: (r) => { record = r; }, progress: (s, d) => console.log(`  ${s}: ${d}`),
});
console.log("created", Object.keys(record.txs).join(","), `${Math.round((Date.now() - t0) / 1000)} s`);
const cf = await makeCapflow("devnet", origin, record);
const v = await cf.view();
console.log("view", { frozen: v.frozen, budget: v.budget, lovelace: v.lovelace });
const provider = makeProvider("devnet", origin);
await setFrozen({ cf, owner: ownerAddr, signer: owner, frozen: true, provider });
console.log("frozen", (await cf.view()).frozen);
await setFrozen({ cf, owner: ownerAddr, signer: owner, frozen: false, provider });
console.log("unfrozen", !(await cf.view()).frozen);
process.exit(0);
