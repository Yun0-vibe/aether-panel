import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";

export interface User {
  id: string;
  email: string;
  role: string;
  displayName?: string;
  bio?: string;
  avatarUrl?: string | null;
  discordId?: string | null;
  discordUsername?: string | null;
  discordAvatar?: string | null;
  totpEnabled?: boolean;
  createdAt?: number;
}

interface AuthState {
  user: User | null;
  setUser: (u: User | null) => void;
  loading: boolean;
  /** True when panel policy forces a second factor this account does not have. */
  mfaSetupRequired: boolean;
  setMfaSetupRequired: (v: boolean) => void;
}

const AuthContext = createContext<AuthState>({
  user: null,
  setUser: () => {},
  loading: true,
  mfaSetupRequired: false,
  setMfaSetupRequired: () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [mfaSetupRequired, setMfaSetupRequired] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/auth/me", { credentials: "include" });
        if (res.ok) {
          const data = await res.json();
          if (!cancelled) {
            setUser(data.user ?? null);
            setMfaSetupRequired(Boolean(data.mfaSetupRequired));
          }
        }
      } catch {
        /* ignore network errors on boot */
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <AuthContext.Provider value={{ user, setUser, loading, mfaSetupRequired, setMfaSetupRequired }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}

/** Convenience hook: true when the session user has admin role. */
export function useIsAdmin() {
  const { user } = useAuth();
  return user?.role === "admin";
}

/**
 * Small helper for JSON API calls.
 * Throws ApiError on non-2xx responses.
 */
export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown) {
    const msg =
      body && typeof body === "object" && "error" in body
        ? String((body as Record<string, unknown>).error)
        : `Request failed (${status})`;
    super(msg);
    this.status = status;
    this.body = body;
  }
}

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown; noRedirect?: boolean; headers?: Record<string, string> } = {}
): Promise<T> {
  const res = await fetch(path, {
    credentials: "include",
    method: opts.method ?? "GET",
    headers: {
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.headers ?? {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401 && !opts.noRedirect) {
    window.location.href = "/login";
    throw new ApiError(401, { error: "Session expired" });
  }
  if (!res.ok) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    throw new ApiError(res.status, body);
  }
  return (await res.json()) as T;
}

/** Live status polled from the server list — used for status badges. */
export interface ServerSummary {
  id: string;
  name: string;
  image: string;
  port: number | null;
  status: string | null;
  userId: string;
  owner?: { id: string; displayName: string; email: string } | null;
  nodeId: string;
  node?: { name: string; host: string } | null;
  ports?: Array<{ port: number; protocol: string }>;
  memoryMB?: number | null;
  cpus?: number | null;
  diskLimitMB?: number | null;
  suspended?: boolean;
  eggId?: string | null;
  eggName?: string | null;
  rconPort?: number | null;
  /** "owner" for owned/administered servers, "subuser" for shared access. */
  via?: "owner" | "subuser";
  /** Effective subuser permissions — null for owners/admins (full access). */
  permissions?: string[] | null;
}

/** True when the session may perform `perm` on this server. Owners/admins
 *  always can; subusers need it listed in server.permissions. */
export function hasServerPerm(server: ServerSummary | null | undefined, perm: string, isAdmin: boolean): boolean {
  if (!server) return false;
  if (isAdmin || server.via !== "subuser") return true;
  return Boolean(server.permissions?.includes(perm));
}

/** Player-facing connect address for a game server. Regular nodes are
 *  `hostname:port`. Full-URL hosts (Codespace forwards) get their port
 *  segment rewritten, e.g. `desk-8080.app.github.dev` + 25565 becomes
 *  `desk-25565.app.github.dev`. Returns null when unknown. */
export function gameAddress(host: string | undefined | null, port: number | null | undefined): string | null {
  if (!host || port == null) return null;
  if (!/^https?:\/\//i.test(host)) return `${host}:${port}`;
  try {
    const hn = new URL(host).hostname;
    // Codespace-style forwards: <name>-<port>.app.github.dev → swap the port
    const segs = hn.replace(/-(\d+)(\.app\.github\.dev|\.gitpod\.io)$/i, `-${port}$2`);
    return segs;
  } catch {
    return `${host}:${port}`;
  }
}

export function useLogoutAndRedirect() {
  const { setUser } = useAuth();
  return useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { credentials: "include", method: "POST" });
    } catch {
      /* ignore */
    }
    setUser(null);
    window.location.href = "/login";
  }, [setUser]);
}

export default AuthContext;
