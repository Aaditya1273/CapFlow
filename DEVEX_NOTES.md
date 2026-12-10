# DevEx notes

A running log of what we tried with `cardano-init`, ContractsLibrary and the
surrounding tools, what broke, and how we worked around it. Times are UTC.
Environment: Arch Linux (kernel 7.3), Node 26.13.1, npm 10.9.8,
cardano-init 0.6.1, Aiken v1.1.24, just 1.59.0, Yaci DevKit 0.12.

## 2026-12-10

**18:10 — installer leaves the binary off PATH.** The official installer
puts `cardano-init` in `~/.cargo/bin` and prints `source $HOME/.cargo/env`.
Fine on machines with Rust installed; on a machine without Rust the hint is
easy to miss and the next command (`cardano-init doctor`) fails with
`command not found`. Suggestion: print the exact `export PATH=…` line last,
or offer to append it to the shell profile.

**18:12 — `doctor` outside a project only checks `just`.** With no project
in the directory, `cardano-init doctor` reported `just` missing and nothing
else. After scaffolding with `--on-chain aiken --devnet yaci`, the scaffold
output listed `aiken` and `yaci-devkit` as missing too. Suggestion: accept the
same role flags on `doctor` (`cardano-init doctor --on-chain aiken …`) so the
toolchain can be prepared before the first scaffold.

**18:15 — scaffold output is clean and green.** `cardano-init --name capflow
--on-chain aiken --off-chain meshjs --devnet yaci` produced 29 files and one
commit. After installing `just` (`cargo install just`) and Aiken
(`npm i -g @aiken-lang/aikup && aikup install v1.1.24`), `just build` and
`just test` passed first time (5 Aiken checks, 2 unit tests; devnet tests
skipped without Yaci). The committed root `.env` contains no secrets; the
mnemonic file `off-chain/.env` is git-ignored. Good defaults.

**18:24 — `yaci-devkit --version` starts a devnet.** There is no version
flag: the wrapper launched `yaci-cli` (PID printed) and wrote `logs/` and
`yaci-cli.history` into the current directory. We killed it by PID.
Repro: `npm i -g @bloxbean/yaci-devkit@0.12 && yaci-devkit --version`.

**18:27 — devnet test leaves untracked files.** After `just test` with Yaci
installed, `devnet/.yaci-devnet.log`, `devnet/logs/` and
`devnet/yaci-cli.history` appear and the generated `.gitignore` does not cover
them. We committed them by accident with `git add -A` and removed them in the
next commit (history is append-only in this repo). Suggestion: add these three
patterns to the generated `.gitignore`.

**18:28 — full stock e2e on Yaci: green.** With Yaci DevKit 0.12 installed,
`just test` started an ephemeral devnet, minted and redeemed a gift card, and
tore the devnet down (about 75 s end to end).

**18:30 — adding ContractsLibrary was easy.** One `[[dependencies]]` block in
`on-chain/aiken.toml` (`input-output-hk/contracts-library-aiken`, `v0.2.0`) and
`npm i @contracts-library/meshjs@0.2.0 @meshsdk/core-cst@2.0.1`. Both compiled
on the first try. The npm package's `next` and `latest` tags both point to
0.2.0, so `@next` and a pinned version are the same today.

**18:35 — reading the library before designing.** Two findings changed our
design (details in `spec/LIBRARY_NOTES.md`):

1. v0.2.0 already ships recipient lists, asset lists, lovelace limits, a
   spending window and a fee cap as delegated spender scripts. Our plan
   assumed none existed; we now reuse four of them and write only what is
   missing (an asset-denominated cap, amount-based co-signing, a freeze
   switch, a refill gate).
2. The wallet's M-of-N floor needs at least one member signature on every
   `Spend`, so the agent key has to be the member. A doc note in the smart
   wallet spec on "agent-style" wallets (member = bot key, admin = human)
   would have saved us a design detour.

