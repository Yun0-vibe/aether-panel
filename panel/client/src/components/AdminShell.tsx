import { useState } from "react";
import type { ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useAuth, useLogoutAndRedirect } from "../auth/AuthContext";
import { RoleBadge } from "./RoleBadge";
import {
  AetherMark,
  IconClose,
  IconDiscord,
  IconGlobe,
  IconGrid,
  IconLayers,
  IconLogout,
  IconServer,
  IconUsers,
  IconArchive,
  IconActivity,
  IconSparkle,
  IconSettings,
} from "./Icons";
import { useBranding } from "../brand/BrandContext";

const META: Record<string, { title: string; sub: string }> = {
  "/admin": { title: "Admin overview", sub: "Health of the whole panel" },
  "/admin/users": { title: "Users", sub: "Accounts, roles and access" },
  "/admin/nodes": { title: "Nodes", sub: "Machines running your daemons" },
  "/admin/allocations": { title: "Allocations", sub: "IP:port pools your servers claim" },
  "/admin/eggs": { title: "Eggs & nests", sub: "Presets for the creation wizard" },
  "/admin/activity": { title: "Activity", sub: "Audit log of everything that happened" },
  "/admin/branding": { title: "Branding", sub: "Panel name, logo and favicon" },
  "/admin/discord": { title: "Discord sign-in", sub: "OAuth credentials and setup" },
  "/admin/settings": { title: "Panel settings", sub: "2FA policy, email and S3 storage" },
  "/admin/servers": { title: "Servers", sub: "Every provisioned server" },
};

