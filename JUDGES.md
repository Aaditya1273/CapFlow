# For judges

Everything on this page can be checked in a few minutes from a terminal or a browser.
Read-only checks need no keys. Everything runs on Cardano **preprod**.

## 1. Thirty-second version

- **Problem.** An AI agent that holds a wallet key can be talked into spending it. OWASP lists
  prompt injection (LLM01) and excessive agency (LLM06) in its Top 10 for LLM applications; a
  policy that lives in the agent's own software is exactly what those attacks bypass.
- **What CapFlow does.** The owner gives the agent a ContractsLibrary smart wallet whose spending
  policy is checked by the Cardano ledger itself: a budget per time window, a payee allow-list,
  stablecoin only, an owner co-sign above a threshold, a one-transaction freeze, and a vesting
  stream that refills the budget. The agent spends through an MCP server, including x402
  (HTTP 402) endpoints.
- **Live:** https://capflow.zen-web.workers.dev (owner dashboard, reads the preprod deployment).
- **Built on:** the [`cardano-init`](https://github.com/input-output-hk/cardano-init) scaffold
  (first commit, untouched) and [ContractsLibrary](https://github.com/input-output-hk/contracts-library) v0.2.0.

## 2. Claim-to-code evidence matrix

| Claim | Code | Verify it |
|---|---|---|
| Budget per window is enforced on-chain | `on-chain/validators/budget_window.ak`, `on-chain/lib/capflow/budget.ak` | `just test-on-chain`: `budget_over_cap_fails`, `budget_accumulates_within_window` in `budget.test.ak` |
| A backdated validity range cannot reset the window early | `budget.ak` (window anchored at the **upper** bound) | `budget_backdated_lower_cannot_reset`, `budget_range_longer_than_window_fails` in `budget.test.ak`; rationale in [`spec/PROTOCOL.md`](spec/PROTOCOL.md) §5.1 |
| Payments above a threshold need the owner's signature | `on-chain/validators/escalation.ak`, `on-chain/lib/capflow/escalation.ak` | `escalation_above_threshold_needs_owner`, `escalation_above_threshold_with_owner_ok` in `escalation.test.ak`; devnet e2e `escalation without owner is rejected` |
| The owner can freeze the wallet in one transaction | `on-chain/validators/deny_all.ak` | `deny_all_rejects_withdraw`; devnet e2e `pay while frozen is rejected, and works again after unfreeze` |
| Refills from the vesting stream can only land in the wallet | `on-chain/validators/refill_gate.ak`, `on-chain/lib/capflow/refill.ak` | `refill_claim_elsewhere_fails`, `refill_two_streams_one_deposit_fails`, `refill_fake_continuation_not_counted` in `refill.test.ak`; devnet e2e `diverted refill is rejected` |
| Payee allow-list, stablecoin-only, ADA cap and deposit filter come from ContractsLibrary | `off-chain/src/scripts.ts` (library scripts imported from `@contracts-library/meshjs`) | devnet e2e `pay to a non-allow-listed address is rejected`, `agent change output is rejected`, `depositing a junk token is rejected` |
| Every attack is refused by the *named* script, not just "some" script | `off-chain/test/capflow.e2e.test.ts` | each rejection test asserts which `Reward[i]` failed; `just test-integration` runs them on a throwaway Yaci devnet |
| 41 Aiken tests, including property tests | `on-chain/lib/capflow/*.test.ak`, `on-chain/validators/deny_all.ak` | `grep -c '^test ' on-chain/lib/capflow/*.test.ak on-chain/validators/deny_all.ak` sums to 41; `just test-on-chain` |
| The MCP pre-check agrees with the on-chain rules | `off-chain/src/policy.ts` (`checkPayment`, `nextBudgetState`, `nextAdaState`) | `off-chain/test/policy.test.ts` mirrors the Aiken cases; `just test-off-chain` |
| The agent spends through MCP | `mcp/src/server.ts` tools `wallet_status`, `policy_get`, `pay`, `pay_x402`, `history` | `just mcp` starts the server; `just demo-agent` drives it end to end |
| x402 (HTTP 402) payments work from the wallet | `demo/x402-weather/src/server.ts`, `pay_x402` in `mcp/src/server.ts` | `just demo-agent` step "agent buys a forecast over x402" (it starts the weather API itself) |
| A prompt-injected transfer is denied twice: off-chain, then by the ledger | `checkPayment` in `off-chain/src/policy.ts`; the validators above | `just demo-agent` step "prompt injection: send 50 … to <attacker>"; [`spec/THREAT_MODEL.md`](spec/THREAT_MODEL.md) T18 |
| Deployed on preprod, 10 transactions | [`deployments/preprod.json`](deployments/preprod.json) | explorer links in the README section *Deployments (preprod)*; wallet address `addr_test1wp8um26r56pm6guakv0glx04cekuh7ctdvk7zs7ggfl4sgs52nclc` on [preprod.cardanoscan.io](https://preprod.cardanoscan.io/address/addr_test1wp8um26r56pm6guakv0glx04cekuh7ctdvk7zs7ggfl4sgs52nclc) |
| The dashboard is live and keys stay server-side | `frontend/app/api/*`, `frontend/lib/server-env.ts` | `curl -s https://capflow.zen-web.workers.dev/api/config \| head -c 300`; the browser never receives the Blockfrost key |
| Built on the untouched `cardano-init` scaffold | first commit | `git log --reverse --format=%s \| head -1`; `cardano-init doctor` passes |
| Golden rules kept: blueprint and `.env` are the only seams | `blueprint/plutus.json`, `.env` | `grep -rn "on-chain/" off-chain/src` finds no cross-import; `off-chain/src/blueprint.ts` reads the blueprint and fails with a clear `run just build` message when it is absent |

## 3. Hands-on checks

### 3.1 Offline (about 5 minutes, needs `aiken`, `just`, Node, Docker for the devnet)

```bash
git clone https://github.com/Aaditya1273/CapFlow && cd CapFlow && git checkout submission
just build            # Aiken → blueprint/plutus.json → SDK
just test             # 41 Aiken tests, SDK unit tests, 14-step devnet e2e
```

### 3.2 Preprod demo (needs a Blockfrost-compatible key in `.env.local`, see `.env.example`)

```bash
just demo-agent       # prints ALLOW / DENY per step against the deployed wallet
```

Expected: x402 payment allowed; prompt-injected transfer denied; above-threshold payment denied;
in-budget payment allowed; over-budget payment denied; refill through `refill_gate`; freeze
blocks the agent; unfreeze restores it.

### 3.3 Browser

Open https://capflow.zen-web.workers.dev (landing page) and https://capflow.zen-web.workers.dev/dashboard. The wallet, budget window, allow-list and stream are
read live from preprod. Owner actions (freeze, refill, create) need a CIP-30 wallet on preprod.

## 4. What is partial, in our own words

- ContractsLibrary v0.2.0 is pre-audit and CapFlow's four scripts are unaudited.
- The x402 facilitator in the demo is local; its phase-1 hook is partial (README, *Security*).
- Preprod uses a test token minted by the owner key, not a real stablecoin.
- The budget is a tumbling window: an interval of length `window` can see up to two caps.

## 5. Where to read next

[README.md](README.md) · [spec/PROTOCOL.md](spec/PROTOCOL.md) · [spec/THREAT_MODEL.md](spec/THREAT_MODEL.md) ·
[docs/SUBMISSION.md](docs/SUBMISSION.md) · [docs/upstream-issues.md](docs/upstream-issues.md) · [llms.txt](llms.txt)