**18:40 — tx size vs. composition.** `smart_wallet` compiles to 5.8 KB and each
spender script to 2.0–2.5 KB, so a wallet with five spenders cannot spend with
inline scripts under the 16 KB limit. The library's MeshJS builders attach
scripts inline (`spend.plutus({ script })`); reference scripts work through
Mesh's `PlutusScriptInput`, but the library has no helper for publishing
reference scripts or examples using them. Suggestion: a
`publishReferenceScripts` helper and one e2e test with reference scripts.

**19:20 — Aiken: `Datum` silently upcast to `Data` in a comparison.** In
`refill_gate` we stored the raw inline datum (`Data`) of each spent stream and
later tested `list.has(datums, output.datum)`, where `output.datum` is a
`Datum` (`InlineDatum(raw)`). It type-checked because any value upcasts to
`Data`, and it was always `False`, so no continuation was ever recognised and
every partial refill would have failed on-chain. Our positive unit test
caught it (`refill_claim_to_wallet_ok`). A compiler warning when an equality
compares `Data` against a value of a concrete type that was upcast would
catch this class of bug.

**19:25 — Aiken test filter.** `aiken check -m budget` matched nothing
(warning, 0 tests). The module form `-m "capflow/budget.{..}"` works; tests in
`budget.test.ak` belong to module `capflow/budget.test` but are matched by the
`capflow/budget` pattern. The JSON output on stdout plus a human summary on
stderr is good for scripting.

**19:26 — stdlib v4 certificates.** `RegisterCredential.deposit` and
`UnregisterCredential.refund` are typed `Never` (with a doc note why), so test
fixtures must write `deposit: Never`. Surprising at first, documented in the
source.

**20:05 — Yaci Store returns a wrong `data_hash` for inline datums.** The
address endpoint (`/addresses/{addr}/utxos`) reports a `data_hash` for UTxOs
with an inline datum that is not the blake2b-256 of the `inline_datum` bytes
it returns (`d908…` reported vs `78b0…` computed for our wallet datum); the
tx endpoint (`/txs/{hash}/utxos`) reports `null`. Mesh 2.0.1 validates the
pair and throws `its dataHash … is not the hash of its plutusData` when such
a UTxO is spent. Workaround: drop `dataHash` when `plutusData` is present
(inline datums need no hash). Repro: create any output with an inline datum
built by Mesh (indefinite-length CBOR lists), then
`provider.fetchAddressUTxOs(addr)` and compare `resolveDataHash(plutusData,
"CBOR")` with `dataHash`. Our guess is the indexer hashes a re-encoded
(definite-length) form.

**20:07 — library default min-UTxO too low for a vesting lock.** `lockParts`
defaults to 1.5 ADA on the stream output; with a script-credential datum
and one native token Mesh needs ~1.68 ADA and refuses to build. Mesh's error
is clear (`holds 1500000 lovelace, less than the 1680900 it needs`); passing
`minUtxoLovelace` fixes it. A default computed from the output (Mesh can do
this when `lovelace` is omitted) would avoid it.

**20:15 — agent payments without a change output.** With the strict
recipient allow-list, an agent payment cannot have a change output (it would
pay the agent). Mesh v2's `fee` build option made this clean: build once with
`fee: 1n` to make the builder evaluate every script and report
`FEE_TOO_LOW { minFee }`, then build again with that fee, the continuation
holding exactly `input − payout − fee`. The agent wallet only provides
collateral. Worth a sentence in the smart-wallet docs.

**20:20 — CapFlow e2e green on Yaci.** 14 steps: wallet creation (settings,
3 reference-script transactions, mint with 7 script registrations), stream +
composed refill, payments, eight rejected attacks, window rollover,
freeze/unfreeze, close. About 150 s, of which 120 s is waiting for the
1-minute budget window to roll over. Script failures surface from the
builder as `EVALUATION_FAILED … Reward[i] failed`, which is enough to tell
which delegated script refused, once you know withdrawals sort by credential.

