/**
 * The agent's side of CapFlow: a CapFlow client bound to one deployment, the
 * agent's key, and the tool logic the MCP server exposes. The agent key lives
 * only in this process (AGENT_MNEMONIC); it is never sent anywhere except as
 * signatures on transactions.
 */
import { readFileSync } from "node:fs";

import {
  Capflow,
  type Decision,
  type Deployment,
} from "@capflow/sdk";
import {
  createBuilder,
  createProvider,
  isDevnet,
  loadEnvFiles,
  networkName,
  resolveNetwork,
  walletFrom,
} from "@capflow/sdk/node";
import { KoiosProvider } from "@meshsdk/core";
import type { ClientCardanoSigner } from "@x402/cardano";
import { ExactCardanoScheme } from "@x402/cardano/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";

export const X402_NETWORK = "cardano:preprod" as const;

interface DeploymentFile extends Deployment {
  network: string;
  stablecoin: { policy: string; name: string; ticker: string };
  addresses: Record<string, string>;
}

export type Denial = Extract<Decision, { denied: true }>;

/** Thrown by `pay` when the off-chain policy check refuses a payment. */
export class PolicyDenied extends Error {
  constructor(readonly denial: Denial) {
    super(`${denial.rule}: ${denial.detail}`);
  }
}

export interface Agent {
  cf: Capflow;
  deployment: DeploymentFile;
  agentAddress: string;
  units: number;
  explorer: (txHash: string) => string;
  status(): Promise<Record<string, unknown>>;
  policy(): Record<string, unknown>;
  pay(to: string, amount: number): Promise<{ txHash: string; preview: string[] }>;
  payX402(url: string, init?: RequestInit): Promise<{ status: number; body: unknown; payment?: unknown }>;
  history(limit?: number): Promise<{ txHash: string; time?: number; link: string }[]>;
}

