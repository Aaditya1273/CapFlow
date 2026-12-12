# CapFlow

**Capped, streaming budgets for AI agents — enforced on-chain.**

CapFlow is a bank card for AI agents on Cardano. An owner creates a smart
wallet for an agent and attaches spending policy: a budget per time window, a
payee allow-list, stablecoin only, and a threshold above which the owner must
co-sign. The budget refills from a linear vesting stream the owner funds up
front. The agent pays from the wallet through an MCP server, including x402
(HTTP 402) endpoints. If the agent is hijacked — prompt injection, memory
injection, a leaked key — the Cardano ledger itself refuses every transaction
outside the policy, and the owner can freeze the wallet in one transaction.

Built for the Cardano DevX Hackathon (10–13 Dec 2026) on
[`cardano-init`](https://github.com/input-output-hk/cardano-init) and
[ContractsLibrary](https://github.com/input-output-hk/contracts-library) v0.2.0.

## Team

| Name | GitHub |
|---|---|
| _to be filled in by the team_ | [@Aaditya1273](https://github.com/Aaditya1273) |

## Architecture

```mermaid
flowchart LR
  subgraph Agent side
    LLM[AI agent] -- MCP tools --> MCP[CapFlow MCP server<br/>agent key, off-chain policy check]
    MCP -- x402 --> API[Paid API<br/>demo/x402-weather]
  end
  subgraph Cardano
    W[(Smart wallet UTxO<br/>ContractsLibrary smart_wallet)]
    S[(Settings UTxO<br/>members = agent, threshold 1)]
    V[(Stream UTxO<br/>ContractsLibrary linear_vesting)]
    BW{{budget_window}}
    ES{{escalation}}
    RL{{full_recipient_allow_list}}
    AL{{asset_allow_list}}
    LL{{lovelace_spending_period_limit}}
    DA{{asset_deposit_allow_list}}
    RG{{refill_gate}}
    DN{{deny_all, only while frozen}}
  end
  MCP -- "Spend (agent signs)" --> W
  W -. reads .-> S
  W -- "every Spend runs (withdraw-0)" --> BW & ES & RL & AL & LL
  W -. frozen .-> DN
  V -- "Claim + Deposit, one tx" --> W
  V -- beneficiary --> RG
  W -- every Deposit runs --> DA
  Owner[Owner<br/>dashboard, CIP-30 wallet] -- "UpdatePermissions / Close / fund stream" --> W
  Owner --> V
```

`{{…}}` are delegated withdraw-0 scripts. Bold names below are new in CapFlow;
the rest come from ContractsLibrary unchanged.

- **`budget_window`** (new): at most `cap` units of the stablecoin per
  `window`. The window opens at the transaction's upper validity bound, so
  backdating the lower bound cannot buy extra resets.
- **`escalation`** (new): above `threshold` units in one spend, an owner key
  must sign too.
- **`deny_all`** (new): the freeze switch; while listed, every spend fails.
- **`refill_gate`** (new): beneficiary of the streams; approves a claim only
  if every claimed unit lands in the wallet in the same transaction.
- `full_recipient_allow_list`, `asset_allow_list`,
  `lovelace_spending_period_limit`, `asset_deposit_allow_list`: library
  scripts, used as-is.

Full specification: [`spec/PROTOCOL.md`](spec/PROTOCOL.md). Threats and the
test for each: [`spec/THREAT_MODEL.md`](spec/THREAT_MODEL.md).

## Deployments (preprod)

_Pending: `just deploy-preprod` writes every hash, address and transaction to
[`deployments/preprod.json`](deployments/) and this section is filled from it._

## Quickstart

Requires Linux or macOS, Node 22+, and the toolchain `cardano-init doctor`
checks (`just`, Aiken v1.1.24; Yaci DevKit for the devnet tests).

```bash
cardano-init doctor          # checks just / aiken / node; installs hints for anything missing
just build                   # Aiken validators → blueprint/plutus.json → @capflow/sdk
just test                    # Aiken tests, SDK unit tests, then a throwaway Yaci devnet running the full e2e
```

`just test` runs the devnet suite only when `yaci-devkit` is installed
(`npm i -g @bloxbean/yaci-devkit@0.12`); without it the devnet steps skip and
the rest still runs.

### Preprod

```bash
cp .env.example .env.local   # .env.local is git-ignored; the root .env is cardano-init's committed seam
# set BLOCKFROST_PROJECT_ID (a blockfrost.io key, or any Blockfrost-compatible host's key
# with its base URL in BLOCKFROST_URL, e.g. a Demeter "Blockfrost API" preprod port)
just keys                    # creates owner / agent / payee keys in .env.local, prints their addresses
# send ~400 tADA to the owner address from https://docs.cardano.org/cardano-testnets/tools/faucet
just deploy-preprod          # test stablecoin, settings, reference scripts, wallet, stream, refill, one payment
just frontend                # owner dashboard on http://localhost:3000 (connect a CIP-30 wallet on preprod)
just demo-agent              # the pitch sequence, unattended: prints ALLOW / DENY per step
```

`KOIOS_URL` can replace `BLOCKFROST_PROJECT_ID` for the SDK, deploy script and
MCP server; the frontend proxy and the x402 facilitator need a Blockfrost-compatible API.

### Local devnet instead of preprod

```bash
just -f devnet/Justfile dev  # starts Yaci DevKit and writes INDEXER_URL into .env
just deploy-devnet           # same steps on the devnet (deployments/devnet.json, git-ignored)
just demo-agent
```

`just e2e` runs the 14-step devnet suite on its own against a throwaway devnet
(the same thing `just test` does after the Aiken and SDK unit tests).

### Using the agent tools

`just mcp` starts the MCP server on stdio. Tools: `wallet_status`,
`policy_get`, `pay`, `pay_x402`, `history`. A refusal is returned as
`{ "denied": true, "rule": "budget_window", "detail": "…" }` before anything
is built; the chain enforces the same rule if the check is skipped. An
OpenClaw skill describing the tools is in
[`skills/capflow/SKILL.md`](skills/capflow/SKILL.md).

The x402 demo ([`demo/x402-weather`](demo/x402-weather/src/server.ts)) uses a
**local facilitator**. The stock `@x402/cardano` facilitator refuses
transactions that spend script inputs or carry withdrawals unless given a
phase-1 validator; every smart-wallet payment does both. Our facilitator
supplies one that runs a Plutus dry-run and checks the transaction's shape
(zero-amount withdrawals only; no mint, certificates or governance actions).
It is not a complete ledger phase-1 validator: the node enforces the rest at
settlement. Details in [`DEVEX_NOTES.md`](DEVEX_NOTES.md).

## How CapFlow uses ContractsLibrary

| Contract | Level | Why |
|---|---|---|
| `smart_wallet` | Use | The agent's wallet, unmodified. CapFlow plugs delegated scripts into its `spenders` / `depositors` maps. |
| `settings` | Use | Holds the wallet's M-of-N config: the agent is the only member, so the owner can rotate a leaked agent key without touching the wallet. |
| `linear_vesting` | Compose | The allowance stream. Its beneficiary is CapFlow's `refill_gate` script, so a refill is a vesting `Claim` plus a wallet `Deposit` in one transaction, and neither validator knows about the other. |
| `full_recipient_allow_list` | Use | Payee allow-list (strict: no change output can reach the agent). |
| `asset_allow_list` | Use | Only the stablecoin may leave. |
| `lovelace_spending_period_limit` | Use | Caps ADA lost to fees and payee min-UTxO. |
| `asset_deposit_allow_list` | Use | Only the stablecoin may be deposited, so nobody can bloat the wallet UTxO with junk tokens. |
| DAO | not used | Stretch goal, not built. |

Off-chain, `@capflow/sdk` reuses the library's script constructors, datum and
redeemer encoders, `launchParts`, `lockParts` and `claimParts`. It adds
reference-script versions of the wallet parts: a payment runs six scripts,
which does not fit the 16 KB transaction limit with scripts attached inline.
What we learned from the library, and why each level: [`spec/LIBRARY_NOTES.md`](spec/LIBRARY_NOTES.md).

## How CapFlow uses cardano-init

The first commit is the untouched output of
`cardano-init --name capflow --on-chain aiken --off-chain meshjs --devnet yaci`
(v0.6.1). We kept its interface contract: the on-chain build writes
`blueprint/plutus.json`, the off-chain package bundles it, the root `.env` is
the connection seam (a devnet writes `INDEXER_URL`; everything falls back to
Blockfrost when it is blank), and `just build` / `just test` / `just clean`
stay the aggregate targets. `just test` still uses the generated devnet
lifecycle script, which now also runs CapFlow's e2e suite.

Added: `on-chain/lib/capflow/*` and four validators (the gift-card example
was removed, as the generated `AGENTS.md` suggests), the `@capflow/sdk`
package in `off-chain/`, `mcp/`, `demo/x402-weather/`, `frontend/`,
`skills/`, `spec/PROTOCOL.md` / `THREAT_MODEL.md` / `LIBRARY_NOTES.md`, and the
`keys`, `deploy-preprod`, `deploy-devnet`, `mcp`, `weather`, `demo-agent` and `frontend` just
targets. We did not use `cardano-init add` / `remove`.

## Security

Threat model: [`spec/THREAT_MODEL.md`](spec/THREAT_MODEL.md). The attacker is
the agent itself, building transactions by hand.

Adversarial tests:

- **Aiken unit and property tests** (`on-chain/lib/capflow/*.test.ak`, 41
  tests): over-cap spend, accumulation within a window, backdated lower bound,
  infinite lower / upper bounds, a range longer than the window, rewriting
  the budget state or window start, decoy NFT-less wallet inputs and outputs,
  only the configured asset counts, escalation with and without an owner,
  refill diverted to the cranker, partial diversion, a fake continuation
  under another datum, two streams against one deposit, an NFT-less "wallet"
  output, `refill_gate` refusing deregistration, `deny_all` rejecting.
  Properties: acceptance iff within cap; resets at least a window apart.
- **Devnet e2e** (`off-chain/test/capflow.e2e.test.ts`, run by `just test`):
  each attack is built with the off-chain check bypassed and must be refused
  by the *named* script: non-allow-listed payee and agent change output →
  `full_recipient_allow_list`; large payment without owner → `escalation`;
  over budget → `budget_window`; junk-token deposit →
  `asset_deposit_allow_list`; diverted refill → `refill_gate`; over-claimed
  refill → the library vesting validator; payment while frozen → `deny_all`.
- **Policy mirror tests** (`off-chain/test/policy.test.ts`): the MCP server's
  off-chain check agrees with the on-chain rules.

Known limitations:

- ContractsLibrary contracts are pre-audit and the smart-wallet spec is a
  draft (v0.2.0). CapFlow's scripts are unaudited.
- Withdrawal scripts are parameterized per wallet (library limitation): each
  wallet registers its own stake credentials (refundable deposits) and
  publishes its own reference scripts (about 110 ADA, locked permanently at
  the `deny_all` script address, which can never be spent).
- Every payee output needs about 1.5 ADA of min-UTxO from the wallet; the ADA
  allowance must be sized for `payments × (min-UTxO + fee)`.
- The budget is a tumbling window: any real-time interval of length `window`
  can see up to two caps (end of one window, start of the next).
- Preprod uses a test token minted by the owner key. Mainnet would use a real
  stablecoin (e.g. USDM or USDCx) and, for fiat-denominated caps, an oracle.
- The owner is trusted: the admin can close the wallet and take its funds.
- The x402 demo's facilitator is local and its phase-1 hook is partial (see
  above); a handler can run before a payment that later fails at settlement.

## Prior art

[`ada-agent-wallet`](https://glama.ai/mcp/servers/dfu9rv2usk) gives x402
agents on Cardano spend limits enforced by an off-chain signing daemon.
CapFlow enforces the policy in the ledger, below the model and below the
signer: a stolen agent key is still bound by it.

## Credits

- [cardano-init](https://github.com/input-output-hk/cardano-init) (IOG):
  project scaffold, first commit.
- [ContractsLibrary](https://github.com/input-output-hk/contracts-library) and
  [contracts-library-aiken](https://github.com/input-output-hk/contracts-library-aiken)
  v0.2.0 (IOG, Apache-2.0): smart wallet, settings, linear vesting and the
  delegated scripts listed above, imported as an Aiken dependency and the
  `@contracts-library/meshjs` npm package. `off-chain/test/devnet.ts` adapts
  helpers from the library's MeshJS e2e harness (`offchain/meshjs/e2e/src/devnet.ts`).
- [Aiken](https://aiken-lang.org) compiler, `aiken-lang/stdlib` and
  `aiken-lang/fuzz` (Apache-2.0).
- [MeshJS](https://meshjs.dev) `@meshsdk/core` / `core-cst` 2.0.1 (Apache-2.0).
- [Yaci DevKit](https://devkit.yaci.xyz) (MIT): local devnet.
- [x402](https://github.com/x402-foundation/x402) `@x402/core`,
  `@x402/cardano`, `@x402/express`, `@x402/fetch` 2.33.0 (Apache-2.0), which
  bundle the [Evolution SDK](https://www.npmjs.com/package/@evolution-sdk/evolution) (MIT).
- [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) (MIT).
- Next.js, React, Tailwind CSS (MIT), Express (MIT), zod (MIT), dotenv
  (BSD-2-Clause), vitest (MIT), tsx (MIT).
- [Atkinson Hyperlegible](https://brailleinstitute.org/freefont) typeface
  (Braille Institute, SIL OFL 1.1), via Google Fonts.

## License

[Apache-2.0](LICENSE).
