/**
 * Pass-through to the chain indexer (Blockfrost preprod or a Yaci devnet) so
 * the browser can read the chain and submit transactions without seeing the
 * Blockfrost key.
 */
import { upstream } from "@/lib/server-env";

/**
 * The browser needs reads and transaction submission only. Everything else is
 * refused so a hosted dashboard cannot be used to spend the provider key on
 * arbitrary requests.
 */
function allowed(method: string, path: string[]): boolean {
  if (method === "GET") return true;
  return method === "POST" && path.join("/") === "tx/submit";
}

async function forward(req: Request, path: string[]): Promise<Response> {
  if (!allowed(req.method, path)) {
    return Response.json({ error: "only GET and POST tx/submit pass through this proxy" }, { status: 405 });
  }
  const search = new URL(req.url).search;
  let target;
  try {
    target = upstream(path.join("/") + search);
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 503 });
  }
  const init: RequestInit = { method: req.method, headers: { ...target.headers } };
  const type = req.headers.get("content-type");
  if (type) (init.headers as Record<string, string>)["content-type"] = type;
  if (req.method !== "GET" && req.method !== "HEAD") init.body = await req.arrayBuffer();
  const res = await fetch(target.url, init);
  return new Response(res.body, {
    status: res.status,
    headers: { "content-type": res.headers.get("content-type") ?? "application/json" },
  });
}

type Ctx = { params: Promise<{ path: string[] }> };
export async function GET(req: Request, ctx: Ctx) {
  return forward(req, (await ctx.params).path);
}
export async function POST(req: Request, ctx: Ctx) {
  return forward(req, (await ctx.params).path);
}
