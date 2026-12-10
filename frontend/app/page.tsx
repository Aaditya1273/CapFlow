"use client";
/**
 * Dashboard: how much the agent can still spend, and the switch that stops it.
 */
import type { Capflow, WalletView } from "@capflow/sdk";
import { deserializeAddress } from "@meshsdk/core";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import { makeCapflow, makeProvider } from "@/lib/chain";
import { refill, setFrozen, type WalletRecord } from "@/lib/flows";
import { allWallets, type AppConfig, fetchConfig, walletId } from "@/lib/store";
import { useWallet } from "@/lib/wallet";

const UNITS = 1_000_000;

interface Stream {
  held: bigint;
  vestedShare: number;
}

interface Activity {
  tx_hash: string;
  block_time?: number;
}

function fmt(units: number | bigint, ticker: string): string {
  const n = Number(units) / UNITS;
  return `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${ticker}`;
}

function short(hash: string): string {
  return `${hash.slice(0, 10)}…${hash.slice(-8)}`;
}

function when(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export default function Dashboard() {
  const { wallet, address } = useWallet();
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [cf, setCf] = useState<Capflow | null>(null);
  const [view, setView] = useState<WalletView | null>(null);
  const [stream, setStream] = useState<Stream | null>(null);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    fetchConfig().then(setCfg).catch((e) => setLoadError(String(e)));
  }, []);

  const wallets = useMemo(() => allWallets(cfg), [cfg]);
  const record: WalletRecord | undefined = wallets.find((w) => walletId(w) === selected) ?? wallets[0];

  const load = useCallback(async () => {
    if (!cfg || !record) return;
    setLoadError(null);
    try {
      const c = await makeCapflow(cfg.network, window.location.origin, record);
      setCf(c);
      setView(await c.view());
      const [s] = await c.streams();
      if (s && record.stream) {
        const unit = record.config.stablecoin.policy + record.config.stablecoin.name;
        const held = BigInt(s.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
        const { startTime, endTime } = record.stream;
        setStream({ held, vestedShare: Math.min(1, Math.max(0, (Date.now() - startTime) / (endTime - startTime))) });
      } else setStream(null);
      const provider = makeProvider(cfg.network, window.location.origin);
      const rows = (await provider.get(`addresses/${c.scripts.walletAddress}/transactions?order=desc&count=20`)) as Activity[];
      setActivity(Array.isArray(rows) ? rows : []);
    } catch (err) {
      setLoadError((err as Error).message);
    }
  }, [cfg, record]);

  useEffect(() => {
    void load();
  }, [load]);

  const isOwner = !!(address && record && deserializeAddress(address).pubKeyHash === record.config.owner);
  const ticker = record?.ticker ?? "tUSDM";

  async function act(label: string, run: () => Promise<string>) {
    if (!wallet || !address) {
      setNotice({ kind: "error", text: "Connect the owner wallet first." });
      return;
    }
    setBusy(label);
    setNotice(null);
    try {
      const hash = await run();
      setNotice({ kind: "ok", text: `${label} confirmed in transaction ${hash.slice(0, 16)}…` });
      await load();
    } catch (err) {
      setNotice({ kind: "error", text: `${label} failed: ${(err as Error).message}` });
    } finally {
      setBusy(null);
    }
  }

  if (!cfg) return <p className="text-muted">Loading…</p>;
  if (!record)
    return (
      <section className="mt-16 max-w-prose">
        <h1 className="text-3xl font-bold">No wallet yet</h1>
        <p className="mt-3 text-muted">
          Give an AI agent a spending account the chain itself keeps in check.{" "}
          <Link href="/create" className="text-allow underline">
            Create a wallet
          </Link>{" "}
          or run <code>just deploy-preprod</code> to publish the demo wallet.
        </p>
      </section>
    );

  const { budget, escalation, payees, ada } = record.config;
  const windowOver = view ? Date.now() - 30_000 >= view.budget.windowStart + budget.windowMs : true;
  const used = view && !windowOver ? view.budget.spent : 0;
  const left = budget.cap - used;
  const share = budget.cap > 0 ? left / budget.cap : 0;
  const frozen = view?.frozen ?? false;
  const txLink = (h: string) => (cfg.explorer ? `${cfg.explorer}/transaction/${h}` : null);

  return (
    <div className="mt-6 space-y-12">
      {wallets.length > 1 && (
        <label className="flex items-center gap-3 text-sm text-muted">
          Wallet
          <select
            className="rounded-md border border-line bg-surface px-2 py-1 text-ink"
            value={walletId(record)}
            onChange={(e) => setSelected(e.target.value)}
          >
            {wallets.map((w) => (
              <option key={walletId(w)} value={walletId(w)}>
                {w.label}
              </option>
            ))}
          </select>
        </label>
      )}

      <section className="grid gap-8 sm:grid-cols-[1fr_auto] sm:items-end">
        <div className="min-w-0">
          <p className="text-[15px] text-muted">{record.label}: the agent can still spend</p>
          <p className={`mt-1 text-6xl font-bold leading-none tracking-tight sm:text-7xl ${frozen ? "text-stop" : ""}`}>
            {!view ? "…" : frozen ? "Nothing" : fmt(left, ticker)}
          </p>
          <div
            className={`mt-5 h-4 w-full overflow-hidden rounded-full ${frozen ? "bg-stop-soft" : "bg-allow-soft"}`}
            role="meter"
            aria-valuemin={0}
            aria-valuemax={budget.cap}
            aria-valuenow={frozen ? 0 : left}
            aria-label="Budget left this window"
          >
            <div className={`h-full rounded-full ${frozen ? "bg-stop" : "bg-allow"} transition-[width] duration-700`} style={{ width: `${!view || frozen ? 0 : share * 100}%` }} />
          </div>
          <p className="mt-2 text-[15px] text-muted">
            {!view
              ? "Reading the wallet from the chain."
              : frozen
              ? "Frozen by the owner. Every payment the agent signs is refused on-chain."
              : `${fmt(used, ticker)} of ${fmt(budget.cap, ticker)} used this ${budget.windowMs / 60_000}-minute window. ${
                  windowOver ? "The next payment opens a new window." : `Resets at ${when(view!.budget.windowStart + budget.windowMs)}.`
                }`}
          </p>
        </div>

        <button
          role="switch"
          aria-checked={!frozen}
          disabled={!view || busy !== null || !isOwner}
          onClick={() => cf && act(frozen ? "Unfreeze" : "Freeze", () => setFrozen({ cf, owner: address!, signer: wallet!, frozen: !frozen, provider: makeProvider(cfg.network, window.location.origin) }))}
          title={isOwner ? undefined : "Connect the owner wallet to use this switch"}
          className="group flex items-center gap-4 rounded-xl border border-line bg-surface px-4 py-3 text-left disabled:opacity-60"
        >
          <span className={`relative h-14 w-8 rounded-md border-2 ${frozen ? "border-stop bg-stop-soft" : "border-allow bg-allow-soft"}`}>
            <span className={`absolute left-0.5 h-6 w-6 rounded-sm transition-all duration-300 ${frozen ? "bottom-0.5 bg-stop" : "top-0.5 bg-allow"}`} />
          </span>
          <span>
            <span className="block font-bold">{busy === "Freeze" || busy === "Unfreeze" ? "Waiting for the chain…" : frozen ? "Agent frozen" : "Agent can pay"}</span>
            <span className="block text-sm text-muted">{frozen ? "Flip to let it pay again" : "Flip to freeze in one transaction"}</span>
          </span>
        </button>
      </section>

      {notice && <p className={`rounded-md px-4 py-3 text-[15px] ${notice.kind === "ok" ? "bg-allow-soft" : "bg-stop-soft"}`}>{notice.text}</p>}
      {loadError && <p className="rounded-md bg-stop-soft px-4 py-3 text-[15px]">Could not read the wallet: {loadError}</p>}

      <dl className="grid grid-cols-2 gap-6 border-y border-line py-6 sm:grid-cols-4 [&>div]:min-w-0">
        <div>
          <dt className="text-sm text-muted">Held by the wallet</dt>
          <dd className="mt-1 text-xl font-bold">{view ? fmt(view.stablecoin, ticker) : "…"}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted">Owner co-signs above</dt>
          <dd className="mt-1 text-xl font-bold">{fmt(escalation.threshold, ticker)}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted">Fees used today</dt>
          <dd className="mt-1 text-xl font-bold">
            {view ? `${(view.ada.accSpend / 1e6).toFixed(2)} of ${ada.maxSpend / 1e6} ADA` : "…"}
          </dd>
        </div>
        <div>
          <dt className="text-sm text-muted">Wallet address</dt>
          <dd className="mt-1 truncate text-sm" title={cf?.scripts.walletAddress}>
            {cf?.scripts.walletAddress ?? "…"}
          </dd>
        </div>
      </dl>

      <div className="grid gap-12 sm:grid-cols-2">
        <section className="min-w-0">
          <h2 className="text-lg font-bold">Who the agent may pay</h2>
          <p className="mt-1 text-[15px] text-muted">Any other address is refused by the ledger. Only the owner can change this list.</p>
          <ul className="mt-4 space-y-2">
            {payees.map((p) => (
              <li key={p} className="truncate rounded-md bg-surface px-3 py-2 text-sm" title={p}>
                {p}
              </li>
            ))}
          </ul>
        </section>

        <section className="min-w-0">
          <h2 className="text-lg font-bold">Allowance stream</h2>
          {stream && record.stream ? (
            <>
              <p className="mt-1 text-[15px] text-muted">
                {fmt(BigInt(record.stream.total), ticker)} vesting until {new Date(record.stream.endTime).toLocaleDateString()}. Refills can only go into this wallet.
              </p>
              <div className="mt-4 h-2 overflow-hidden rounded-full bg-line" aria-hidden>
                <div className="h-full bg-stream" style={{ width: `${stream.vestedShare * 100}%` }} />
              </div>
              <p className="mt-2 text-sm text-muted">
                {Math.round(stream.vestedShare * 100)}% vested, {fmt(stream.held, ticker)} still in the stream
              </p>
              <button
                disabled={busy !== null || !address}
                onClick={() => cf && act("Refill", () => refill({ cf, record, payer: address!, signer: wallet!, provider: makeProvider(cfg.network, window.location.origin) }))}
                className="mt-4 rounded-md bg-stream px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
              >
                {busy === "Refill" ? "Waiting for the chain…" : "Refill from stream"}
              </button>
            </>
          ) : (
            <p className="mt-1 text-[15px] text-muted">
              No stream yet.{" "}
              <Link href="/fund" className="text-allow underline">
                Fund one
              </Link>{" "}
              so the budget refills on a schedule.
            </p>
          )}
        </section>
      </div>

      <section>
        <h2 className="text-lg font-bold">Recent activity</h2>
        {activity.length === 0 ? (
          <p className="mt-2 text-[15px] text-muted">No transactions yet.</p>
        ) : (
          <ol className="mt-3 divide-y divide-line border-y border-line">
            {activity.map((a) => {
              const link = txLink(a.tx_hash);
              return (
                <li key={a.tx_hash} className="flex flex-wrap items-center justify-between gap-x-4 py-2 text-sm">
                  {link ? (
                    <a href={link} target="_blank" rel="noreferrer" className="text-allow underline" title={a.tx_hash}>
                      {short(a.tx_hash)}
                    </a>
                  ) : (
                    <span title={a.tx_hash}>{short(a.tx_hash)}</span>
                  )}
                  <span className="shrink-0 text-muted">{a.block_time ? new Date(a.block_time * 1000).toLocaleString() : ""}</span>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
}

