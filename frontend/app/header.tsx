"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { useWallet } from "@/lib/wallet";

const NAV = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/create", label: "Create wallet" },
  { href: "/fund", label: "Fund stream" },
];

export function Header() {
  const path = usePathname();
  const { installed, address, connect, disconnect, error } = useWallet();
  const [open, setOpen] = useState(false);
  return (
    <header className="mx-auto flex max-w-[960px] flex-wrap items-center gap-x-8 gap-y-3 px-4 py-6 sm:px-6">
      <Link href="/" className="text-xl font-bold tracking-tight">
        CapFlow
      </Link>
      <nav className="flex gap-5 text-[15px]">
        {NAV.map((n) => (
          <Link
            key={n.href}
            href={n.href}
            className={path === n.href ? "font-bold underline decoration-allow decoration-2 underline-offset-[6px]" : "text-muted hover:text-ink"}
          >
            {n.label}
          </Link>
        ))}
      </nav>
      <div className="relative ml-auto">
        {address ? (
          <button onClick={disconnect} className="rounded-md border border-line bg-surface px-3 py-1.5 text-sm" title="Disconnect">
            Owner {address.slice(0, 12)}…{address.slice(-6)}
          </button>
        ) : (
          <button onClick={() => setOpen(!open)} className="rounded-md bg-ink px-3 py-1.5 text-sm text-paper">
            Connect owner wallet
          </button>
        )}
        {open && !address && (
          <div className="absolute right-0 z-10 mt-2 w-64 rounded-md border border-line bg-surface p-2 shadow-lg">
            {installed.length === 0 && <p className="p-2 text-sm text-muted">No Cardano wallet extension found. Install Eternl or Lace and switch it to preprod.</p>}
            {installed.map((w) => (
              <button
                key={w.id}
                onClick={() => {
                  setOpen(false);
                  void connect(w.id);
                }}
                className="flex w-full items-center gap-3 rounded px-2 py-2 text-left text-sm hover:bg-paper"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={w.icon} alt="" className="h-5 w-5" />
                {w.name}
              </button>
            ))}
          </div>
        )}
        {error && <p className="absolute right-0 mt-2 w-64 text-sm text-stop">{error}</p>}
      </div>
    </header>
  );
}
