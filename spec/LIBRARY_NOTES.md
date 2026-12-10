# ContractsLibrary notes

What CapFlow takes from `input-output-hk/contracts-library` (docs, MeshJS
builders) and `input-output-hk/contracts-library-aiken` **v0.2.0** (on-chain
logic), and at which level. Read 2026-12-10 from the `main` branch docs and
the `v0.2.0` tag. All five contracts are "In progress" and pre-audit
(`docs/PRD.md` §7).

## Levels used

| Contract / script | Level | Why |
|---|---|---|
| `smart_wallet` (reference validator) | **Use** | The agent wallet. Unmodified; CapFlow only plugs delegated withdraw-0 scripts into its `spenders` map. |
| `settings` (reference validator) | **Use** | Holds the wallet's M-of-N `WalletConfig`. The owner can rotate the agent key through propose/apply without touching the wallet. |
| `linear_vesting` (reference validator) | **Compose** | The allowance stream. Its `beneficiary` is a script credential (CapFlow's `refill_gate`), so a refill is a vesting `Claim` and a wallet `Deposit` in one transaction. |
| `full_recipient_allow_list` | **Use** | Payee allow-list. Already exists in the library, so CapFlow does not write its own. |
| `asset_allow_list` | **Use** | Only the configured stablecoin may leave the wallet. |
| `lovelace_spending_period_limit` | **Use** | Caps ADA leaving the wallet (fees + min-UTxO of payee outputs). |
| `asset_deposit_allow_list` | **Use** | The only depositor: only the stablecoin may be deposited, so the wallet UTxO cannot be bloated with junk tokens. |
| DAO | not used | Stretch item; cut unless everything else is green. |

New CapFlow scripts (all delegated withdraw-0 spender scripts, built on the
library's `smart_wallet/withdrawal` helpers): `budget_window`, `escalation`,
`deny_all`, and the non-wallet `refill_gate`. See `PROTOCOL.md`.

## Facts that shaped the design

1. **The library already ships spender scripts.** Recipient allow/deny lists,
   asset allow/deny lists, lovelace limits, a spending window and a fee cap all
   exist in v0.2.0. What it does not have: a cap denominated in a native asset
   (all spending limits count lovelace only, spec §8 "Spending limits cap
   lovelace only"), an amount-based co-sign rule, and a reversible freeze.
2. **The agent must be the M-of-N member.** `Spend` always requires
   `threshold >= 1` member signatures, and members are key hashes only. If
   owners were the members, every agent payment would need an owner
   signature. So the settings UTxO holds `members = [agent], threshold = 1`,
   the owner is the wallet's `admin` parameter, and `escalation` checks owner
   keys separately.
3. **Withdrawal scripts are parameterized per wallet** (spec §2, known
   limitation). Every wallet gets its own script hashes, its own stake
   registrations (one deposit each, refunded on `Close`) and its own
   reference-script UTxOs.
4. **Strict recipient list = no change outputs.** `full_recipient_allow_list`
   checks every output not at the wallet credential, including any change
   output to the agent. A change output to the agent would be an ADA theft
   channel, so agent payments take the fee from the wallet's own lovelace and
   send any surplus back into the wallet continuation. The agent key only
   provides collateral.
5. **Recipient lists forbid deposit-taking certificates** in the same
   transaction (`hidden_outflow_logic`), so a payment cannot be batched with a
   stake registration.
6. **Time.** Scripts read the validity range. The library's
   `spending_window` notes that a lower-bound timestamp can be backdated;
   CapFlow's `budget_window` anchors a new window on the **upper** bound
   instead (PROTOCOL.md §5.1).
7. **Script sizes** (bytes, v0.2.0 blueprint): `smart_wallet` 5,780;
   each spender ~2,000-2,550; `linear_vesting` 1,886; `settings` 2,495. An
   agent payment with five spenders would exceed the 16 KB transaction limit
   with inline scripts, so CapFlow publishes every script as a reference
   script and spends/withdraws through reference inputs. Mesh v2 parts accept
   `PlutusScriptInput = PlutusScript | ScriptReferenceInput`.
8. **Off-chain shape.** `@contracts-library/meshjs` returns `PartEntry[]`
   lists that compose with Mesh v2 `TxBuilder`, which is what makes the refill
   composition a concatenation of `claimParts` and `walletDepositParts`.
   `walletSpendParts` supports one payout output only.
9. **Vesting continuation rule.** A partial `Claim` must leave `k` separate
   continuations (one per input sharing address+datum), each holding the full
   remainder, with a byte-identical datum. `refill_gate` relies on that to
   tell a continuation from a new lock.
