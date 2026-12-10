"use client";
/** Fund the allowance stream: stablecoin that vests into the wallet over time. */
import { useEffect, useMemo, useState } from "react";

import { makeCapflow, makeProvider } from "@/lib/chain";
import { fundStream } from "@/lib/flows";
import { allWallets, type AppConfig, fetchConfig, saveLocal, walletId } from "@/lib/store";
import { useWallet } from "@/lib/wallet";

const input = "w-full rounded-md border border-line bg-surface px-3 py-2";

export default function Fund() {
  const { wallet, address } = useWallet();
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [selected, setSelected] = useState<string>("");
  const [amount, setAmount] = useState(100);
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    fetchConfig().then(setCfg);
  }, []);
  const wallets = useMemo(() => allWallets(cfg), [cfg]);
  const record = wallets.find((w) => walletId(w) === selected) ?? wallets[0];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!wallet || !address || !cfg || !record) {
      setNotice({ kind: "error", text: "Connect the owner wallet first: it holds the stablecoin and can recover the stream later." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const cf = await makeCapflow(cfg.network, window.location.origin, record);
      const hash = await fundStream({
        cf,
        record,
        owner: address,
        signer: wallet,
        amount,
        units: 1_000_000,
        days,
        provider: makeProvider(cfg.network, window.location.origin),
      });
      saveLocal(record);
      setNotice({ kind: "ok", text: `Stream funded in transaction ${hash.slice(0, 16)}…. Refill from the dashboard as it vests.` });
    } catch (err) {
      setNotice({ kind: "error", text: `Funding failed: ${(err as Error).message}` });
    } finally {
      setBusy(false);
    }
  }

  if (!cfg) return <p className="mt-6 text-muted">Loading…</p>;
  const ticker = record?.ticker ?? "tUSDM";
  const perDay = days > 0 ? amount / days : 0;

  return (
    <div className="mt-6 max-w-xl">
      <h1 className="text-3xl font-bold">Fund the allowance stream</h1>
      <p className="mt-2 text-muted">
        Lock stablecoin once; it vests in a straight line and anyone can move what has vested into the wallet. Nobody can send it anywhere else, and
        you can recover what is left a week after the stream ends.
      </p>
      {!record ? (
        <p className="mt-6 text-muted">Create a wallet first.</p>
      ) : (
        <form onSubmit={submit} className="mt-8 space-y-6">
          {wallets.length > 1 && (
            <label className="block">
              <span className="font-bold">Wallet</span>
              <select className={`${input} mt-2`} value={walletId(record)} onChange={(e) => setSelected(e.target.value)}>
                {wallets.map((w) => (
                  <option key={walletId(w)} value={walletId(w)}>
                    {w.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="grid gap-6 sm:grid-cols-2">
            <label className="block">
              <span className="font-bold">Amount ({ticker})</span>
              <input className={`${input} mt-2`} type="number" min={1} value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
            </label>
            <label className="block">
              <span className="font-bold">Over (days)</span>
              <input className={`${input} mt-2`} type="number" min={1} value={days} onChange={(e) => setDays(Number(e.target.value))} />
            </label>
          </div>
          <p className="text-[15px]">
            That is about <strong>{perDay.toLocaleString(undefined, { maximumFractionDigits: 2 })} {ticker} a day</strong> into the wallet. The agent's
            hourly budget still applies on top.
          </p>
          {notice && <p className={`rounded-md px-4 py-3 text-[15px] ${notice.kind === "ok" ? "bg-allow-soft" : "bg-stop-soft"}`}>{notice.text}</p>}
          <button type="submit" disabled={busy} className="rounded-md bg-stream px-5 py-2.5 font-bold text-white disabled:opacity-50">
            {busy ? "Waiting for the chain…" : `Lock ${amount} ${ticker}`}
          </button>
        </form>
      )}
    </div>
  );
}
