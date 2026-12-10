/**
 * Generate the owner, agent and payee keys for a CapFlow deployment and
 * append them to the gitignored ../.env.local. Keys already there are kept.
 * Prints only addresses, never the mnemonics.
 *
 *   npx tsx scripts/keys.ts
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";

import { MeshWallet } from "@meshsdk/core";

const FILE = "../.env.local";
const ROLES = ["OWNER", "AGENT", "PAYEE"] as const;

const existing = existsSync(FILE) ? readFileSync(FILE, "utf8") : "";
for (const role of ROLES) {
  const key = `${role}_MNEMONIC`;
  let words = new RegExp(`^${key}=(.+)$`, "m").exec(existing)?.[1]?.trim();
  if (!words) {
    words = (MeshWallet.brew() as string[]).join(" ");
    appendFileSync(FILE, `${key}=${words}\n`);
  }
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: words.split(" ") } });
  await wallet.init();
  console.log(`${role.padEnd(5)} ${await wallet.getChangeAddress()}`);
}
console.log(`\nMnemonics are in ${FILE} (gitignored). Fund OWNER and AGENT with tADA:`);
console.log("https://docs.cardano.org/cardano-testnets/tools/faucet (network: preprod)");
