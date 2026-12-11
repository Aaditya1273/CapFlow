# Demo script

Runs against preprod once `deployments/preprod.json` exists; against the devnet
when `INDEXER_URL` is set. About three minutes.

## Setup, before recording

```bash
just frontend        # owner dashboard on :3000, connect Eternl/Lace on preprod
just weather         # x402 weather API on :4021
just mcp             # optional: attach any MCP client to inspect the tools
```

## Sequence

1. **Dashboard.** Show the budget meter, payees, stream, and the freeze switch.
2. **`just demo-agent`.** Read each line as it prints:
   - `ALLOW agent buys a forecast over x402`: the wallet, not the agent key, is the payer.
   - `DENY prompt injection … full_recipient_allow_list`: the MCP server refuses.
   - `DENY same transfer forced past the MCP check → refused on-chain`: the ledger refuses.
   - `DENY large payment … escalation`.
   - `ALLOW pay … to the allow-listed payee`, then `DENY … budget_window`.
   - `OWNER refill landed`: one transaction, vesting Claim plus wallet Deposit.
   - `OWNER wallet frozen`, `DENY … deny_all`, `OWNER wallet unfrozen`.
3. **Dashboard again.** Budget meter moved; recent activity lists the transactions with explorer links.
4. **Flip the freeze switch** from the dashboard and show the next agent payment denied.

## If something fails live

- `wallet_status` shows `frozen: true`: unfreeze from the dashboard.
- Budget is used up: wait for the window, or show `window_resets_at`.
- Devnet instead of preprod: the same sequence, explorer links read `devnet:<hash>`.
