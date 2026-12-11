# CapFlow — Specification

> **Status: Draft (hackathon build, pre-audit).** Contract set: `budget_window`,
> `escalation`, `deny_all`, `refill_gate` on top of ContractsLibrary v0.2.0
> (`smart_wallet`, `settings`, `linear_vesting`, `full_recipient_allow_list`,
> `asset_allow_list`, `asset_deposit_allow_list`, `lovelace_spending_period_limit`). Format follows
> ContractsLibrary `docs/<contract>/spec.md`. Library facts this relies on are
> in [`LIBRARY_NOTES.md`](LIBRARY_NOTES.md); threats in
> [`THREAT_MODEL.md`](THREAT_MODEL.md).

## 1. Summary

CapFlow gives an AI agent a spending account whose limits are enforced by the
Cardano ledger rather than by the agent's own software. An owner creates a
ContractsLibrary smart wallet whose only M-of-N member is the agent's key and
attaches five delegated spender scripts:

| Spender script | Source | Enforces |
|---|---|---|
| `budget_window` | CapFlow | at most `cap` units of the stablecoin per `window` ms |
| `escalation` | CapFlow | above `threshold` units in one spend, an owner key must co-sign |
| `full_recipient_allow_list` | library | every payout address is on the owner's list |
| `asset_allow_list` | library | only the stablecoin (plus ADA) may leave |
| `lovelace_spending_period_limit` | library | ADA outflow, fee included, per period |

The budget is refilled from a `linear_vesting` stream the owner funds up
front. The stream's beneficiary is CapFlow's `refill_gate` script, which
approves a claim only if everything claimed lands in the wallet in the same
transaction. Freezing the wallet is one admin transaction that adds the
`deny_all` spender; unfreezing removes it.

## 2. Roles

- **Owner.** A key (or a script with a `withdraw` handler) used as the wallet
  `admin` parameter, the settings `propose`/`apply` authority, the stream's
  `locker`, and one of the `escalation` owner keys. Creates, reconfigures,
  freezes, and closes the wallet; rotates the agent key.
- **Agent.** A payment key held by the MCP server process. The single member
  of the wallet's M-of-N floor (`members = [agent]`, `threshold = 1`). Can
  only `Spend`, and only within every spender script.
- **Payee.** Any address on the allow-list (for example an x402 endpoint).
- **Cranker.** Anyone who submits a refill. Needs no authority; may keep the
  ADA that sat in a fully vested stream UTxO.

## 3. Parameters (per wallet)

| Name | Type | Used by |
|---|---|---|
| `wallet`, `wallet_token_name` | `Credential`, `AssetName` | every spender, `deny_all`, `refill_gate` |
| `policy`, `asset` | `PolicyId`, `AssetName` | the stablecoin (preprod: a test token) |
| `window` | Int, ms, `> 0` | `budget_window` |
| `cap` | Int, `>= 0` | `budget_window` |
| `threshold` | Int, `>= 0` | `escalation` |
| `owners` | non-empty `List<VerificationKeyHash>` | `escalation` |
| `vesting` | `ScriptHash` | `refill_gate` (the reference `linear_vesting` hash) |

Library script parameters: `allowed` addresses, `allowed` asset list,
`interval` / `max_spend` for ADA. Every parameter is part of the script hash,
so changing one means swapping the instance in one `UpdatePermissions`.

## 4. State model

The wallet is one UTxO holding the wallet NFT, with inline datum
`WalletDatum { spenders, depositors }` (library spec §4.1). `depositors` holds
one library script, `asset_deposit_allow_list` (`Data = 0`), allowing only the
stablecoin to be added (ADA is always allowed), so nobody can bloat the wallet
UTxO with junk tokens (THREAT_MODEL R7). `spenders` holds:

| Key | `Data` |
|---|---|
| `budget_window` hash | `BudgetState { window_start: Int, spent: Int }`, initial `{0, 0}` |
| `escalation` hash | `0` (stateless marker) |
| `full_recipient_allow_list` hash | `0` |
| `asset_allow_list` hash | `0` |
| `lovelace_spending_period_limit` hash | `SpendingPeriodState { period, acc_spend }`, initial `{0, 0}` |
| `deny_all` hash (only while frozen) | `0` |

Settings UTxO `current` = `WalletConfig { members: [agent], threshold: 1 }`.

Stream UTxO at the `linear_vesting` address with inline `VestingDatum {
beneficiary: Script(refill_gate), locker: VerificationKey(owner), vesting:
[{policy, asset, total}], start_time, end_time, recovery_time }`.

## 5. New scripts

All four use the library's `smart_wallet/withdrawal` helpers to find the
wallet UTxO, which is identified by **both** the wallet payment credential and
the wallet NFT.

`outflow` below = stablecoin quantity summed over NFT-bearing wallet inputs
minus the same over NFT-bearing wallet outputs (`checks.sum_at_credential`).

### 5.1 `budget_window` (stateful spender)

- `publish` / register: `window > 0`, `cap >= 0`, initial `Data` is
  `{window_start: 0, spent: 0}`. Unregister: accepted only when leaving the
  wallet (library `reference_publish`).
- `withdraw`: let `lower`, `upper` be the validity bounds (both must be
  finite), `cur` the state in the wallet input, `next` the state in the
  wallet output.
  1. `upper - lower <= window` and `outflow >= 0`.
  2. If `lower >= cur.window_start + window` (the previous window is over):
     `expected = {window_start: upper, spent: outflow}`.
     Otherwise: `expected = {window_start: cur.window_start, spent: cur.spent + outflow}`.
  3. `expected.spent <= cap` and `next == expected`.

