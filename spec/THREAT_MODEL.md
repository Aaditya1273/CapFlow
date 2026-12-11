# CapFlow — Threat model

Attacker model: the **agent is the adversary**. Assume the agent's model is
prompt- or memory-injected, or its key is leaked, and that it can build any
transaction by hand. The owner key is trusted. Library contracts are assumed
correct as specified (pre-audit).

Each row names the test that shows the defense holds. `aiken:` tests live in
`on-chain/lib/capflow/*.test.ak` (and `on-chain/validators/deny_all.ak`); `e2e:` tests run against a Yaci devnet in
`off-chain/test/capflow.e2e.test.ts`. Each e2e rejection test also asserts
*which* script failed (withdrawals are ordered by script hash, so
`Reward[i]` identifies the script).

## Agent-side threats

| # | Threat | Defense | Test |
|---|---|---|---|
| T1 | **Over-budget spend** in one tx | `budget_window`: `spent + outflow <= cap` | aiken: `budget_over_cap_fails`; e2e: `over-budget pay is rejected` |
| T2 | **Many small spends** in one window | same accumulator across spends | aiken: `budget_accumulates_within_window` |
| T3 | **Backdated lower bound** to force extra resets | new window anchored at the **upper** bound; reset needs `lower >= window_start + window` | aiken: `budget_backdated_lower_cannot_reset` |
| T4 | **Unbounded validity range** (no lower or upper) | both bounds must be finite | aiken: `budget_infinite_lower_fails`, `budget_infinite_upper_fails` |
| T5 | **Far-future upper bound** | range length `<= window`; a large `upper` only delays the agent's own next reset | aiken: `budget_range_longer_than_window_fails` |
| T6 | **Rewriting own budget state** (e.g. `spent := 0`) | `next` must equal the computed state | aiken: `budget_state_rewrite_fails` |
| T7 | **Decoy wallet input/output** (NFT-less UTxO at the wallet address) | all readers require the wallet NFT; the wallet rejects NFT-less outputs at its credential | aiken: `budget_ignores_decoy_wallet_output`, `budget_ignores_decoy_wallet_input` |
| T8 | **Disallowed payee** | library `full_recipient_allow_list` | e2e: `pay to a non-allow-listed address is rejected` |
| T9 | **Allow-list bypass via change output** to the agent | strict list checks every non-wallet output; CapFlow pays fees from the wallet and keeps change in the continuation | e2e: `agent change output is rejected` |
| T10 | **Hidden outflow** (proposal / registration deposit / treasury donation) | library `no_hidden_outflows` in the recipient list | library tests (`full_recipient_list_logic.test.ak`) |
| T11 | **Asset substitution** (send another token, or ADA instead) | library `asset_allow_list` (only the stablecoin class may change); ADA capped by `lovelace_spending_period_limit`; budget counts only the stablecoin; the depositor list keeps other tokens out of the wallet in the first place (R7) | aiken: `budget_counts_only_configured_asset`; e2e: `depositing a junk token is rejected` |
| T12 | **Fee burning** (inflated fee destroys wallet ADA) | library `lovelace_spending_period_limit` counts the fee in net outflow | library tests |
| T13 | **Large payment without owner** | `escalation`: above `threshold` needs an owner key | aiken: `escalation_above_threshold_needs_owner`, `escalation_above_threshold_with_owner_ok`; e2e: `escalation without owner is rejected` |
| T14 | **Splitting a large payment** under the threshold | bounded by `budget_window` cap | covered by T1/T2 tests |
| T15 | **Adding or dropping a spender on spend** | library `Spend` keeps the `spenders` key set fixed (I4/I5) | library tests |
| T16 | **Spend while frozen** | `deny_all.withdraw` always fails | aiken: `deny_all_rejects_withdraw`; e2e: `pay while frozen is rejected` |
| T17 | **Leaked agent key** | blast radius = one window's budget to allow-listed payees; owner freezes (one tx) and rotates the key through settings | e2e: `pay while frozen is rejected, and works again after unfreeze` |
| T18 | **Prompt / memory injection** ("send all funds to X") | same as T1/T8/T13: the ledger rejects; the MCP server pre-checks with the same rules and returns `{denied, rule, detail}` | sdk: `off-chain/test/policy.test.ts` (`checkPayment` cases); demo: `just demo-agent` step "prompt injection" |

## Refill threats

| # | Threat | Defense | Test |
|---|---|---|---|
| R1 | **Diverting a claim** to the cranker | `refill_gate`: `claimed <= wallet_delta` | aiken: `refill_claim_elsewhere_fails`; e2e: `diverted refill is rejected` |
| R2 | **Claiming more than vested** | library vesting remainder rule | e2e: `tampered refill (over-claim) is rejected` |
| R3 | **Faking a continuation** (output at vesting address with a different datum so `claimed` looks smaller) | only outputs whose datum equals a spent stream's datum count as returned | aiken: `refill_fake_continuation_not_counted` |
| R4 | **Double satisfaction**: two streams claimed, one deposit counted for both | `claimed` sums every gate stream in the tx against one wallet delta | aiken: `refill_two_streams_one_deposit_fails` |
| R5 | **Cloned-datum continuation** funded by the cranker to lower `claimed` | the extra output has the real stream's datum: locker = owner, beneficiary = gate, so the cranker's funds stay in the stream; no theft, only a delay | documented, not tested |
| R6 | **Out-of-band unregister** of `refill_gate` (DoS) | `publish` accepts registration only | aiken: `refill_gate_refuses_unregister` |
| R7 | **Junk-token deposit** to bloat the wallet UTxO until spends exceed limits | library `asset_deposit_allow_list` as the only depositor: only the stablecoin may be added (ADA always allowed) | e2e: `depositing a junk token is rejected` |

## Owner / environment

| # | Threat | Position |
|---|---|---|
| O1 | Owner collusion or owner key theft | **Out of scope.** The admin can `Close` and take everything (library §5.5). Use a multisig or DAO credential as admin to reduce this. |
| O2 | Owner resets the budget by removing and re-adding `budget_window` | Owner power by design; logged on-chain as an `UpdatePermissions`. |
| O3 | Stale settings reference input | Not possible: the wallet finds settings by its NFT, and only the current UTxO exists. After a key rotation the old agent key cannot satisfy the floor. |
| O4 | Settings typo (`threshold = 0` or wrong agent) | Every `Spend` fails (library warning); fix via propose/apply. |
| O5 | Min-UTxO economics | Each payee output needs ~1 ADA of min-UTxO from the wallet; counted by the ADA cap. Size `max_spend` for `payments_per_period × (min_utxo + fee)`. |
| O6 | Library is pre-audit, smart-wallet spec is a draft | Accepted for preprod. Mainnet needs an audit (see README roadmap). |
| O7 | Per-wallet script parameterization | Each wallet registers its own stake credentials (refundable deposit) and reference scripts. Known library limitation (smart-wallet spec §2). |