**20:45 — first `just test` run: agent payments "refused by the ledger" on a
fresh devnet, but green on a devnet that had been up for a while.** Cause:
we computed validity bounds from the latest block's time. Right after
`yaci-devkit up`, the node is still catching up to wall-clock time, so the
tip's time lags the slot the ledger validates against; `upper = tip + 30 s`
was already in the past. Refills (lower bound only) were unaffected, which
pointed at the upper bound. Fix: derive bounds from the wall clock. Mesh's
`TxPlanError` ("the ledger refused the transaction … the provider does not
find the transaction") hides the ledger's reason; we now print `err.cause`
in the test helper. Surfacing the node's rejection text (e.g.
`OutsideValidityIntervalUTxO`) in that error would have saved the
investigation.

**20:50 — Phase 3 gate: `just test` green on a clean ephemeral devnet** (41
Aiken tests, 16 policy-mirror unit tests, 14 e2e steps; ~4 minutes).

**21:05 — x402 on Cardano with a script wallet as the payer.** `@x402/cardano`
2.33.0 lets the payer plug in its own `ClientCardanoSigner`, which is exactly
what a smart-wallet payer needs: our signer builds a CapFlow wallet spend,
signs it with the agent key and hands it over unbroadcast. What we hit:

1. **The facilitator refuses script-funded and withdrawal-carrying
   transactions by default.** Phase-1 checks reject any transaction with
   withdrawals or script-controlled inputs unless the signer supplies
   `validatePhase1Transaction`. Every smart-wallet payment has both. We run a
   local facilitator whose hook does a Plutus dry-run (the reference signer's
   `evaluateTransaction`) plus structural checks (zero-amount withdrawals
   only; no mint, certificates or governance actions). That is not a full
   ledger phase-1 validator, so a public facilitator would need something
   better (e.g. a node-backed validator) to accept smart-wallet payers.
2. **Slots on a devnet.** The reference facilitator signer computes the
   current slot from the wall clock and preprod's genesis, so every devnet
   transaction looked expired (`invalid_exact_cardano_payload_ttl_expired`).
   We override `getCurrentSlot` with the devnet's own genesis.
3. **UTxO lookups against Yaci Store.** The reference signer's Blockfrost
   client (Evolution SDK) fails `getUtxosByOutRef` against Yaci Store's
   Blockfrost-compatible API; we read the UTxO from Yaci directly on a devnet.
4. **Custom stablecoin and the client's spend controls.** `x402Client` only
   allows its default assets (USDM etc.) unless `setSpendControls({
   allowedAssets })` lists others; our test token needed that.
5. **Our own bug, worth a doc line in Mesh:** we first sent `BuiltTx.tx`,
   which is the *unsigned* body; the node answered
   `MissingVKeyWitnessesUTXOW` at settlement. The signed bytes are
   `BuiltTx.signedTx`. A name like `unsignedTx` would make the difference
   obvious.

Once these were handled, the full round trip works on a devnet: 402 → CapFlow
signer → facilitator verify (incl. script dry-run) → handler → settle →
confirmed, with the smart-wallet script address reported as the payer.

**21:15 — `just demo-agent` green on a devnet.** The scripted agent talks to
the CapFlow MCP server over stdio and prints one ALLOW/DENY line per step:
x402 purchase allowed; prompt-injected transfer denied (recipient list), and
the same transfer forced past the MCP server's own check is refused by the
on-chain script; escalation denied; budget denied; owner refills, freezes
(payment denied), unfreezes.

**21:45 — fresh-clone check.** `git clone` of the public repo into an empty
directory: first commit is the cardano-init scaffold; `just build` and
`just test` both exit 0 (Aiken, SDK unit tests, and the 14-step e2e on an
ephemeral Yaci devnet). Preprod deployment is still pending a Blockfrost key
and faucet funds.
