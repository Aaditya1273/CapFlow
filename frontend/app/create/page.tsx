"use client";
/** Create a CapFlow wallet: the agent, its payees and its limits. */
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";

import { createWallet, type PolicyForm, type WalletRecord } from "@/lib/flows";
import { type AppConfig, fetchConfig, loadLocal, saveLocal } from "@/lib/store";
import { useWallet } from "@/lib/wallet";

const STEPS = ["seeds", "settings", "refs0", "refs1", "refs2", "wallet"];

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="font-bold">{label}</span>
      {hint && <span className="mt-0.5 block text-sm text-muted">{hint}</span>}
      <span className="mt-2 block">{children}</span>
    </label>
  );
}

const input = "w-full rounded-md border border-line bg-surface px-3 py-2";

export default function CreateWallet() {
  const router = useRouter();
  const { wallet, address } = useWallet();
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [form, setForm] = useState({
    label: "Research agent",
    agentAddress: "",
    payees: "",
    policy: "",
    name: "",
    ticker: "tUSDM",
    capPerWindow: 10,
    windowMinutes: 60,
    escalationAbove: 5,
    adaPerDay: 40,
  });
  const [progress, setProgress] = useState<{ step: string; detail: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resume, setResume] = useState<WalletRecord | null>(null);

  useEffect(() => {
    fetchConfig().then((c) => {
      setCfg(c);
      const d = c.deployment as (WalletRecord & { stablecoin?: { policy: string; name: string; ticker: string }; addresses?: Record<string, string> }) | null;
      if (d?.stablecoin) {
        setForm((f) => ({
          ...f,
          policy: d.stablecoin!.policy,
          name: d.stablecoin!.name,
          ticker: d.stablecoin!.ticker,
          payees: d.addresses?.payee ?? f.payees,
        }));
      }
    });
    const unfinished = loadLocal().find((r) => !r.txs.wallet);
    if (unfinished) setResume(unfinished);
  }, []);

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: typeof form[k] === "number" ? Number(e.target.value) : e.target.value });

  async function run(record?: WalletRecord) {
    if (!wallet || !address || !cfg) {
      setError("Connect the owner wallet first: it signs the setup and becomes the wallet's admin.");
      return;
    }
    setError(null);
    const policy: PolicyForm = {
      label: form.label,
      agentAddress: form.agentAddress.trim(),
      payees: form.payees.split(/\s+/).filter(Boolean),
      stablecoin: { policy: form.policy.trim(), name: form.name.trim(), ticker: form.ticker },
      units: 1_000_000,
      capPerWindow: form.capPerWindow,
      windowMinutes: form.windowMinutes,
      escalationAbove: form.escalationAbove,
      adaPerDay: form.adaPerDay,
    };
    if (!record) {
      if (!policy.agentAddress.startsWith("addr_test")) return setError("Enter the agent's preprod address (addr_test…).");
      if (policy.payees.length === 0) return setError("Add at least one payee the agent may pay.");
      if (!/^[0-9a-f]{56}$/.test(policy.stablecoin.policy)) return setError("The stablecoin policy id is 56 hex characters.");
    }
    try {
      const done = await createWallet({
        net: cfg.network,
        origin: window.location.origin,
        owner: address,
        signer: wallet,
        form: policy,
        record,
        save: saveLocal,
        progress: (step, detail) => setProgress({ step, detail }),
      });
      saveLocal(done);
      router.push("/dashboard");
    } catch (err) {
      setError(`${(err as Error).message} Your progress is saved; press Create wallet again to continue.`);
      const unfinished = loadLocal().find((r) => !r.txs.wallet);
      if (unfinished) setResume(unfinished);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void run(resume ?? undefined);
  }

  const doneSteps = progress ? STEPS.indexOf(progress.step) : -1;

  return (
    <div className="mt-6 max-w-2xl">
      <h1 className="text-3xl font-bold">Create a wallet for an agent</h1>
      <p className="mt-2 text-muted">
        The agent signs payments; the owner (the wallet you connect) sets these limits and can freeze or close the wallet. The limits live in on-chain
        scripts, so a compromised agent cannot exceed them.
      </p>

      {resume && (
        <p className="mt-6 rounded-md bg-allow-soft px-4 py-3 text-[15px]">
          Setup of “{resume.label}” stopped part-way. Create wallet continues it from the last confirmed step.
        </p>
      )}

      <form onSubmit={submit} className="mt-8 space-y-7">
        {!resume && (
          <>
            <Field label="Name">
              <input className={input} value={form.label} onChange={set("label")} required />
            </Field>
            <Field label="Agent address" hint="The key the agent (its MCP server) signs with. It is the only key that can move funds within the limits.">
              <input className={input} value={form.agentAddress} onChange={set("agentAddress")} placeholder="addr_test1…" required />
            </Field>
            <Field label="Payees" hint="One address per line. The agent can pay these and nobody else.">
              <textarea className={`${input} h-24`} value={form.payees} onChange={set("payees")} required />
            </Field>
            <div className="grid gap-6 sm:grid-cols-3">
              <Field label={`Budget (${form.ticker})`}>
                <input className={input} type="number" min={0} step="0.01" value={form.capPerWindow} onChange={set("capPerWindow")} />
              </Field>
              <Field label="Per window (minutes)">
                <input className={input} type="number" min={1} value={form.windowMinutes} onChange={set("windowMinutes")} />
              </Field>
              <Field label={`Owner co-signs above (${form.ticker})`}>
                <input className={input} type="number" min={0} step="0.01" value={form.escalationAbove} onChange={set("escalationAbove")} />
              </Field>
            </div>
            <Field label="Fees and deposits per day (ADA)" hint="Caps the ADA the wallet can lose to fees and payee min-UTxO.">
              <input className={input} type="number" min={1} value={form.adaPerDay} onChange={set("adaPerDay")} />
            </Field>
            <details className="rounded-md border border-line px-4 py-3">
              <summary className="cursor-pointer font-bold">Stablecoin</summary>
              <div className="mt-4 grid gap-4 sm:grid-cols-[2fr_1fr_1fr]">
                <Field label="Policy id">
                  <input className={input} value={form.policy} onChange={set("policy")} />
                </Field>
                <Field label="Asset name (hex)">
                  <input className={input} value={form.name} onChange={set("name")} />
                </Field>
                <Field label="Ticker">
                  <input className={input} value={form.ticker} onChange={set("ticker")} />
                </Field>
              </div>
            </details>
          </>
        )}

        {error && <p className="rounded-md bg-stop-soft px-4 py-3 text-[15px]">{error}</p>}

        {progress && (
          <ol className="space-y-1 text-[15px]">
            {STEPS.map((s, i) => (
              <li key={s} className={i < doneSteps ? "text-muted line-through" : i === doneSteps ? "font-bold" : "text-muted"}>
                {i === doneSteps ? progress.detail : s === "seeds" ? "Prepare seed UTxOs" : s === "settings" ? "Launch settings" : s === "wallet" ? "Mint the wallet" : `Publish reference scripts (${Number(s.slice(-1)) + 1} of 3)`}
              </li>
            ))}
          </ol>
        )}

        <button type="submit" disabled={!!progress && progress.step !== "done" && !error} className="rounded-md bg-allow px-5 py-2.5 font-bold text-white disabled:opacity-50">
          {progress && !error && progress.step !== "done" ? "Creating… approve each transaction in your wallet" : "Create wallet"}
        </button>
        <p className="text-sm text-muted">Setup is six transactions, about 150 ADA in total, most of it refundable deposits and permanent reference scripts.</p>
      </form>
    </div>
  );
}
