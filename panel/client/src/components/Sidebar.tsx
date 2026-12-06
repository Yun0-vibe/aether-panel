import { NavLink } from "react-router-dom";
import { useAuth, useLogoutAndRedirect } from "../auth/AuthContext";
import { RoleBadge } from "./RoleBadge";
import { useBranding } from "../brand/BrandContext";
import { useServerNav } from "./ServerNav";
import {
  AetherMark,
  IconChevronLeft,
  IconClose,
  IconGrid,
  IconLogout,
  IconServer,
  IconShield,
  IconUsers,
} from "./Icons";

export function Sidebar({ open = false, onNavigate }: { open?: boolean; onNavigate?: () => void }) {
  const { branding } = useBranding();
  const { user } = useAuth();
  const { nav: serverNav } = useServerNav();
  const logout = useLogoutAndRedirect();
  const initials = (user?.email ?? "?").slice(0, 2).toUpperCase();

  const linkCls = ({ isActive }: { isActive: boolean }) =>
    `group flex items-center gap-3 rounded-xl border px-3 py-2.5 text-[13px] font-semibold transition-colors duration-150 ${
      isActive
        ? "border-brand/40 bg-brand/12 text-white"
        : "border-transparent text-text-2 hover:border-white/10 hover:bg-white/5 hover:text-white"
    }`;

  return (
    <aside
      className={`fixed inset-y-0 left-0 z-40 flex w-[252px] flex-col border-r border-border bg-[#17191f] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        open ? "translate-x-0" : "-translate-x-full"
      } lg:translate-x-0`}
    >
      {/* Brand */}
      <div className="flex items-center gap-3 border-b border-border px-4 py-4">
        {branding.logoUrl ? (
          <img src={branding.logoUrl} alt="" className="h-9 w-9 flex-none rounded-[4px] object-contain" />
        ) : (
          <AetherMark size={36} className="flex-none" />
        )}
        <div className="flex min-w-0 flex-col leading-[1.1]">
          <span className="trunc text-[14px] font-bold tracking-wider text-white">
            {branding.panelName.toUpperCase().split(/\s+/)[0]}
          </span>
          <span className="mt-[3px] trunc text-[8px] font-semibold tracking-[0.24em] text-text-3">
            {branding.tagline ? branding.tagline.toUpperCase().slice(0, 24) : "CONTROL PANEL"}
          </span>
        </div>
        <button
          className="ml-auto grid h-8 w-8 flex-none place-items-center rounded-lg text-text-3 transition-colors hover:bg-white/5 hover:text-white lg:hidden"
          onClick={onNavigate}
          aria-label="Close navigation"
        >
          <IconClose size={18} />
        </button>
      </div>

      {/* Nav */}
      {serverNav ? (
        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 pb-4 pt-2" aria-label="Server">
          <NavLink
            to="/servers"
            className="group flex items-center gap-3 rounded-xl border border-transparent px-3 py-2.5 text-[13px] font-semibold text-text-2 transition-colors duration-150 hover:border-white/10 hover:bg-white/5 hover:text-white"
            onClick={onNavigate}
          >
            <IconChevronLeft size={18} className="flex-none opacity-80" />
            <span>All servers</span>
          </NavLink>
          <div className="mb-1 mt-2 flex items-center gap-[7px] px-2">
            <IconServer size={13} className="flex-none text-brand" />
            <span className="trunc text-[11px] font-bold uppercase tracking-[0.1em] text-text-2" title={serverNav.serverName}>
              {serverNav.serverName}
            </span>
          </div>
          {serverNav.items.map((item) => (
            <button
              key={item.key}
              onClick={() => { serverNav.onSelect(item.key); onNavigate?.(); }}
              className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left text-[13px] font-semibold transition-colors duration-150 ${
                serverNav.active === item.key
                  ? "border-brand/40 bg-brand/12 text-white"
                  : "border-transparent text-text-2 hover:border-white/10 hover:bg-white/5 hover:text-white"
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      ) : (
      <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 pb-4 pt-2" aria-label="Primary">
        <span className="mb-1 px-2 text-[9.5px] font-black uppercase tracking-[0.16em] text-text-3">
          Overview
        </span>
        <NavLink to="/" end className={linkCls} onClick={onNavigate}>
          <IconGrid size={18} className="flex-none opacity-80" />
          <span>Dashboard</span>
        </NavLink>
        <NavLink to="/servers" className={linkCls} onClick={onNavigate}>
          <IconServer size={18} className="flex-none opacity-80" />
          <span>Servers</span>
        </NavLink>

        <span className="mb-1 mt-4 px-2 text-[9.5px] font-black uppercase tracking-[0.16em] text-text-3">
          Account
        </span>
        <NavLink to="/profile" className={linkCls} onClick={onNavigate}>
          <IconUsers size={18} className="flex-none opacity-80" />
          <span>Profile</span>
        </NavLink>

        {user?.role === "admin" && (
          <>
            <span className="mb-1 mt-4 px-2 text-[9.5px] font-black uppercase tracking-[0.16em] text-text-3">
              Administration
            </span>
            <NavLink to="/admin" className={linkCls} onClick={onNavigate}>
              <IconShield size={18} className="flex-none opacity-80" />
              <span>Admin portal</span>
            </NavLink>
          </>
        )}
      </nav>
      )}

      {/* User footer card */}
      <div className="border-t border-border p-3">
        <div
          className="flex items-center gap-2.5 rounded-xl border border-border bg-white/4 px-3 py-2.5"
          style={{ isolation: "isolate" }}
        >
          {user?.avatarUrl ? (
            <img src={user.avatarUrl} alt="" className="h-9 w-9 flex-none rounded-full object-cover ring-2 ring-brand/30" />
          ) : (
            <span className="avatar !h-9 !w-9">{initials}</span>
          )}
          <div className="flex min-w-0 flex-1 flex-col items-start gap-[3px]">
            <span className="trunc max-w-full text-[12px] font-semibold text-white" title={user?.email}>
              {user?.email}
            </span>
            <RoleBadge role={(user?.role ?? "user").toLowerCase()} />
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
        <p className="mono mt-[4px] text-center text-[9px] tracking-wide text-text-3" title="Build id stamped at compile time — 'git pull' then rebuild to see it change">
          build {__BUILD_ID__} · aether core
        </p>
      </div>
    </aside>
  );
}