Why `upper`: the ledger guarantees `lower <= real_time <= upper`. Anchoring a
new window at `upper` means the next reset needs `lower' >= upper + window`,
so two resets are at least `window` apart in real time, however the agent
picks its bounds. Anchoring at `lower` would let the agent backdate `lower`
and reset once per elapsed window, collecting several caps at once.

### 5.2 `escalation` (stateless spender)

- `publish`: `threshold >= 0`, `owners` non-empty, `Data == 0`.
- `withdraw`: `Data` is `0` on both wallet legs, and
  `outflow <= threshold || any owner in extra_signatories`.

### 5.3 `deny_all` (stateless spender, the freeze switch)

- `publish`: `Data == 0` on register; unregister only when leaving.
- `withdraw`: always `False`. While it is listed, `Spend` cannot validate
  (the wallet requires every spender to run and approve).

### 5.4 `refill_gate` (withdraw-0 authorizer, not a wallet spender)

- `publish`: accept `RegisterCredential` only (library
  `withdraw_zero.accept_registration`). It never unregisters, so nobody can
  deregister it out of band and block refills.
- `withdraw` (runs when a stream naming it as beneficiary is claimed): let
  `G` = inputs at payment credential `Script(vesting)` whose inline datum is a
  `VestingDatum` with `beneficiary == Script(own_hash)`, `D` = their datums.
  `claimed = qty(G) - qty(outputs at Script(vesting) whose datum ∈ D)`.
  Require `claimed <= wallet_delta`, where `wallet_delta` = stablecoin in
  NFT-bearing wallet outputs minus NFT-bearing wallet inputs.

## 6. Action set

| # | Action | Signers | Key parts |
|---|---|---|---|
| A1 | Launch settings | owner | settings `Mint`; `current = {[agent], 1}` |
| A2 | Publish reference scripts | owner | outputs carrying each script as `scriptRef` |
| A3 | Create wallet | owner (admin) | wallet `Mint`; register + `Publish` each spender and the depositor; register `refill_gate` (once, so A4/A5 need no extra transaction) |
| A4 | Fund stream | owner | lock stablecoin at the vesting address with `beneficiary = Script(refill_gate)` |
| A5 | Refill | anyone | vesting `Claim` + `refill_gate` withdraw-0 + wallet `Deposit` (+ `asset_deposit_allow_list` withdraw-0) |
| A6 | Agent pay | agent | wallet `Spend` + 5 withdraw-0s + settings reference input; finite validity `<= window`; payee output; continuation; fee paid from wallet lovelace |
| A7 | Escalated pay | agent + owner | A6 with an owner signature |
| A8 | Freeze / Unfreeze | owner | `UpdatePermissions` adding / removing `deny_all` (register / unregister) |
| A9 | Change policy | owner | `UpdatePermissions` swapping a spender instance (e.g. new allow-list) |
| A10 | Rotate agent | owner | settings `Propose` then `Apply` after the delay |
| A11 | Close | owner | wallet `Close` + `Burn`; unregister every spender |
| A12 | Cancel stream | owner | vesting `Cancel` after `recovery_time` |

## 7. Determinism & time

Only `budget_window` and `lovelace_spending_period_limit` read time, both from
the validity range, both require finite bounds. `budget_window` additionally
caps the range length at `window`. Vesting reads `now` as the lower bound
(library spec). The SDK (`Capflow.bounds`) sets `lower = now - 30 s` rounded
down to a whole second and `upper = lower + min(window, 150 s)`, further
clamped so the range does not cross the end of the current ADA period.

## 8. Invariants

- **I1 Budget.** Between two `budget_window` resets, total stablecoin outflow
  is `<= cap`; resets are at least `window` apart in real time. Consequence:
  any real-time interval of length `window` sees at most `2 × cap`.
- **I2 Payees.** In an agent `Spend`, every output not at the wallet credential
  pays an allow-listed address, and no value leaves through proposals,
  donations or deposit-taking certificates.
- **I3 Assets.** Only the stablecoin's class changes in the wallet's non-ADA
  value on a `Spend` (the NFT never moves).
- **I4 ADA.** Wallet lovelace outflow, fee included, is `<= max_spend` per
  fixed `interval` period.
- **I5 Escalation.** A `Spend` with `outflow > threshold` carries an owner
  signature.
- **I6 Agent authority.** Every `Spend` is signed by the agent key currently
  in the settings UTxO; nothing else can satisfy the floor.
- **I7 Freeze.** While `deny_all` is in `spenders`, no `Spend` validates.
- **I8 Refill integrity.** Stablecoin claimed from streams naming
  `refill_gate` never exceeds stablecoin added to the wallet in the same
  transaction.
- **I9 Owner-only config.** Policy, freeze state and closing change only via
  the admin (library I3/I4/I5); a `Spend` cannot add or drop a spender.
- **I10 State coherence.** `BudgetState` advances only through
  `budget_window` on `Spend` and is byte-identical across `Deposit` and
  `UpdatePermissions`.

## 9. Threat model (summary)

Full list with the test that covers each item: [`THREAT_MODEL.md`](THREAT_MODEL.md).

- **Defended:** a compromised agent (prompt or memory injection, leaked key)
  can spend at most the budget, only to allow-listed payees, only the
  stablecoin, never above the escalation threshold alone; the owner can
  freeze it in one transaction and rotate the key.
- **Assumed:** the owner key is safe; the library contracts are correct
  (pre-audit); the settings UTxO is the one the wallet is parameterized with.
- **Out of scope:** owner misbehaviour (the owner can close and take
  everything by design); payee honesty (an allow-listed payee is trusted to
  deliver); fiat-denominated caps (needs an oracle).
