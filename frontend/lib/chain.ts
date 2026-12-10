/**
 * Browser-safe chain access: every request goes through this app's
 * `/api/chain` proxy, so no provider key reaches the page.
 */
import {
  Capflow,
  type Deployment,
} from "@capflow/sdk";
import {
  BlockfrostProvider,
  customNetwork,
  type NetworkInput,
  TxBuilder,
  YaciProvider,
} from "@meshsdk/core";

export type Net = "devnet" | "preprod";
export type Provider = BlockfrostProvider | YaciProvider;

export function makeProvider(net: Net, origin: string): Provider {
  const base = `${origin}/api/chain`;
  return net === "devnet" ? new YaciProvider(`${base}/`) : new BlockfrostProvider(base);
}

/** A Yaci devnet has its own genesis: derive its slot clock from the tip. */
async function networkInput(net: Net, origin: string): Promise<NetworkInput> {
  if (net === "preprod") return "preprod";
  const tip = (await (await fetch(`${origin}/api/chain/blocks/latest`)).json()) as { slot: number; time: number };
  return customNetwork({
    name: "devnet",
    systemStart: tip.time * 1000 - tip.slot * 1000,
    slotLengthMs: 1000,
    epochLength: 432000,
  });
}

export async function makeBuilder(net: Net, origin: string, provider: Provider): Promise<TxBuilder> {
  return new TxBuilder({ network: await networkInput(net, origin), provider: provider as never });
}

export async function makeCapflow(net: Net, origin: string, deployment: Deployment): Promise<Capflow> {
  const provider = makeProvider(net, origin);
  return new Capflow(await makeBuilder(net, origin, provider), provider, deployment);
}

export async function waitForTx(provider: Provider, txHash: string, onTick?: () => void): Promise<void> {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await provider.fetchUTxOs(txHash)).length > 0) return;
    } catch {
      // not indexed yet
    }
    onTick?.();
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Transaction ${txHash.slice(0, 12)}… did not appear on-chain within 5 minutes.`);
}
