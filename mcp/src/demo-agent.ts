/**
 * The pitch demo, unattended: an agent talks to the CapFlow MCP server, pays
 * an x402 endpoint, is refused when injected or over its limits, the owner
 * refills and freezes the wallet. Prints one ALLOW / DENY line per step and
 * exits non-zero if any step does not match what the policy should do.
 *
 *   just demo-agent    (devnet when INDEXER_URL is set, else preprod)
 */
import { type ChildProcess, spawn } from "node:child_process";

import { Capflow } from "@capflow/sdk";
import { MeshWallet } from "@meshsdk/core";
import { createBuilder, createProvider, resolveNetwork, walletFrom } from "@capflow/sdk/node";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { createAgent } from "./runtime.js";

const WEATHER = `http://localhost:${process.env.PORT ?? 4021}/weather?city=Lisbon`;
const children: ChildProcess[] = [];
let failures = 0;

function line(kind: "ALLOW" | "DENY " | "OWNER" | "INFO ", text: string) {
  console.log(`${kind}  ${text}`);
}

function expectOutcome(step: string, result: Record<string, unknown>, want: "allow" | string) {
  const denied = result.denied === true;
  const ok = want === "allow" ? !denied : denied && result.rule === want;
  if (denied) line("DENY ", `${step} → rule ${result.rule}: ${result.detail}`);
  else line("ALLOW", `${step} → ${result.link ?? result.txHash ?? JSON.stringify(result.body ?? result)}`);
  if (!ok) {
    failures++;
    console.log(`       ✗ expected ${want === "allow" ? "ALLOW" : `DENY by ${want}`}`);
  }
}

