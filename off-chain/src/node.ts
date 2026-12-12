/**
 * Node-only helpers: read configuration from the environment and wire up a
 * provider, a network and Mesh wallets. Frontends import the package root and
 * bring their own CIP-30 wallet.
 *
 * Connection, by precedence (the cardano-init `.env` seam first):
 *   - INDEXER_URL set: a local Yaci devnet (YACI_ADMIN_URL enables its faucet);
 *   - BLOCKFROST_URL set: that Blockfrost-compatible host, keyed by BLOCKFROST_PROJECT_ID;
 *   - BLOCKFROST_PROJECT_ID set: Blockfrost for CARDANO_NETWORK;
 *   - KOIOS_URL set: Koios.
 */
import { existsSync } from "node:fs";

import {
  BlockfrostProvider,
  customNetwork,
  type IFetcher,
  type ISubmitter,
  KoiosProvider,
  MeshWallet,
  type NetworkInput,
  TxBuilder,
  YaciProvider,
} from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";

export type Network = "preview" | "preprod" | "mainnet";
export type ChainProvider = BlockfrostProvider | KoiosProvider | YaciProvider;

/** Load ../.env.local (secrets), ../.env (shared seam), then local files; never replaces set vars. */
export function loadEnvFiles(files = ["../.env.local", "../.env", ".env.local", ".env"]): void {
  for (const path of files) if (existsSync(path)) loadDotenv({ path, override: false });
}

export function networkName(): Network {
  const n = (process.env.CARDANO_NETWORK ?? "preprod").trim() as Network;
  if (n === "mainnet") {
    // Every builder in this repo derives addresses with network id 0, and the
    // library contracts are pre-audit.
    throw new Error("CARDANO_NETWORK=mainnet is not supported: CapFlow runs on preprod/preview only");
  }
  if (!["preview", "preprod"].includes(n)) {
    throw new Error(`CARDANO_NETWORK must be preview or preprod (got ${n})`);
  }
  return n;
}

export function isDevnet(): boolean {
  return (process.env.INDEXER_URL ?? "").trim() !== "";
}

export function createProvider(): ChainProvider {
  const indexer = (process.env.INDEXER_URL ?? "").trim();
  if (indexer) {
    const admin = (process.env.YACI_ADMIN_URL ?? "").trim();
    return admin ? new YaciProvider(indexer, admin) : new YaciProvider(indexer);
  }
  const blockfrost = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
  const blockfrostUrl = (process.env.BLOCKFROST_URL ?? "").trim().replace(/\/$/, "");
  if (blockfrostUrl) {
    // A Blockfrost-compatible host (e.g. a Demeter port). Mesh's URL form sends
    // no auth header, so attach the key under both names such hosts accept.
    const p = new BlockfrostProvider(blockfrostUrl);
    if (blockfrost) {
      const headers = (p as unknown as { _axiosInstance: { defaults: { headers: { common: Record<string, string> } } } })
        ._axiosInstance.defaults.headers.common;
      headers.project_id = blockfrost;
      headers["dmtr-api-key"] = blockfrost;
    }
    return p;
  }
  if (blockfrost) return new BlockfrostProvider(blockfrost);
  const koios = (process.env.KOIOS_URL ?? "").trim();
  if (koios) {
    const net = networkName();
    return new KoiosProvider(net === "preprod" ? "preprod" : "preview");
  }
  throw new Error(
    "No chain provider: set BLOCKFROST_PROJECT_ID or KOIOS_URL (preprod), or INDEXER_URL (local devnet).",
  );
}

/**
 * The network to build for. A public network by name; a Yaci devnet as a
 * `customNetwork` whose slot clock is derived from its latest block (1 s
 * slots), because each devnet starts from its own genesis.
 */
export async function resolveNetwork(provider: ChainProvider): Promise<NetworkInput> {
  if (!(provider instanceof YaciProvider)) return networkName();
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    systemStart: time * 1000 - slot * 1000,
    slotLengthMs: 1000,
    epochLength: 432000,
  });
}

export async function createBuilder(
  provider: IFetcher & ISubmitter,
  network: NetworkInput,
): Promise<TxBuilder> {
  return new TxBuilder({ network, provider: provider as never });
}

/** A Mesh wallet from a space-separated mnemonic or a bech32 root key. */
export async function walletFrom(
  provider: ChainProvider,
  secret: string,
  networkId: 0 | 1 = 0,
): Promise<MeshWallet> {
  const trimmed = secret.trim();
  const key = trimmed.startsWith("xprv")
    ? ({ type: "root", bech32: trimmed } as const)
    : ({ type: "mnemonic", words: trimmed.split(/\s+/) } as const);
  const wallet = new MeshWallet({ networkId, fetcher: provider, submitter: provider, key });
  await wallet.init();
  return wallet;
}
