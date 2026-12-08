import { createContext, Fragment, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, signedOut, type AuthStatus, type Me, type Role } from "./api";
import { setTimeFormat } from "./format";

interface AuthContext {
  status: AuthStatus;
  me: Me;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  can: (...roles: Role[]) => boolean;
}

const Ctx = createContext<AuthContext | null>(null);

export function useAuth(): AuthContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAuth outside AuthProvider");
  return ctx;
}

/** Loads who is signed in and keeps it current; renders `gate` until there is a usable session. */
export function AuthGate({ gate, children }: { gate: (status: AuthStatus | null, refresh: () => Promise<void>) => ReactNode; children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);

  const refresh = useCallback(async () => {
    setStatus(await api<AuthStatus>("/api/auth/status"));
  }, []);

  useEffect(() => {
    void refresh();
    const again = () => void refresh();
    signedOut.addEventListener("signedout", again);
    signedOut.addEventListener("passwordchange", again);
    return () => {
      signedOut.removeEventListener("signedout", again);
      signedOut.removeEventListener("passwordchange", again);
    };
  }, [refresh]);

  // Times everywhere follow the company's 12-hour or 24-hour choice.
  const timeFormat = status?.company?.timeFormat ?? "12h";
  setTimeFormat(timeFormat);

  if (!status || status.needsSetup || !status.user || status.user.mustChangePassword || status.twoFactorRequired) return <>{gate(status, refresh)}</>;

  const me = status.user;
  const value: AuthContext = {
    status,
    me,
    refresh,
    signOut: async () => {
      await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
      await refresh();
    },
    can: (...roles) => roles.includes(me.role),
  };
  // Keyed by the time format so every page redraws its times when the setting changes.
  return (
    <Ctx.Provider value={value}>
      <Fragment key={timeFormat}>{children}</Fragment>
    </Ctx.Provider>
  );
}
