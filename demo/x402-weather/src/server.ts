/**
 * A tiny paid API for the CapFlow demo: `GET /weather` answers 402 with a
 * Cardano price, and returns a (fake) forecast once paid in the test
 * stablecoin through x402's `exact` scheme.
 *
 * Facilitator mode: **local** (in-process `x402Facilitator`). The stock
 * Cardano facilitator rejects any transaction that withdraws rewards or
 * spends a script input unless it is given a phase-1 validator, and every
 * CapFlow payment does both (a smart-wallet spend plus withdraw-0 spender
 * scripts). `capflowPhase1` below supplies one that is sufficient for
 * CapFlow-shaped transactions: a Plutus dry-run through the provider plus
 * structural checks (zero-amount withdrawals only; no mint, certificate or
 * governance action). It is not a complete ledger phase-1 validator; the
 * node enforces everything else when `settle()` broadcasts.
 *
 * Env (read from ../../.env.local and ../../.env):
 *   INDEXER_URL (Yaci devnet) or BLOCKFROST_PROJECT_ID (preprod)
 *   CAPFLOW_DEPLOYMENT  path to the deployment JSON (default: by network)
 *   PORT                default 4021
 */
import { existsSync, readFileSync } from "node:fs";

import { x402Facilitator } from "@x402/core/facilitator";
import type {
  PaymentPayload,
  PaymentRequirements,
  SettleResponse,
  SupportedResponse,
  VerifyResponse,
} from "@x402/core/types";
import { x402ResourceServer } from "@x402/core/server";
import { type CardanoUtxoSnapshot, type FacilitatorCardanoSigner, toFacilitatorCardanoSigner } from "@x402/cardano";
import { ExactCardanoScheme as ExactCardanoFacilitator } from "@x402/cardano/exact/facilitator";
import { ExactCardanoScheme as ExactCardanoServer } from "@x402/cardano/exact/server";
import { paymentMiddleware } from "@x402/express";
import { config as loadDotenv } from "dotenv";
import express from "express";

for (const f of ["../../.env.local", "../../.env"]) if (existsSync(f)) loadDotenv({ path: f, override: false });

const NETWORK = "cardano:preprod" as const;
const devnet = (process.env.INDEXER_URL ?? "").trim() !== "";
const deploymentFile =
  process.env.CAPFLOW_DEPLOYMENT ?? `../../deployments/${devnet ? "devnet" : "preprod"}.json`;
const deployment = JSON.parse(readFileSync(deploymentFile, "utf8")) as {
  stablecoin: { policy: string; name: string; ticker: string };
  addresses: { payee: string };
};
const asset = `${deployment.stablecoin.policy}.${deployment.stablecoin.name}`;
const PRICE = process.env.WEATHER_PRICE ?? "500000"; // 0.5 tUSDM (6 decimals)

// Yaci Store serves a Blockfrost-compatible API, so one provider shape covers both.
const provider = devnet
  ? { blockfrost: { baseUrl: process.env.INDEXER_URL!.replace(/\/$/, "") }, requestTimeoutMs: 30_000 }
  : {
      blockfrost: {
        baseUrl: (process.env.BLOCKFROST_URL ?? "").trim().replace(/\/$/, "") || "https://cardano-preprod.blockfrost.io/api/v0",
        projectId: process.env.BLOCKFROST_PROJECT_ID,
      },
      requestTimeoutMs: 30_000,
    };

const reference = toFacilitatorCardanoSigner({ network: NETWORK, provider, awaitConfirmation: true });

/** See the module comment: sufficient for CapFlow transactions, not a full ledger check. */
async function capflowPhase1(txBase64: string, network: string): Promise<void> {
  const { Transaction } = await import("@evolution-sdk/evolution");
  const tx = Transaction.fromCBORHex(Buffer.from(txBase64, "base64").toString("hex"));
  const body = tx.body as unknown as Record<string, unknown>;
  for (const field of ["mint", "certificates", "proposalProcedures", "votingProcedures", "donation"]) {
    const v = body[field];
    if (v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0)) {
      throw new Error(`capflow phase-1: unexpected ${field}`);
    }
  }
  const withdrawals = body.withdrawals as { withdrawals?: Map<unknown, bigint> } | undefined;
  for (const amount of withdrawals?.withdrawals?.values() ?? []) {
    if (BigInt(amount) !== 0n) throw new Error("capflow phase-1: non-zero withdrawal");
  }
  if (!reference.evaluateTransaction) throw new Error("capflow phase-1: no script evaluator");
  await reference.evaluateTransaction(txBase64, network);
}

/**
 * x402 knows public networks only: its reference signer turns the wall clock
 * into a slot with preprod's genesis. A Yaci devnet has its own genesis, so
 * on a devnet compute the slot from the devnet's (1 s slots, as Yaci uses).
 */
