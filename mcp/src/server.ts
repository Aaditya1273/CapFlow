/**
 * CapFlow MCP server (stdio). Tools:
 *   wallet_status  balance, budget used/left, window reset, frozen
 *   policy_get     the limits the chain enforces on this wallet
 *   pay            pay an allow-listed address in the stablecoin
 *   pay_x402       fetch a URL, paying its x402 402 from the CapFlow wallet
 *   history        recent wallet transactions with explorer links
 *
 * A refused payment returns `{ denied: true, rule, detail }` (the off-chain
 * mirror of the on-chain rule that would reject it), not an exception.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { createAgent, toDenial } from "./runtime.js";

const agent = await createAgent();
const server = new McpServer({ name: "capflow", version: "0.1.0" });

const json = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

server.registerTool(
  "wallet_status",
  { description: "Balance, budget used and left in the current window, when it resets, and whether the owner froze the wallet." },
  async () => json(await agent.status()),
);

server.registerTool(
  "policy_get",
  { description: "The spending policy the Cardano ledger enforces on this wallet: budget, payees, escalation threshold, ADA allowance." },
  async () => json(agent.policy()),
);

server.registerTool(
  "pay",
  {
    description:
      "Pay an allow-listed address in the wallet's stablecoin. `amount` is in whole stablecoin units (e.g. 1.5). Returns the transaction hash, or { denied, rule, detail } if the policy refuses it.",
    inputSchema: { to: z.string().describe("bech32 address"), amount: z.number().positive() },
  },
  async ({ to, amount }) => {
    try {
      const { txHash, preview } = await agent.pay(to, Math.round(amount * agent.units));
      return json({ ok: true, txHash, link: agent.explorer(txHash), checked: preview });
    } catch (err) {
      return json(toDenial(err));
    }
  },
);

server.registerTool(
  "pay_x402",
  {
    description:
      "GET (or POST) a URL that may answer HTTP 402; pays the x402 price from the CapFlow wallet and returns the response body. A refused payment returns { denied, rule, detail }.",
    inputSchema: {
      url: z.string().url(),
      method: z.enum(["GET", "POST"]).optional(),
      body: z.string().optional(),
    },
  },
  async ({ url, method, body }) => {
    try {
      const res = await agent.payX402(url, method ? { method, body } : undefined);
      return json(res);
    } catch (err) {
      return json(toDenial(err));
    }
  },
);

server.registerTool(
  "history",
  {
    description: "Recent transactions of the wallet (payments, refills, owner actions) with explorer links.",
    inputSchema: { limit: z.number().int().min(1).max(50).optional() },
  },
  async ({ limit }) => json(await agent.history(limit ?? 20)),
);

await server.connect(new StdioServerTransport());
