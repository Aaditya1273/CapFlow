# Upstream issues to file

Reproducible problems from `DEVEX_NOTES.md`, written up as issues. Once filed,
replace each heading with the issue link and add the link to the matching
DEVEX_NOTES entry.

## cardano-init: `doctor` outside a project checks only `just`

`cardano-init doctor` in an empty directory reports `just` and nothing else.
After scaffolding with `--on-chain aiken --devnet yaci`, the scaffold output
lists `aiken` and `yaci-devkit` as missing too.

Suggestion: accept the role flags on `doctor` so the toolchain can be checked
before the first scaffold. Version: cardano-init 0.6.1, Arch Linux.

## cardano-init: generated `.gitignore` misses Yaci runtime files

After `just test` with Yaci DevKit installed, `devnet/.yaci-devnet.log`,
`devnet/logs/` and `devnet/yaci-cli.history` appear untracked.

Suggestion: add the three patterns to the generated `.gitignore`.
Version: cardano-init 0.6.1, Yaci DevKit 0.12.

## yaci-devkit: `--version` starts a devnet

```
npm i -g @bloxbean/yaci-devkit@0.12
yaci-devkit --version
```

launches `yaci-cli` (prints a PID), writes `logs/` and `yaci-cli.history` into
the current directory, and does not exit.

## yaci-store: wrong `data_hash` for inline datums on the address endpoint

`GET /addresses/{addr}/utxos` reports a `data_hash` for UTxOs with an inline
datum that is not the blake2b-256 of the returned `inline_datum` bytes
(`d908…` reported vs `78b0…` computed). `GET /txs/{hash}/utxos` reports `null`
for the same UTxO. Mesh 2.0.1 validates the pair and throws
`its dataHash … is not the hash of its plutusData`.

Repro: create an output with an inline datum built by Mesh (indefinite-length
CBOR lists), fetch it through `provider.fetchAddressUTxOs`, compare
`resolveDataHash(plutusData, "CBOR")` with `dataHash`. Likely the indexer
hashes a re-encoded definite-length form. Version: Yaci DevKit 0.12.

## contracts-library (meshjs): `lockParts` default min-UTxO too low for a token stream

`lockParts` defaults to 1.5 ADA on the stream output. With a script-credential
datum and one native token Mesh needs about 1.68 ADA and refuses to build
(`holds 1500000 lovelace, less than the 1680900 it needs`). Passing
`minUtxoLovelace` works.

Suggestion: compute the default from the output, or document the override.
Version: `@contracts-library/meshjs` 0.2.0, `@meshsdk/core` 2.0.1.

## contracts-library (docs): no helper or example for reference scripts

`smart_wallet` compiles to 5.8 KB and each spender to 2.0 to 2.5 KB, so a
wallet with five spenders cannot spend with inline scripts under the 16 KB
limit. The MeshJS builders attach scripts inline. Reference scripts work via
Mesh's `PlutusScriptInput`, but there is no publish helper or e2e example.

Suggestion: a `publishReferenceScripts` helper and one e2e test using it. A
note in the smart-wallet spec on agent-style wallets (member = bot key,
admin = human) would also help.

## aiken: no warning when `Data` is compared against an upcast concrete value

```aiken
let datums: List<Data> = ...
list.has(datums, output.datum)   // output.datum : Datum, upcast to Data
```

type-checks and is always `False`. Caught by a positive unit test; would have
failed on-chain otherwise. A warning on equality between `Data` and a value of
a concrete type that is implicitly upcast would catch this. Version: v1.1.24.
