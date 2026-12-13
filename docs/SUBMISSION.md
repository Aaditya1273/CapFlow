# Submission — Cardano DevX Hackathon, 10–13 Dec 2026

| | |
|---|---|
| Project | CapFlow — capped, streaming budgets for AI agents, enforced on-chain |
| Team | OnePiece |
| Judges' guide | [JUDGES.md](../JUDGES.md) (claim → code → verify command) |
| Repository | https://github.com/Aaditya1273/CapFlow |
| Submission tag | `submission` (the commit this tag points at is the frozen state) |
| Live dashboard | https://capflow.zen-web.workers.dev |
| Network | Cardano preprod |
| Built on | [`cardano-init`](https://github.com/input-output-hk/cardano-init) scaffold (first commit, untouched) and [ContractsLibrary](https://github.com/input-output-hk/contracts-library) v0.2.0 |

## What is deployed

Every hash, address and transaction is in [`deployments/preprod.json`](../deployments/preprod.json)
and listed with explorer links in the README section *Deployments (preprod)*.
The scripted demo (`just demo-agent`) was run against that deployment on 13 Dec 2026
and every step behaved as the policy says: an x402 payment allowed; a prompt-injected
transfer denied by the MCP pre-check and then refused by the ledger when forced past it;
an above-threshold payment denied; an in-budget payment allowed; an over-budget payment
denied; an owner refill through `refill_gate`; a freeze that blocks the agent; an unfreeze.

## How to verify from a fresh clone

```bash
git clone https://github.com/Aaditya1273/CapFlow && cd CapFlow
git checkout submission
cardano-init doctor
just build          # Aiken validators → blueprint/plutus.json → SDK
just test           # 41 Aiken tests, SDK unit tests, 14-step devnet e2e on a throwaway Yaci devnet
```

Preprod demo (needs a Blockfrost-compatible key, see `.env.example`):

```bash
cp .env.example .env.local      # fill BLOCKFROST_URL / BLOCKFROST_PROJECT_ID
just demo-agent                 # prints ALLOW / DENY per step against the deployed wallet
just frontend                   # landing page on http://localhost:3000, dashboard at /dashboard
```

## Materials

- Pitch deck source: [`docs/pitch/pitch.md`](pitch/pitch.md) (Marp)
- Demo recording script: [`docs/pitch/demo-script.md`](pitch/demo-script.md)
- Specification: [`spec/PROTOCOL.md`](../spec/PROTOCOL.md), [`spec/THREAT_MODEL.md`](../spec/THREAT_MODEL.md), [`spec/LIBRARY_NOTES.md`](../spec/LIBRARY_NOTES.md)
- Developer-experience notes for the organisers: [`DEVEX_NOTES.md`](../DEVEX_NOTES.md), issue drafts in [`docs/upstream-issues.md`](upstream-issues.md)
- Credits for every third-party component: README section *Credits*