export function AdminShell({ children }: { children: ReactNode }) {
  const [navOpen, setNavOpen] = useState(false);
  const { user } = useAuth();
  const logout = useLogoutAndRedirect();
  const { branding } = useBranding();
  const location = useLocation();
  const meta = META[location.pathname] ?? { title: "Administration", sub: "Aether admin portal" };
  const initials = (user?.email ?? "?").slice(0, 2).toUpperCase();

  const linkCls = ({ isActive }: { isActive: boolean }) =>
    `group flex items-center gap-3 rounded-xl border px-3 py-2.5 text-[13px] font-semibold transition-colors duration-150 ${
      isActive
        ? "border-brand/40 bg-brand/12 text-white"
        : "border-transparent text-text-2 hover:border-white/10 hover:bg-white/5 hover:text-white"
    }`;

  return (
    <div className="relative min-h-screen">
      <div className="app-bg z-[-1]">
        <span className="app-orb orb-1" />
        <span className="app-orb orb-2" />
        <span className="app-orb orb-3" />
        <span className="app-grid-lines" />
      </div>

      {/* Admin sidebar — same Stark theme, blue accent */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[252px] flex-col border-r border-border bg-[#17191f] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          navOpen ? "translate-x-0" : "-translate-x-full"
        } lg:translate-x-0`}
      >
        <div className="flex items-center gap-3 border-b border-border px-4 py-4">
          {branding.logoUrl ? (
            <img src={branding.logoUrl} alt="" className="h-9 w-9 flex-none rounded-[4px] object-contain" />
          ) : (
            <AetherMark size={36} className="flex-none" />
          )}
          <div className="flex min-w-0 flex-col leading-[1.1]">
            <span className="trunc text-[14px] font-bold tracking-wider text-white">
              {(branding.panelName.toUpperCase().split(/\s+/)[0] || "AETHER")} ADMIN
            </span>
            <span className="mt-[3px] text-[8px] font-semibold tracking-[0.24em] text-text-3">
              PORTAL
            </span>
          </div>
          <button
            className="ml-auto grid h-8 w-8 flex-none place-items-center rounded-lg text-text-3 transition-colors hover:bg-white/5 hover:text-white lg:hidden"
            onClick={() => setNavOpen(false)}
            aria-label="Close admin navigation"
          >
            <IconClose size={18} />
          </button>
        </div>

        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 pb-4 pt-2" aria-label="Admin">
          <span className="mb-1 px-2 text-[9.5px] font-black uppercase tracking-[0.16em] text-text-3">
            Administration
          </span>
          <NavLink to="/admin" end className={linkCls} onClick={() => setNavOpen(false)}>
            <IconGrid size={18} className="flex-none opacity-80" />
            <span>Overview</span>
          </NavLink>
          <NavLink to="/admin/users" className={linkCls} onClick={() => setNavOpen(false)}>
            <IconUsers size={18} className="flex-none opacity-80" />
            <span>Users</span>
          </NavLink>
          <NavLink to="/admin/nodes" className={linkCls} onClick={() => setNavOpen(false)}>
            <IconLayers size={18} className="flex-none opacity-80" />
            <span>Nodes</span>
          </NavLink>
          <NavLink to="/admin/allocations" className={linkCls} onClick={() => setNavOpen(false)}>
            <IconGlobe size={18} className="flex-none opacity-80" />
            <span>Allocations</span>
          </NavLink>
          <NavLink to="/admin/eggs" className={linkCls} onClick={() => setNavOpen(false)}>
            <IconArchive size={18} className="flex-none opacity-80" />
            <span>Eggs &amp; nests</span>
          </NavLink>
          <NavLink to="/admin/servers" className={linkCls} onClick={() => setNavOpen(false)}>
            <IconServer size={18} className="flex-none opacity-80" />
            <span>Servers</span>
          </NavLink>
          <NavLink to="/admin/activity" className={linkCls} onClick={() => setNavOpen(false)}>
            <IconActivity size={18} className="flex-none opacity-80" />
            <span>Activity</span>
          </NavLink>
          <NavLink to="/admin/branding" className={linkCls} onClick={() => setNavOpen(false)}>
            <IconSparkle size={18} className="flex-none opacity-80" />
            <span>Branding</span>
          </NavLink>
          <NavLink to="/admin/discord" className={linkCls} onClick={() => setNavOpen(false)}>
            <IconDiscord size={18} className="flex-none opacity-80" />
            <span>Discord</span>
          </NavLink>
          <NavLink to="/admin/settings" className={linkCls} onClick={() => setNavOpen(false)}>
            <IconSettings size={18} className="flex-none opacity-80" />
            <span>Settings</span>
          </NavLink>

          <span className="mb-1 mt-4 px-2 text-[9.5px] font-black uppercase tracking-[0.16em] text-text-3">
            Client area
          </span>
          <Link to="/" className="group flex items-center gap-3 rounded-xl border border-transparent px-3 py-2.5 text-[13px] font-semibold text-text-2 transition-all duration-200 hover:border-white/10 hover:bg-white/5 hover:text-white" onClick={() => setNavOpen(false)}>
            <IconLogout size={18} className="flex-none rotate-180 opacity-80" />
            <span>Back to panel</span>
          </Link>
        </nav>

        <div className="border-t border-white/6 p-3">
          <div className="flex items-center gap-2.5 rounded-xl border border-border bg-white/4 px-3 py-2.5">
            {user?.avatarUrl ? (
              <img src={user.avatarUrl} alt="" className="h-9 w-9 flex-none rounded-full object-cover ring-2 ring-brand/30" />
            ) : (
              <span className="avatar !h-9 !w-9">{initials}</span>
            )}
            <div className="flex min-w-0 flex-1 flex-col items-start gap-[3px]">
              <span className="trunc max-w-full text-[12px] font-semibold text-white" title={user?.email}>
                {user?.email}
              </span>
              <RoleBadge role={user?.role ?? "user"} />
            </div>
            <button
              className="grid h-8 w-8 flex-none place-items-center rounded-lg text-text-3 transition-colors hover:bg-[rgba(248,113,113,0.12)] hover:text-[#fca5a5]"
              onClick={() => void logout()}
              title="Log out"
              aria-label="Log out"
            >
              <IconLogout size={17} />
            </button>
          </div>
          <p className="mt-[7px] text-center text-[10px] font-semibold text-text-3">
            © {new Date().getFullYear()} {branding.panelName}
          </p>
          <p className="mono mt-[4px] text-center text-[9px] tracking-wide text-text-3" title="Build id stamped at compile time">
            build {__BUILD_ID__} · aether core
          </p>
        </div>
      </aside>

      <button
        className={`fixed inset-0 z-30 border-none bg-black/60 lg:hidden ${
          navOpen ? "block animate-[fade-in_200ms_var(--ease)]" : "hidden"
        }`}
        onClick={() => setNavOpen(false)}
        aria-label="Close admin navigation"
        tabIndex={navOpen ? 0 : -1}
      />

      <div className="flex min-h-screen flex-col lg:pl-[252px]">
        <header className="sticky top-0 z-30 flex h-[64px] items-center gap-5 border-b border-border bg-[#17191f] px-[30px]">
          <button
            className="relative grid h-9 w-9 flex-none place-items-center rounded-lg border border-white/10 bg-white/6 transition-colors hover:border-brand/60 hover:text-brand lg:hidden"
            onClick={() => setNavOpen((v) => !v)}
            aria-label="Toggle admin navigation"
            aria-expanded={navOpen}
          >
            <span className={`absolute h-[1.5px] w-[18px] rounded-full bg-[rgba(230,232,235,0.9)] transition-all duration-200 ${navOpen ? "rotate-45" : "-translate-y-[5px]"}`} />
            <span className={`absolute h-[1.5px] w-[18px] rounded-full bg-[rgba(230,232,235,0.9)] transition-all duration-200 ${navOpen ? "opacity-0" : "opacity-100"}`} />
            <span className={`absolute h-[1.5px] w-[18px] rounded-full bg-[rgba(230,232,235,0.9)] transition-all duration-200 ${navOpen ? "-rotate-45" : "translate-y-[5px]"}`} />
          </button>
          <div className="flex min-w-0 flex-col leading-[1.2]">
            <span className="text-[14px] font-bold">{meta.title}</span>
            <span className="mt-[1px] trunc text-[11px] text-text-3">{meta.sub}</span>
          </div>
          <div className="ml-auto flex items-center gap-[10px]">
            <span className="hidden items-center gap-[7px] rounded-full border border-brand/30 bg-brand/10 px-3 py-[6px] text-[11.5px] font-semibold text-brand md:flex">
              Admin portal
            </span>
            <Link
              to="/"
              className="inline-flex h-[34px] items-center gap-2 rounded-lg border border-border bg-white/4 px-3 text-[12.5px] font-semibold text-text-2 transition-all duration-150 hover:border-brand/60 hover:bg-brand/8 hover:text-white"
            >
              Client area
            </Link>
          </div>
        </header>
        <main className="main-content">
          <div className="mx-auto w-full max-w-[1440px]">{children}</div>
        </main>
      </div>
    </div>
  );
}