export async function createAgent(): Promise<Agent> {
  // Run from mcp/: the env files and deployments sit one level up.
  loadEnvFiles(["../.env.local", "../.env"]);
  const label = isDevnet() ? "devnet" : networkName();
  const file = process.env.CAPFLOW_DEPLOYMENT ?? `../deployments/${label}.json`;
  const deployment = JSON.parse(readFileSync(file, "utf8")) as DeploymentFile;
  const provider = createProvider();
  const builder = await createBuilder(provider, await resolveNetwork(provider));
  const cf = new Capflow(builder, provider, deployment);
  const secret = (process.env.AGENT_MNEMONIC ?? "").trim();
  if (!secret) throw new Error("AGENT_MNEMONIC is not set (see .env.example)");
  const wallet = await walletFrom(provider, secret);
  const agentAddress = await wallet.getChangeAddress();
  const units = 1_000_000;
  const ticker = deployment.stablecoin.ticker;
  const explorer = (h: string) =>
    label === "devnet" ? `devnet:${h}` : `https://preprod.cardanoscan.io/transaction/${h}`;

  async function pay(to: string, amount: number) {
    const now = Date.now();
    const decision = await cf.check({ to, amount }, now);
    if (decision.denied) throw new PolicyDenied(decision);
    const built = await cf.pay(agentAddress, { to, amount }, now);
    await built.tx.sign({ signers: [wallet] });
    await built.tx.submit();
    await landed(built.tx.txHash);
    return { txHash: built.tx.txHash, preview: built.preview };
  }

  /** Wait until the transaction's outputs are indexed (the next spend needs the new wallet UTxO). */
  async function landed(txHash: string): Promise<void> {
    for (let i = 0; i < 120; i++) {
      try {
        if ((await provider.fetchUTxOs(txHash)).length > 0) return;
      } catch {
        // not indexed yet
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error(`transaction ${txHash} not seen on-chain after 4 minutes`);
  }

  /** x402 payer: builds a CapFlow wallet spend and signs it; never broadcasts. */
  const signer: ClientCardanoSigner = {
    getAddress: () => cf.scripts.walletAddress,
    async buildAndSignPaymentTransaction(input) {
      const unit = `${deployment.stablecoin.policy}.${deployment.stablecoin.name}`;
      if (input.asset !== unit) {
        throw new PolicyDenied({
          denied: true,
          rule: "asset_allow_list",
          detail: `endpoint asks for ${input.asset}; this wallet only pays ${ticker}`,
        });
      }
      const amount = Number(input.amount);
      const now = Date.now();
      const decision = await cf.check({ to: input.payTo, amount }, now);
      if (decision.denied) throw new PolicyDenied(decision);
      const view = await cf.view();
      const built = await cf.pay(agentAddress, { to: input.payTo, amount }, now);
      await built.tx.sign({ signers: [wallet] });
      const signed = built.tx.signedTx;
      if (!signed) throw new Error("agent signature missing on the payment transaction");
      return {
        // `tx` is the unsigned body; `signedTx` carries the agent's witness.
        transaction: Buffer.from(signed, "hex").toString("base64"),
        nonce: `${view.utxo.input.txHash}#${view.utxo.input.outputIndex}`,
      };
    },
  };
  const client = new x402Client()
    .register(X402_NETWORK, new ExactCardanoScheme(signer))
    // The x402 client's own default cap knows only mainstream assets; CapFlow's
    // on-chain policy is the spending control here, so allow the wallet's
    // stablecoin up to one budget window per payment.
    .setSpendControls({
      allowedAssets: [
        {
          network: X402_NETWORK,
          asset: `${deployment.stablecoin.policy}.${deployment.stablecoin.name}`,
          maxAmountPerPayment: String(deployment.config.budget.cap),
        },
      ],
    });
  const paidFetch = wrapFetchWithPayment(fetch, client);

  return {
    cf,
    deployment,
    agentAddress,
    units,
    explorer,
    async status() {
      const v = await cf.view();
      const { windowMs, cap } = deployment.config.budget;
      const windowOver = Date.now() - 30_000 >= v.budget.windowStart + windowMs;
      const used = windowOver ? 0 : v.budget.spent;
      return {
        wallet: cf.scripts.walletAddress,
        frozen: v.frozen,
        balance: `${Number(v.stablecoin) / units} ${ticker}`,
        budget_used: `${used / units} of ${cap / units} ${ticker} this window`,
        budget_left: `${(cap - used) / units} ${ticker}`,
        window_resets_at: windowOver ? "now (next payment opens a new window)" : new Date(v.budget.windowStart + windowMs).toISOString(),
        ada_balance: `${Number(v.lovelace) / 1e6} ADA`,
      };
    },
    policy() {
      const c = deployment.config;
      return {
        stablecoin: `${ticker} (${c.stablecoin.policy}.${c.stablecoin.name})`,
        budget: `${c.budget.cap / units} ${ticker} per ${c.budget.windowMs / 60_000} min window`,
        escalation: `payments above ${c.escalation.threshold / units} ${ticker} need an owner co-signature`,
        payees: c.payees,
        ada_allowance: `${c.ada.maxSpend / 1e6} ADA of fees and min-UTxO per ${c.ada.intervalMs / 3_600_000} h`,
        enforced_by: "Cardano ledger (delegated spender scripts on a ContractsLibrary smart wallet)",
      };
    },
    pay,
    async payX402(url, init) {
      const res = await paidFetch(url, init);
      const text = await res.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        // not JSON
      }
      const header = res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
      let payment: unknown;
      if (header) {
        try {
          payment = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
        } catch {
          payment = header;
        }
      }
      return { status: res.status, body, payment };
    },
    async history(limit = 20) {
      if (provider instanceof KoiosProvider) {
        throw new Error("history needs a Blockfrost-compatible provider (BLOCKFROST_PROJECT_ID or a devnet INDEXER_URL)");
      }
      const rows = (await (provider as { get(p: string): Promise<unknown> }).get(
        `addresses/${cf.scripts.walletAddress}/transactions?order=desc&count=${limit}`,
      )) as { tx_hash: string; block_time?: number }[];
      return rows.map((r) => ({ txHash: r.tx_hash, time: r.block_time, link: explorer(r.tx_hash) }));
    },
  };
}

/** Turn any error from a tool into the machine-readable shape agents get. */
export function toDenial(err: unknown): Record<string, unknown> {
  if (err instanceof PolicyDenied) return { ...err.denial };
  const cause = (err as { cause?: unknown })?.cause;
  if (cause instanceof PolicyDenied) return { ...cause.denial };
  const message = err instanceof Error ? err.message : String(err);
  return { denied: true, rule: "chain", detail: message };
}
