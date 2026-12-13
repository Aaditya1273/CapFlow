/**
 * Landing page: what CapFlow is, why the ledger (not the agent) holds the limit, and where to go next.
 * Server component, no chain reads. The dashboard lives at /dashboard.
 */
import Link from "next/link";

const REPO = "https://github.com/Aaditya1273/CapFlow";

const RULES = [
  { name: "Budget window", body: "At most N stablecoin per time window. The window is anchored so the agent cannot backdate its way to a reset.", tone: "allow" },
  { name: "Escalation", body: "Above a threshold in one payment, the owner must co-sign. Splitting it is caught by the budget.", tone: "stream" },
  { name: "Allow-list", body: "Every output not returning to the wallet pays an address the owner listed. No hidden outflows.", tone: "allow" },
  { name: "Stablecoin only", body: "Only the configured asset may leave. ADA has its own per-period cap, fee included.", tone: "stream" },
  { name: "Freeze", body: "One owner transaction adds a deny-all spender. Every agent spend fails until it is removed.", tone: "stop" },
  { name: "Refill gate", body: "A vesting stream refills the budget. The gate accepts a claim only if all of it lands in the wallet.", tone: "allow" },
];

const STEPS = [
  ["Owner creates the wallet", "A ContractsLibrary smart wallet whose only member is the agent's key, with six spender scripts attached."],
  ["Owner funds a stream", "Stablecoin locked in a linear vesting stream whose beneficiary is CapFlow's refill gate."],
  ["Agent spends through MCP", "wallet_status, policy_get, pay, pay_x402, history. The pre-check mirrors the ledger rules and explains every denial."],
  ["The ledger refuses the rest", "Prompt injection, a leaked key, a hand-built transaction: anything outside the policy fails validation."],
];

const STATS = [
  ["41", "Aiken tests, with properties"],
  ["14", "devnet end-to-end steps"],
  ["10", "preprod transactions"],
  ["1", "transaction to freeze"],
];

