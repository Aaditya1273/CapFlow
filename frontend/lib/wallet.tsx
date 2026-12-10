"use client";
/** The connected CIP-30 wallet (the owner's), shared across pages. */
import { BrowserWallet } from "@meshsdk/core";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";

interface WalletState {
  installed: { name: string; icon: string; id: string }[];
  wallet: BrowserWallet | null;
  address: string | null;
  connect: (id: string) => Promise<void>;
  disconnect: () => void;
  error: string | null;
}

const Ctx = createContext<WalletState | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [installed, setInstalled] = useState<WalletState["installed"]>([]);
  const [wallet, setWallet] = useState<BrowserWallet | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setInstalled(BrowserWallet.getInstalledWallets().map((w) => ({ name: w.name, icon: w.icon, id: w.id })));
  }, []);

  const connect = useCallback(async (id: string) => {
    setError(null);
    try {
      const w = await BrowserWallet.enable(id);
      if ((await w.getNetworkId()) !== 0) throw new Error("Switch the wallet to a test network (preprod).");
      setWallet(w);
      setAddress(await w.getChangeAddress());
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  const disconnect = useCallback(() => {
    setWallet(null);
    setAddress(null);
  }, []);

  return <Ctx.Provider value={{ installed, wallet, address, connect, disconnect, error }}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v;
}
