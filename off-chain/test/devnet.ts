/**
 * Devnet helpers for the CapFlow e2e suite. Adapted from the ContractsLibrary
 * MeshJS e2e harness (`offchain/meshjs/e2e/src/devnet.ts`, Apache-2.0):
 * faucet top-ups with retry and polling for inclusion.
 */
import { deserializeAddress, MeshWallet, YaciProvider } from "@meshsdk/core";

export const STORE_URL = (process.env.INDEXER_URL ?? "http://localhost:8080/api/v1/").trim();
export const ADMIN_URL = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function devnetReachable(): Promise<boolean> {
  if ((process.env.INDEXER_URL ?? "").trim() === "") return false;
  try {
    const res = await fetch(`${STORE_URL}blocks/latest`, { signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}

export interface Account {
  wallet: MeshWallet;
  address: string;
  keyHash: string;
}

export async function fundedAccount(provider: YaciProvider, topups: number[]): Promise<Account> {
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const ada of topups) {
    for (let attempt = 1; ; attempt++) {
      try {
        await provider.addressTopup(address, String(ada));
        break;
      } catch (err) {
        if (attempt >= 5) throw err;
        await sleep(1500 * attempt);
      }
    }
  }
  for (let i = 0; i < 60; i++) {
    if ((await provider.fetchAddressUTxOs(address)).length >= topups.length) break;
    await sleep(1000);
  }
  return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
}

/** Wait until the outputs of `txHash` are indexed. */
export async function waitForTx(provider: YaciProvider, txHash: string): Promise<void> {
  for (let i = 0; i < 90; i++) {
    try {
      if ((await provider.fetchUTxOs(txHash)).length > 0) return;
    } catch {
      // not indexed yet
    }
    await sleep(1000);
  }
  throw new Error(`tx ${txHash} not on-chain after 90 s`);
}

export async function chainNowMs(): Promise<number> {
  const res = await fetch(`${STORE_URL}blocks/latest`);
  const block = (await res.json()) as { time: number };
  return block.time * 1000;
}

export async function waitUntilChainTime(targetMs: number): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if ((await chainNowMs()) >= targetMs) return;
    await sleep(1000);
  }
  throw new Error(`devnet clock did not reach ${targetMs}`);
}
