import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "./api";

export type User = { id: string; email: string; name: string; prefs: { inApp: boolean; minDropPct: number; predictions: boolean; dailyCap: number } };

type Session = { user: User | null; unread: number; loading: boolean; refresh: () => Promise<void>; setUser: (u: User | null) => void };

const Ctx = createContext<Session>({ user: null, unread: 0, loading: true, refresh: async () => {}, setUser: () => {} });

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      const r = await api<{ user: User | null; unread?: number }>("/me");
      setUser(r.user);
      setUnread(r.unread ?? 0);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 30_000);
    return () => clearInterval(t);
  }, [refresh]);
  return <Ctx.Provider value={{ user, unread, loading, refresh, setUser }}>{children}</Ctx.Provider>;
}

export const useSession = () => useContext(Ctx);