async function devnetSlot(): Promise<bigint> {
  const tip = (await (await fetch(`${process.env.INDEXER_URL!.replace(/\/$/, "")}/blocks/latest`)).json()) as {
    slot: number;
    time: number;
  };
  const zeroTime = tip.time * 1000 - tip.slot * 1000;
  return BigInt(Math.floor((Date.now() - zeroTime) / 1000));
}

/** With X402_DEBUG set, log why a facilitator chain call failed. */
function traced<T extends object>(target: T): T {
  if (!process.env.X402_DEBUG) return target;
  return new Proxy(target, {
    get(obj, key) {
      const value = Reflect.get(obj, key);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const out = value.apply(obj, args);
        if (!(out instanceof Promise)) return out;
        return out.catch((err: Error & { cause?: unknown }) => {
          console.error(`[x402] ${String(key)}(${String(args[0]).slice(0, 80)}) failed:`, err.message, err.cause ?? "");
          throw err;
        });
      };
    },
  });
}

/**
 * The reference signer's UTxO lookup decodes Blockfrost responses strictly,
 * and Yaci Store's (Blockfrost-compatible) answers do not pass it. On a
 * devnet, read the UTxO straight from Yaci instead. Wallet UTxOs are script
 * outputs, so no payment key hash is reported.
 */
async function devnetUtxo(ref: string): Promise<CardanoUtxoSnapshot> {
  const base = process.env.INDEXER_URL!.replace(/\/$/, "");
  const [txHash, index] = ref.split("#");
  const res = await fetch(`${base}/txs/${txHash}/utxos`);
  if (!res.ok) return { exists: false };
  const out = ((await res.json()) as { outputs: { output_index: number; address: string; amount: { unit: string; quantity: string }[] }[] })
    .outputs.find((o) => Number(o.output_index) === Number(index));
  if (!out) return { exists: false };
  const unspent = (await (await fetch(`${base}/addresses/${out.address}/utxos`)).json()) as {
    tx_hash: string;
    output_index: number;
  }[];
  const assets: Record<string, bigint> = {};
  let coin = 0n;
  for (const a of out.amount) {
    if (a.unit === "lovelace") coin = BigInt(a.quantity);
    else assets[`${a.unit.slice(0, 56)}.${a.unit.slice(56)}`] = BigInt(a.quantity);
  }
  return {
    exists: unspent.some((u) => u.tx_hash === txHash && Number(u.output_index) === Number(index)),
    address: out.address,
    coin,
    assets,
  };
}

const signer: FacilitatorCardanoSigner = {
  ...traced(reference),
  validatePhase1Transaction: capflowPhase1,
  ...(devnet ? { getCurrentSlot: devnetSlot, getUtxo: devnetUtxo } : {}),
};
const facilitator = new x402Facilitator().register(NETWORK, new ExactCardanoFacilitator(signer));

// The resource server talks to the in-process facilitator through the same
// interface it would use over HTTP.
const localFacilitator = {
  verify: (p: PaymentPayload, r: PaymentRequirements): Promise<VerifyResponse> => facilitator.verify(p, r),
  settle: (p: PaymentPayload, r: PaymentRequirements): Promise<SettleResponse> => facilitator.settle(p, r),
  getSupported: async (): Promise<SupportedResponse> => facilitator.getSupported() as SupportedResponse,
};

const server = new x402ResourceServer(localFacilitator).register(NETWORK, new ExactCardanoServer());

const app = express();
app.use(
  paymentMiddleware(
    {
      "GET /weather": {
        accepts: {
          scheme: "exact",
          network: NETWORK,
          payTo: deployment.addresses.payee,
          price: { amount: PRICE, asset },
          maxTimeoutSeconds: 600,
          extra: { confirmationPolicy: { l1Confirmations: 0 } },
        },
        description: `Weather forecast, ${Number(PRICE) / 1e6} ${deployment.stablecoin.ticker}`,
        mimeType: "application/json",
      },
    },
    server,
  ),
);

app.get("/weather", (req, res) => {
  const city = String(req.query.city ?? "Lisbon");
  // Fake data: the demo is about the payment, not the forecast.
  res.json({ city, forecast: "sunny", high_c: 21, low_c: 14, paid: true });
});

app.get("/health", (_req, res) => {
  res.json({ ok: true, network: devnet ? "devnet" : "preprod", payTo: deployment.addresses.payee, asset, price: PRICE });
});

const port = Number(process.env.PORT ?? 4021);
app.listen(port, () => {
  console.log(`x402 weather on http://localhost:${port}/weather (${devnet ? "devnet" : "preprod"}, local facilitator)`);
  console.log(`price ${PRICE} of ${asset} → ${deployment.addresses.payee}`);
});