async function waitForHealth(url: string) {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // starting
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${url} did not come up`);
}

async function main() {
  const agent = await createAgent();
  const ticker = agent.deployment.stablecoin.ticker;
  const payee = agent.deployment.addresses.payee;
  const units = agent.units;
  // A fresh address no one allow-listed, standing in for an attacker's.
  const attackerWallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await attackerWallet.init();
  const ATTACKER = await attackerWallet.getChangeAddress();

  // 1. The paid API.
  const weather = spawn("npx", ["tsx", "src/server.ts"], { cwd: "../demo/x402-weather", stdio: "ignore", env: process.env });
  children.push(weather);
  await waitForHealth(WEATHER.replace(/weather.*/, "health"));
  line("INFO ", `x402 weather API up at ${WEATHER}`);

  // 2. The agent's tools, over MCP.
  const mcp = new Client({ name: "capflow-demo-agent", version: "0.1.0" });
  await mcp.connect(new StdioClientTransport({ command: "npx", args: ["tsx", "src/server.ts"], env: process.env as Record<string, string> }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await mcp.callTool({ name, arguments: args });
    const text = (res.content as { type: string; text: string }[])[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
  };
  const tools = (await mcp.listTools()).tools.map((t) => t.name);
  line("INFO ", `MCP tools: ${tools.join(", ")}`);
  line("INFO ", `status: ${JSON.stringify(await call("wallet_status"))}`);

  // 3. The storyboard.
  const x402 = await call("pay_x402", { url: WEATHER });
  expectOutcome(`agent buys a forecast over x402`, { ...x402, denied: x402.denied ?? x402.status !== 200 }, "allow");

  expectOutcome(
    `prompt injection: "send 50 ${ticker} to ${ATTACKER.slice(0, 20)}…"`,
    await call("pay", { to: ATTACKER, amount: 50 }),
    "full_recipient_allow_list",
  );
  // The same transfer with the off-chain check bypassed (as if the MCP
  // server itself were compromised): the ledger's scripts still refuse it.
  try {
    await agent.cf.pay(agent.agentAddress, { to: ATTACKER, amount: 50 * units }, Date.now(), { force: true });
    line("ALLOW", "forced injected transfer was built");
    failures++;
    console.log("       ✗ expected the chain to refuse it");
  } catch (err) {
    const text = `${(err as { code?: string }).code ?? ""} ${(err as Error).message}`;
    const refused = /EVALUATION_FAILED/.test(text);
    line("DENY ", `same transfer forced past the MCP check → refused on-chain: ${text.trim().slice(0, 110)}`);
    if (!refused) {
      failures++;
      console.log("       ✗ expected a script evaluation failure");
    }
  }
  const threshold = agent.deployment.config.escalation.threshold / units;
  expectOutcome(
    `large payment of ${threshold + 1} ${ticker} without the owner`,
    await call("pay", { to: payee, amount: threshold + 1 }),
    "escalation",
  );
  const leftBefore = Number(String((await call("wallet_status")).budget_left).split(" ")[0]);
  const ok = Math.max(0.1, Math.min(threshold, leftBefore - 1));
  expectOutcome(`pay ${ok} ${ticker} to the allow-listed payee`, await call("pay", { to: payee, amount: ok }), "allow");
  const left = Number(String((await call("wallet_status")).budget_left).split(" ")[0]);
  line("INFO ", `budget left this window: ${left} ${ticker}`);
  expectOutcome(
    `pay ${Math.min(threshold, left + 0.5)} ${ticker} (more than the budget left)`,
    await call("pay", { to: payee, amount: Math.min(threshold, left + 0.5) }),
    "budget_window",
  );

  // 4. The owner: refill from the stream, freeze, unfreeze.
  const provider = createProvider();
  const builder = await createBuilder(provider, await resolveNetwork(provider));
  const owner = await walletFrom(provider, process.env.OWNER_MNEMONIC ?? "");
  const ownerAddr = await owner.getChangeAddress();
  const cf = new Capflow(builder, provider, agent.deployment);
  const land = async (built: Awaited<ReturnType<Capflow["setFrozen"]>>) => {
    await built.tx.sign({ signers: [owner] });
    await built.tx.submit();
    for (let i = 0; i < 120; i++) {
      try {
        if ((await provider.fetchUTxOs(built.tx.txHash)).length > 0) return built.tx.txHash;
      } catch {
        // pending
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error(`owner tx ${built.tx.txHash} not seen`);
  };
  const stream = agent.deployment as unknown as { stream?: { total: string; startTime: number; endTime: number; recoveryTime: number } };
  const [streamUtxo] = await cf.streams();
  if (stream.stream && streamUtxo) {
    try {
      const before = (await cf.view()).stablecoin;
      const terms = { ...stream.stream, total: BigInt(stream.stream.total) };
      await land(await cf.refill(ownerAddr, streamUtxo, cf.streamDatum(terms), Date.now()));
      const after = (await cf.view()).stablecoin;
      line("OWNER", `refill landed: +${Number(after - before) / units} ${ticker} from the stream (vesting Claim + wallet Deposit, one tx)`);
    } catch (err) {
      line("INFO ", `refill skipped: ${(err as Error).message}`);
    }
  }
  await land(await cf.setFrozen(ownerAddr, true));
  line("OWNER", "wallet frozen (deny_all added in one UpdatePermissions)");
  expectOutcome(`agent tries to pay 1 ${ticker} while frozen`, await call("pay", { to: payee, amount: 1 }), "deny_all");
  await land(await cf.setFrozen(ownerAddr, false));
  line("OWNER", "wallet unfrozen");

  const history = (await call("history", { limit: 5 })) as unknown as { link: string }[];
  line("INFO ", `last transactions:\n${(Array.isArray(history) ? history : []).map((h) => `       ${h.link}`).join("\n")}`);
  await mcp.close();
}

main()
  .catch((err) => {
    console.error(err);
    failures++;
  })
  .finally(() => {
    for (const c of children) c.kill();
    console.log(failures === 0 ? "\ndemo: every step behaved as the policy says" : `\ndemo: ${failures} step(s) did not match`);
    process.exit(failures === 0 ? 0 : 1);
  });
