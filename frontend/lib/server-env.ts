/**
 * Server-only configuration. The chain connection follows the cardano-init
 * `.env` seam: INDEXER_URL (local Yaci devnet) wins; otherwise Blockfrost
 * preprod with BLOCKFROST_PROJECT_ID, which never leaves the server.
 */
import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";

try {
  for (const f of ["../.env.local", "../.env", ".env.local"]) {
    if (existsSync(/* turbopackIgnore: true */ f)) loadDotenv({ path: f, override: false });
  }
} catch {
  // No file system (hosted worker): the vars come from the platform.
}

export const indexerUrl = (process.env.INDEXER_URL ?? "").trim().replace(/\/$/, "");
export const network: "devnet" | "preprod" = indexerUrl ? "devnet" : "preprod";

export function upstream(path: string): { url: string; headers: Record<string, string> } {
  if (indexerUrl) return { url: `${indexerUrl}/${path}`, headers: {} };
  const key = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
  if (!key) throw new Error("BLOCKFROST_PROJECT_ID is not set (see .env.example)");
  const base = (process.env.BLOCKFROST_URL ?? "").trim().replace(/\/$/, "") || "https://cardano-preprod.blockfrost.io/api/v0";
  return {
    url: `${base}/${path}`,
    headers: { project_id: key, "dmtr-api-key": key },
  };
}