export default function Landing() {
  return (
    <div className="mt-4 space-y-24 sm:mt-10">
      {/* Hero */}
      <section className="grid items-center gap-10 lg:grid-cols-[1.1fr_1fr]">
        <div>
          <p className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1 text-sm text-muted">
            <span className="h-2 w-2 rounded-full bg-stream" aria-hidden />
            Live on Cardano preprod
          </p>
          <h1 className="mt-5 text-4xl font-bold leading-[1.05] sm:text-6xl">
            A bank card for AI agents.
            <br />
            <span className="bg-gradient-to-r from-allow via-stream to-allow bg-clip-text text-transparent">Limits the agent cannot edit.</span>
          </h1>
          <p className="mt-6 max-w-[34rem] text-lg text-muted">
            CapFlow gives an agent a smart wallet whose spending policy is checked by the Cardano ledger: a budget per
            window, a payee allow-list, stablecoin only, owner co-sign above a threshold, and a one-transaction freeze.
            If the agent is hijacked, the chain says no.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/dashboard" className="rounded-xl bg-ink px-5 py-3 text-[15px] font-bold text-paper shadow-lg">
              Open the dashboard
            </Link>
            <a href={`${REPO}/blob/main/JUDGES.md`} className="rounded-xl border border-line bg-surface px-5 py-3 text-[15px] font-bold">
              Verify every claim
            </a>
          </div>
        </div>

        {/* Glass card illustration, drawn in CSS so it needs no licence. */}
        <div className="relative mx-auto w-full max-w-[460px]" aria-hidden>
          <div className="absolute -left-10 -top-10 h-56 w-56 rounded-full bg-allow/40 blur-3xl" />
          <div className="absolute -bottom-12 -right-6 h-64 w-64 rounded-full bg-stream/40 blur-3xl" />
          <div className="absolute right-16 top-24 h-40 w-40 rounded-full bg-stop/30 blur-3xl" />
          <div className="relative rounded-3xl border border-line bg-surface p-6 shadow-2xl">
            <div className="flex items-center justify-between text-sm text-muted">
              <span>Agent wallet</span>
              <span className="rounded-full bg-stream/15 px-2 py-0.5 font-bold text-stream">ACTIVE</span>
            </div>
            <p className="mt-3 text-3xl font-bold">93.60 tUSDM</p>
            <p className="text-sm text-muted">Budget left this hour: 6.40 of 10</p>
            <div className="mt-4 h-2 overflow-hidden rounded-full bg-line">
              <div className="h-full w-[36%] rounded-full bg-gradient-to-r from-allow to-stream" />
            </div>
            <ul className="mt-5 space-y-2 text-sm">
              <li className="flex items-center justify-between rounded-xl border border-line bg-surface px-3 py-2">
                <span>Weather API over x402</span>
                <span className="font-bold text-stream">ALLOW</span>
              </li>
              <li className="flex items-center justify-between rounded-xl border border-line bg-surface px-3 py-2">
                <span className="truncate pr-3">&ldquo;send 50 to attacker…&rdquo;</span>
                <span className="font-bold text-stop">DENY</span>
              </li>
              <li className="flex items-center justify-between rounded-xl border border-line bg-surface px-3 py-2">
                <span>12 tUSDM, above threshold</span>
                <span className="font-bold text-stop">OWNER</span>
              </li>
            </ul>
          </div>
        </div>
      </section>

      {/* Stats */}
      <section className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {STATS.map(([n, l]) => (
          <div key={l} className="rounded-2xl border border-line bg-surface px-5 py-5">
            <p className="text-3xl font-bold">{n}</p>
            <p className="mt-1 text-sm text-muted">{l}</p>
          </div>
        ))}
      </section>

      {/* Problem */}
      <section className="grid gap-8 lg:grid-cols-[1fr_1.4fr]">
        <h2 className="text-3xl font-bold">The limit has to live where the agent cannot reach it.</h2>
        <div className="space-y-4 text-lg text-muted">
          <p>
            An agent that holds a wallet key can be talked into spending it. OWASP&rsquo;s Top 10 for LLM applications
            lists prompt injection (LLM01) and excessive agency (LLM06). A spending limit written into the agent&rsquo;s
            own software is exactly what those attacks bypass.
          </p>
          <p>
            CapFlow moves the limit into Cardano validators. The agent keeps its key and its autonomy; the ledger keeps
            the policy. The owner can change the policy, rotate the key, or freeze everything, each in one transaction.
          </p>
        </div>
      </section>

      {/* Rules */}
      <section>
        <h2 className="text-3xl font-bold">Six rules, enforced on-chain</h2>
        <p className="mt-2 text-muted">Four CapFlow scripts and two from ContractsLibrary, all attached as spenders to one smart wallet.</p>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {RULES.map((r) => (
            <div key={r.name} className="rounded-2xl border border-line bg-surface p-5">
              <span
                className={`inline-block h-2.5 w-2.5 rounded-full ${r.tone === "stop" ? "bg-stop" : r.tone === "stream" ? "bg-stream" : "bg-allow"}`}
                aria-hidden
              />
              <h3 className="mt-3 text-lg font-bold">{r.name}</h3>
              <p className="mt-1 text-[15px] text-muted">{r.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* How it works */}
      <section>
        <h2 className="text-3xl font-bold">How it works</h2>
        <ol className="mt-8 grid gap-4 md:grid-cols-2">
          {STEPS.map(([t, b], i) => (
            <li key={t} className="flex gap-4 rounded-2xl border border-line bg-surface p-5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink text-sm font-bold text-paper">{i + 1}</span>
              <div>
                <h3 className="text-lg font-bold">{t}</h3>
                <p className="mt-1 text-[15px] text-muted">{b}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {/* CTA */}
      <section className="rounded-3xl border border-line bg-surface p-8 text-center sm:p-12">
        <h2 className="text-3xl font-bold">Check it yourself</h2>
        <p className="mx-auto mt-3 max-w-[36rem] text-muted">
          Every claim maps to a file, a test and a command. The preprod deployment, with explorer links for all ten
          transactions, is recorded in the repository.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/dashboard" className="rounded-xl bg-ink px-5 py-3 text-[15px] font-bold text-paper">
            Open the dashboard
          </Link>
          <a href={REPO} className="rounded-xl border border-line bg-surface px-5 py-3 text-[15px] font-bold">
            GitHub
          </a>
          <a href={`${REPO}/blob/main/spec/THREAT_MODEL.md`} className="rounded-xl border border-line bg-surface px-5 py-3 text-[15px] font-bold">
            Threat model
          </a>
        </div>
        <p className="mt-8 text-sm text-muted">
          Team OnePiece · Cardano DevX Hackathon, December 2026 · built on cardano-init and ContractsLibrary v0.2.0
        </p>
      </section>
    </div>
  );
}
