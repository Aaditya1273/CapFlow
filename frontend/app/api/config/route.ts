/** Which network the app talks to, and the deployment committed for it. */
import { existsSync, readFileSync } from "node:fs";

import { network } from "@/lib/server-env";

export const dynamic = "force-dynamic";

export function GET() {
  const file = `../deployments/${network}.json`;
  const deployment = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  return Response.json({
    network,
    explorer: network === "preprod" ? "https://preprod.cardanoscan.io" : null,
    deployment,
  });
}
