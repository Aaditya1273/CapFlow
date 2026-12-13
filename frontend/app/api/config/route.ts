/** Which network the app talks to, and the deployment committed for it. */
import { network } from "@/lib/server-env";
import preprod from "../../../../deployments/preprod.json";

export const dynamic = "force-dynamic";

export async function GET() {
  // Preprod is committed and bundled; a devnet deployment is read from disk at runtime.
  let deployment: unknown = preprod;
  if (network === "devnet") {
    try {
      const { existsSync, readFileSync } = await import("node:fs");
      const file = "../deployments/devnet.json";
      deployment = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
    } catch {
      deployment = null;
    }
  }
  return Response.json({
    network,
    explorer: network === "preprod" ? "https://preprod.cardanoscan.io" : null,
    deployment,
  });
}
