import { createContext, useContext, useState } from "react";
import type { ReactNode } from "react";

/**
 * The sidebar switches from the global navigation to a server's own tabs
 * (Console, Files, Startup, …) while a server page is open. ServerDetail
 * registers its tab list here; the Sidebar renders it.
 */

export interface ServerNavItem {
  key: string;
  label: string;
  icon: ReactNode;
}

export interface ServerNavState {
  serverName: string;
  items: ServerNavItem[];
  active: string;
  onSelect: (key: string) => void;
}

interface ServerNavCtx {
  nav: ServerNavState | null;
  setNav: (nav: ServerNavState | null) => void;
}

const Ctx = createContext<ServerNavCtx>({ nav: null, setNav: () => {} });

export function ServerNavProvider({ children }: { children: ReactNode }) {
  const [nav, setNav] = useState<ServerNavState | null>(null);
  return <Ctx.Provider value={{ nav, setNav }}>{children}</Ctx.Provider>;
}

export function useServerNav() {
  return useContext(Ctx);
}
