import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Plus, Palette, Package, Users2, HardDrive, Server, ChevronRight } from "lucide-react";
import { api, ApiError, useAuth } from "../auth/AuthContext";
import type { ServerSummary, User } from "../auth/AuthContext";
import { useToast } from "../components/Toasts";
import { AetherMark, IconClose, IconCopy, IconDiscord, IconDownload, IconPlus, IconUsers, IconLayers, IconServer, IconActivity, IconShield, IconRocket, IconArchive, IconSparkle, IconUpload } from "../components/Icons";
import { RoleBadge } from "../components/RoleBadge";
import { ImageDrop } from "../components/ImageDrop";
import { useBranding } from "../brand/BrandContext";
import { useTilt } from "../hooks/useTilt";
import { useCountUp } from "../hooks/useCountUp";

type AdminUser = User;
interface Node { id: string; name: string; host: string; daemonPort: number; token?: string; token_hint?: string; hasToken?: boolean; heartbeatEnabled?: boolean; }
interface AdminServer extends Omit<ServerSummary, "node"> {
  env?: Record<string, string>; memoryMB?: number; cpus?: number; ports?: EggPort[];
  diskLimitMB?: number; suspended?: boolean; networkMode?: string;
  node?: { name: string; host: string } | null;
}
interface EggPort { port: number; protocol: string; }
interface NodeHealth { id: string; name: string; online: boolean; serverCount: number; version: string | null; }
interface Egg { id: string; name: string; description?: string; image: string; ports?: EggPort[]; env?: Record<string, string>; memoryMB?: number; cpus?: number; }

function PageHead({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="mb-[22px]">
      <h1 className="page-title bg-gradient-to-r from-[#22d3ee] via-[#3b82f6] to-[#a855f7] bg-clip-text text-[clamp(26px,3vw,34px)] font-black tracking-tight text-transparent">{title}</h1>
      <p className="mt-[6px] text-[13.5px] text-text-2">{sub}</p>
    </div>
  );
}

export function AdminOverview() {
  const toast = useToast();
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [nodes, setNodes] = useState<Node[] | null>(null);
  const [servers, setServers] = useState<AdminServer[] | null>(null);

  const load = useCallback(async () => {
    try {
      const [u, n, s] = await Promise.all([
        api<{ users?: AdminUser[] } | AdminUser[]>("/api/admin/users"),
        api<{ nodes?: Node[] } | Node[]>("/api/admin/nodes"),
        api<{ servers?: AdminServer[] } | AdminServer[]>("/api/admin/servers"),
      ]);
      setUsers(Array.isArray(u) ? u : (u.users ?? []));
      setNodes(Array.isArray(n) ? n : (n.nodes ?? []));
      setServers(Array.isArray(s) ? s : (s.servers ?? []));
    } catch (e) { toast.pushError(e); }
  }, [toast]);
  useEffect(() => { void load(); }, [load]);

  const online = (servers ?? []).filter((s) => ["running", "started", "online"].includes((s.status ?? "").toLowerCase())).length;

  return (
    <div className="flex flex-col gap-[22px] rise">
      <PageHead title="Admin overview" sub="Everything happening across the panel, at a glance." />

      <section className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-[14px]">
        <OverviewStat tone="violet" icon={<IconUsers size={18} className="flex-none" />} label="Users" value={users?.length ?? 0} />
        <OverviewStat tone="blue" icon={<IconLayers size={18} className="flex-none" />} label="Nodes" value={nodes?.length ?? 0} />
        <OverviewStat tone="cyan" icon={<IconServer size={18} className="flex-none" />} label="Servers" value={servers?.length ?? 0} />
        <OverviewStat tone="green" icon={<IconActivity size={18} className="flex-none" />} label="Online" value={online} />
      </section>

      <section className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-[14px]">
        <QuickCard to="/admin/servers/new" icon={<Plus size={20} className="flex-none" />} title="Create server" sub="Wizard with game presets" />
        <QuickCard to="/admin/branding" icon={<Palette size={20} className="flex-none" />} title="Branding" sub="Name, logo and favicon" />
        <QuickCard to="/admin/eggs" icon={<Package size={20} className="flex-none" />} title="Eggs & nests" sub="Game presets for the wizard" />
        <QuickCard to="/admin/users" icon={<Users2 size={20} className="flex-none" />} title="Manage users" sub="Create, promote or remove accounts" />
        <QuickCard to="/admin/nodes" icon={<HardDrive size={20} className="flex-none" />} title="Manage nodes" sub="Register daemon machines" />
        <QuickCard to="/admin/servers" icon={<Server size={20} className="flex-none" />} title="Manage servers" sub="Provision and assign game servers" />
      </section>

      <section className="card p-0 overflow-hidden">
        <div className="flex items-center justify-between gap-[12px] border-b border-border px-[15px] py-[13px] bg-white/1">
          <span className="text-[12.5px] font-bold text-text-2">Latest servers</span>
          <Link to="/admin/servers" className="text-[12px] font-semibold text-brand transition-colors hover:text-sky-300">View all</Link>
        </div>
        <table className="table">
          <thead><tr><th>Name</th><th>Image</th><th>Status</th></tr></thead>
          <tbody>
            {(servers ?? []).slice(0, 5).map((s) => (
              <tr key={s.id}>
                <td className="font-semibold">{s.name}</td>
                <td className="mono trunc max-w-[280px]">{s.image}</td>
                <td><span className={`status-badge ${["running", "started", "online"].includes((s.status ?? "").toLowerCase()) ? "badge-green" : "badge-gray"}`}>{(s.status ?? "unknown").toLowerCase()}</span></td>
              </tr>
            ))}
            {servers !== null && servers.length === 0 && (
              <tr><td colSpan={3} className="text-center text-text-3 text-[13px] py-7">No servers provisioned yet</td></tr>
            )}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function OverviewStat({ icon, label, value, tone }: { icon: React.ReactNode; label: string; value: number; tone: "cyan" | "green" | "slate" | "violet" | "blue" }) {
  const tones: Record<string, string> = {
    cyan: "text-sky-300 bg-[rgba(34,211,238,0.11)] border-[rgba(34,211,238,0.26)]",
    green: "text-green-400 bg-[rgba(52,211,153,0.11)] border-[rgba(52,211,153,0.26)]",
    slate: "text-slate-400 bg-[rgba(148,163,184,0.1)] border-[rgba(148,163,184,0.24)]",
    violet: "text-fuchsia-300 bg-[rgba(168,85,247,0.12)] border-[rgba(168,85,247,0.28)]",
    blue: "text-blue-300 bg-[rgba(59,130,246,0.12)] border-[rgba(59,130,246,0.28)]",
  };
  return (
    <StatTileInner tones={tones} icon={icon} label={label} value={value} tone={tone} />
  );
}

function StatTileInner({ tones, icon, label, value, tone }: { tones: Record<string, string>; icon: React.ReactNode; label: string; value: number; tone: string }) {
  const shown = useCountUp(value);
  const tilt = useTilt<HTMLElement>(3.5, 1.015);
  return (
    <article
      ref={tilt.ref}
      onPointerMove={tilt.onPointerMove}
      onPointerLeave={tilt.onPointerLeave}
      className="stat-tile tilt-host relative flex items-center gap-[13px] overflow-hidden rounded-[18px] border border-border bg-surface px-[16px] py-[18px] backdrop-blur-md transition-[border-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group hover:border-brand/60 hover:shadow-[0_22px_44px_-24px_rgba(0,0,0,0.85)]"
    >
      <span className={`grid h-[40px] w-[40px] flex-none place-items-center rounded-[12px] border border-white/10 ${tones[tone]}`}>{icon}</span>
      <div className="flex flex-col leading-[1.2]">
        <span className="font-display text-[25px] font-black tracking-[-0.03em] tabular-nums">{shown}</span>
        <span className="mt-[3px] text-[11.5px] font-bold uppercase tracking-[0.04em] text-text-3">{label}</span>
      </div>
      <span className="stat-sheen absolute inset-0 bg-[linear-gradient(120deg,transparent_40%,rgba(255,255,255,0.06)_50%,transparent_60%)] translate-x-[-100%] transition-transform duration-[900ms] ease-[cubic-bezier(0.22,1,0.36,1)] pointer-events-none group-hover:translate-x-[100%]" />
      <span className="tilt-glare rounded-[18px]" aria-hidden="true" />
    </article>
  );
}

function QuickCard({ to, icon, title, sub }: { to: string; icon: React.ReactNode; title: string; sub: string }) {
  const tilt = useTilt<HTMLAnchorElement>(4, 1.012);
  return (
    <div className="tilt-wrap animate-[fade-up_520ms_var(--ease)_backwards]">
      <Link
        to={to}
        ref={tilt.ref}
        onPointerMove={tilt.onPointerMove}
        onPointerLeave={tilt.onPointerLeave}
        className="tilt-host glass group relative flex items-center gap-[14px] p-5 rounded-[18px] transition-[border-color,box-shadow] duration-200 hover:border-fuchsia-400/50 hover:shadow-[0_22px_44px_-24px_rgba(168,85,247,0.55)]"
      >
        <span className="grid h-[44px] w-[44px] flex-none place-items-center rounded-[13px] bg-[rgba(168,85,247,0.12)] border border-[rgba(168,85,247,0.28)] text-fuchsia-300 transition-transform duration-200 group-hover:scale-110">{icon}</span>
        <div className="min-w-0 flex flex-col">
          <span className="text-[14.5px] font-bold text-white">{title}</span>
          <span className="mt-[2px] text-[12px] text-text-3">{sub}</span>
        </div>
        <span
          className="ml-auto grid h-[26px] w-[26px] flex-none shrink-0 place-items-center rounded-[9px] border border-border bg-white/4 text-text-3 transition-all duration-200 group-hover:border-fuchsia-400/40 group-hover:bg-fuchsia-400/10 group-hover:text-fuchsia-300"
          aria-hidden="true"
        >
          <ChevronRight size={13} />
        </span>
        <span className="tilt-glare rounded-[18px]" aria-hidden="true" />
      </Link>
    </div>
  );
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-[#03060e]/70 p-6 backdrop-blur-[10px] animate-[fade-in_220ms_var(--ease)]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="flex w-full max-w-[580px] flex-col overflow-hidden rounded-[24px] border border-white/12 bg-gradient-to-b from-[rgba(18,25,43,0.97)] to-[rgba(12,17,31,0.97)] shadow-[0_40px_90px_-30px_rgba(0,0,0,0.95)] animate-[modal-in_320ms_var(--ease)]">
        <div className="sticky top-0 z-[1] flex items-center justify-between border-b border-border bg-[rgba(18,25,43,0.96)] px-5 py-4 backdrop-blur-md">
          <h3 className="text-sm font-bold">{title}</h3>
          <button className="grid h-8 w-8 flex-none place-items-center rounded-md text-text-3 transition-colors hover:bg-white/5 hover:text-white" onClick={onClose} aria-label="Close modal">
            <IconClose size={16} />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

const FIELD = "h-[40px] w-full rounded-lg border border-border bg-[rgba(0,0,0,0.26)] px-[13px] text-[13.5px] text-white outline-none transition-all duration-150 focus:border-brand/60 focus:bg-[rgba(34,211,238,0.05)]";

/** Signups on/off switch — persisted server-side, applies instantly. */
function RegistrationSwitch() {
  const toast = useToast();
  const [open, setOpen] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ open: boolean }>("/api/admin/registration")
      .then((d) => setOpen(d.open))
      .catch(() => setOpen(null));
  }, []);

  async function flip() {
    if (open === null) return;
    const next = !open;
    setBusy(true);
    try {
      await api("/api/admin/registration", { method: "PATCH", body: { open: next } });
      setOpen(next);
      toast.push(next ? "Sign-ups are open — anyone can register" : "Sign-ups closed — only admins can create accounts", "success");
    } catch (e) {
      toast.pushError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="glass flex items-center justify-between gap-[14px] rounded-[14px] px-[15px] py-[11px]">
      <div className="min-w-0">
        <span className="text-[13px] font-bold text-white">Open registration</span>
        <p className="mt-[2px] text-[11.5px] text-text-3">
          {open === null ? "Loading…" : open ? "Public — anyone can create an account from the login page." : "Invite-only — accounts are created by admins here."}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={open === true}
        aria-label="Toggle open registration"
        disabled={open === null || busy}
        onClick={() => void flip()}
        className={`relative h-[24px] w-[44px] flex-none rounded-full border transition-all duration-200 ${
          open ? "border-green/40 bg-[rgba(52,211,153,0.35)]" : "border-border bg-white/8"
        } ${open === null || busy ? "opacity-50" : "cursor-pointer hover:brightness-110"}`}
      >
        <span
          className={`absolute top-[2px] h-[18px] w-[18px] rounded-full bg-white shadow-[0_2px_8px_rgba(0,0,0,0.5)] transition-all duration-200 ${
            open ? "left-[23px] shadow-[0_0_10px_rgba(52,211,153,0.7)]" : "left-[2px]"
          }`}
        />
      </button>
    </div>
  );
}

export function UsersTab() {
  const toast = useToast();
  const { user: me } = useAuth();
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<AdminUser | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api<{ users?: AdminUser[] } | AdminUser[]>("/api/admin/users");
      setUsers(Array.isArray(data) ? data : (data.users ?? []));
    } catch (e) { toast.pushError(e); }
  }, [toast]);
  useEffect(() => { void load(); }, [load]);

  async function del(u: AdminUser) {
    if (!window.confirm(`Delete user ${u.email}?`)) return;
    try {
      await api(`/api/admin/users/${encodeURIComponent(u.id)}`, { method: "DELETE" });
      toast.push("User deleted", "success");
      void load();
    } catch (e) { toast.pushError(e); }
  }

  return (
    <div className="flex flex-col gap-[18px]">
      <PageHead title="Users" sub="Accounts, roles and access to the panel." />
      <RegistrationSwitch />
      <div className="card overflow-hidden p-0">
        <div className="flex items-center justify-between border-b border-border bg-white/1 px-[15px] py-[13px]">
          <span className="text-[12.5px] font-bold text-text-2">{users?.length ?? 0} users</span>
          <button className="btn btn-primary btn-sm" onClick={() => setAdding(true)}><IconPlus size={15} className="flex-none" /> New user</button>
        </div>
        <table className="table">
          <thead><tr><th>Email</th><th>Role</th><th>User ID</th><th className="th-actions">Actions</th></tr></thead>
          <tbody>
            {users?.map((u) => (
              <tr key={u.id}>
                <td className="font-semibold">{u.email}{u.id === me?.id && <span className="ml-[6px] rounded-full border border-border bg-white/7 px-2 py-0.5 text-[9.5px] font-black uppercase tracking-wider text-text-2">you</span>}</td>
                <td><RoleBadge role={u.role} /></td>
                <td className="mono text-[13px] text-text-2">{u.id}</td>
                <td className="td-actions">
                  <button className="btn btn-ghost btn-sm" onClick={() => setEditing(u)}>Edit</button>
                  <button className="btn btn-red btn-sm" onClick={() => void del(u)} disabled={u.id === me?.id}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding && <Modal title="New user" onClose={() => setAdding(false)}><UserForm submitLabel="Create user" onSubmit={async (body) => { await api("/api/admin/users", { method: "POST", body }); toast.push("User created", "success"); }} done={() => { setAdding(false); void load(); }} /></Modal>}
      {editing && <Modal title={`Edit ${editing.email}`} onClose={() => setEditing(null)}><UserForm initial={editing} submitLabel="Save changes" onSubmit={async (body) => { await api(`/api/admin/users/${encodeURIComponent(editing.id)}`, { method: "PATCH", body }); toast.push("User updated", "success"); }} done={() => { setEditing(null); void load(); }} /></Modal>}
    </div>
  );
}

function UserForm({ initial, submitLabel, onSubmit, done }: { initial?: AdminUser; submitLabel: string; onSubmit: (body: { email: string; password?: string; role: string }) => void | Promise<void>; done: () => void; }) {
  const [email, setEmail] = useState(initial?.email ?? "");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState(initial?.role ?? "user");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(null); setBusy(true);
    try { await onSubmit({ email, password, role }); done(); } catch (e) { setErr(e instanceof ApiError ? e.message : "Failed to save user"); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-[15px]">
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Email</span><input className={FIELD} value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Password{initial ? " (leave blank to keep)" : ""}</span><input className={FIELD} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required={!initial} minLength={initial ? 0 : 6} /></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Role</span><select className={FIELD} value={role} onChange={(e) => setRole(e.target.value)}><option value="user">User</option><option value="admin">Admin</option></select></label>
      {err && <div className="flex items-center gap-[8px] rounded-lg border border-red-500/30 bg-[rgba(248,113,113,0.1)] px-[13px] py-[10px] text-[12.5px] text-red-400">{err}</div>}
      <div className="mt-[4px] flex justify-end gap-[9px]">
        <button type="button" className="btn btn-ghost" onClick={done}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <span className="btn-spinner" /> : null}{submitLabel}</button>
      </div>
    </form>
  );
}

export function NodesTab() {
  const toast = useToast();
  const [nodes, setNodes] = useState<Node[] | null>(null);
  const [health, setHealth] = useState<NodeHealth[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Node | null>(null);
  const [createdToken, setCreatedToken] = useState<{ name: string; token: string } | null>(null);

  const load = useCallback(async () => {
    try { const data = await api<{ nodes?: Node[] } | Node[]>("/api/admin/nodes"); setNodes(Array.isArray(data) ? data : (data.nodes ?? [])); } catch (e) { toast.pushError(e); }
  }, [toast]);

  const loadHealth = useCallback(async () => {
    try {
      const data = await api<{ nodes: NodeHealth[] }>("/api/admin/nodes/status");
      setHealth(data.nodes ?? []);
    } catch { setHealth(null); }
  }, []);

  useEffect(() => { void load(); void loadHealth(); const t = window.setInterval(loadHealth, 15_000); return () => window.clearInterval(t); }, [load, loadHealth]);

  const healthFor = (id: string) => health?.find((h) => h.id === id) ?? null;

  async function del(n: Node) {
    if (!window.confirm(`Delete node ${n.name}?`)) return;
    try { await api(`/api/admin/nodes/${encodeURIComponent(n.id)}`, { method: "DELETE" }); toast.push("Node deleted", "success"); void load(); } catch (e) { toast.pushError(e); }
  }

  return (
    <div className="flex flex-col gap-[18px]">
      <PageHead title="Nodes" sub="Machines running the Aether daemon." />

      {/* live health cards */}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] gap-[14px]">
        {nodes === null && <div className="card p-6 text-[13px] text-text-3">Loading nodes…</div>}
        {nodes?.map((n) => {
          const h = healthFor(n.id);
          const loading = health === null;
          const online = h?.online === true;
          return (
            <article key={n.id} className={`relative flex flex-col gap-[10px] rounded-[18px] border p-[18px] transition-all duration-200 hover:-translate-y-[2px] ${online ? "border-green/30 bg-[rgba(20,40,32,0.45)] hover:shadow-[0_22px_44px_-26px_rgba(52,211,153,0.45)]" : "border-border bg-surface hover:shadow-[0_22px_44px_-26px_rgba(0,0,0,0.85)]"}`}>
              <div className="flex items-center justify-between gap-[10px]">
                <span className="flex items-center gap-[9px] min-w-0">
                  <IconLayers size={17} className={`flex-none ${online ? "text-green-400" : "text-text-3"}`} />
                  <span className="text-[15px] font-bold trunc">{n.name}</span>
                </span>
                <span className={`status-badge ${online ? "badge-green" : loading ? "badge-gray" : "badge-red"}`}>
                  <span className={`w-1.5 h-1.5 rounded-full bg-current ${online ? "animate-pulse shadow-[0_0_6px_currentColor]" : ""}`} />
                  {loading ? "checking…" : online ? "daemon online" : "daemon offline"}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-[6px] text-[11.5px] text-text-2">
                <span className="mono trunc rounded-lg border border-border bg-[rgba(0,0,0,0.3)] px-[9px] py-[4px]">{n.host}:{n.daemonPort}</span>
              </div>
              <div className="flex items-center justify-between border-t border-border pt-[10px] text-[11.5px] text-text-3">
                <span>{(h?.serverCount ?? 0)} server{(h?.serverCount ?? 0) === 1 ? "" : "s"} hosted</span>
                {h?.version && <span className="mono trunc max-w-[70px]">{h.version.trim().slice(0, 8)}</span>}
              </div>
            </article>
          );
        })}
      </div>

      <div className="card overflow-hidden p-0">
        <div className="flex items-center justify-between border-b border-border bg-white/1 px-[15px] py-[13px]">
          <span className="text-[12.5px] font-bold text-text-2">{nodes?.length ?? 0} nodes</span>
          <button className="btn btn-primary btn-sm" onClick={() => setAdding(true)}><IconPlus size={15} className="flex-none" /> New node</button>
        </div>
        <table className="table">
          <thead><tr><th>Name</th><th>Host</th><th>Daemon port</th><th>Token</th><th className="th-actions">Actions</th></tr></thead>
          <tbody>
            {nodes?.map((n) => (
              <tr key={n.id}>
                <td className="font-semibold">{n.name}</td>
                <td className="mono text-[13px]">{n.host}</td>
                <td className="mono text-[13px]">{n.daemonPort}</td>
                <td><span className="mono block max-w-[190px] trunc rounded-lg border border-border bg-[rgba(0,0,0,0.3)] px-[9px] py-[5px] text-[11.5px]" title="Token is encrypted at rest — only a masked hint is shown">{n.token_hint || (n.token ? n.token : "—")}</span></td>
                <td className="td-actions">
                  <button className="btn btn-ghost btn-sm" onClick={() => setEditing(n)}>Edit</button>
                  <button className="btn btn-red btn-sm" onClick={() => void del(n)}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding && <Modal title="New node" onClose={() => setAdding(false)}><NodeForm onSubmit={async (body) => { const d = await api<{ node?: { name: string; token?: string } }>("/api/admin/nodes", { method: "POST", body }); toast.push("Node created", "success"); if (d.node?.token) setCreatedToken({ name: d.node.name, token: d.node.token }); }} done={() => { setAdding(false); void load(); }} /></Modal>}
      {editing && <Modal title={`Edit ${editing.name}`} onClose={() => setEditing(null)}><NodeForm initial={editing} onSubmit={async (body) => { const send = { ...body, token: body.token || undefined }; await api(`/api/admin/nodes/${encodeURIComponent(editing.id)}`, { method: "PATCH", body: send }); toast.push("Node updated", "success"); }} done={() => { setEditing(null); void load(); }} /></Modal>}
      {createdToken && (
        <Modal title="Node token — copy it now" onClose={() => setCreatedToken(null)}>
          <div className="flex flex-col gap-[12px]">
            <p className="text-[12.5px] leading-[1.65] text-text-2">
              This is the <b>{createdToken.name}</b> daemon token (AETHER_TOKEN). It is shown <b>only once</b> — the panel stores it encrypted. Run the daemon with:
            </p>
            <div className="flex items-center gap-[8px] rounded-lg border border-border bg-[rgba(0,0,0,0.4)] px-[12px] py-[10px]">
              <code className="mono min-w-0 flex-1 trunc text-[12px] text-brand">AETHER_TOKEN={createdToken.token}</code>
              <button
                className="btn btn-ghost btn-sm !px-2"
                onClick={() => { navigator.clipboard?.writeText(createdToken.token); toast.push("Token copied", "success"); }}
                aria-label="Copy token"
              >
                <IconCopy size={14} className="flex-none" />
              </button>
            </div>
            <div className="flex justify-end">
              <button className="btn btn-primary" onClick={() => setCreatedToken(null)}>I saved it</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- branding

export function BrandingTab() {
  const { branding, save } = useBranding();
  const toast = useToast();
  const [panelName, setPanelName] = useState(branding.panelName);
  const [tagline, setTagline] = useState(branding.tagline);
  const [logoUrl, setLogoUrl] = useState(branding.logoUrl);
  const [faviconUrl, setFaviconUrl] = useState(branding.faviconUrl);
  const [busy, setBusy] = useState(false);

  // Sync the form if branding is reloaded from the server.
  useEffect(() => {
    setPanelName(branding.panelName);
    setTagline(branding.tagline);
    setLogoUrl(branding.logoUrl);
    setFaviconUrl(branding.faviconUrl);
  }, [branding]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await save({ panelName, tagline, logoUrl, faviconUrl });
      toast.push("Branding saved — applied across the panel", "success");
    } catch (err) {
      toast.pushError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-[18px]">
      <PageHead title="Branding" sub="Panel name, logo and favicon — shown in the sidebar, login page and browser tab." />
      <div className="grid grid-cols-1 gap-[18px] lg:grid-cols-[1fr_320px]">
        <form onSubmit={submit} className="card flex flex-col gap-[14px]">
          <label className="flex flex-col gap-[7px]">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Panel name</span>
            <input className={FIELD} value={panelName} onChange={(e) => setPanelName(e.target.value)} required placeholder="e.g. Nimbus Host" />
          </label>
          <label className="flex flex-col gap-[7px]">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Tagline</span>
            <input className={FIELD} value={tagline} onChange={(e) => setTagline(e.target.value)} placeholder="e.g. Deploy at the speed of thought" />
          </label>
          <ImageDrop
            label="Logo"
            url={logoUrl}
            onChange={(u) => setLogoUrl(u)}
            upload={(dataUrl) => api<{ url: string }>("/api/admin/branding/upload", { method: "POST", body: { kind: "logo", dataUrl } }).then((d) => d.url)}
            onClear={() => setLogoUrl("")}
          />
          <ImageDrop
            label="Favicon"
            url={faviconUrl}
            onChange={(u) => setFaviconUrl(u)}
            upload={(dataUrl) => api<{ url: string }>("/api/admin/branding/upload", { method: "POST", body: { kind: "favicon", dataUrl } }).then((d) => d.url)}
            onClear={() => setFaviconUrl("")}
            maxDim={256}
          />
          <div className="flex justify-end gap-[9px]">
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <span className="btn-spinner" /> : null}Save branding</button>
          </div>
        </form>

        <aside className="card flex flex-col gap-[14px] self-start">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Preview</span>
          <div className="flex items-center gap-3 rounded-[14px] border border-border bg-[rgba(8,12,22,0.9)] p-3">
            {logoUrl ? (
              <img src={logoUrl} alt="" className="h-9 w-9 flex-none rounded-[10px] object-contain" onError={(e) => { (e.target as HTMLImageElement).style.opacity = "0.2"; }} />
            ) : (
              <AetherMark size={36} className="flex-none" />
            )}
            <div className="flex min-w-0 flex-col leading-[1.1]">
              <span className="trunc text-[14px] font-black tracking-wide text-white">{panelName || "—"} </span>
              <span className="mt-[3px] trunc text-[9px] font-bold tracking-[0.24em] text-text-3">{tagline || "NO TAGLINE"}</span>
            </div>
          </div>
          <div className="flex items-center gap-[8px] rounded-[10px] border border-border bg-white/3 px-3 py-2">
            {faviconUrl ? <img src={faviconUrl} alt="" className="h-[14px] w-[14px]" /> : <AetherMark size={14} className="flex-none" />}
            <span className="trunc text-[11.5px] text-text-2">{panelName} — {tagline}</span>
          </div>
          <p className="text-[11px] leading-[1.5] text-text-3">Name and tagline appear in the login page, sidebars and browser tab; the favicon swaps the tab icon instantly after save.</p>
        </aside>
      </div>
    </div>
  );
}

function NodeForm({ initial, onSubmit, done }: { initial?: Node; onSubmit: (body: Partial<Node>) => void | Promise<void>; done: () => void; }) {  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [daemonPort, setDaemonPort] = useState(initial?.daemonPort ?? 8080);
  const [token, setToken] = useState(initial?.token ?? "");
  const [heartbeatEnabled, setHeartbeatEnabled] = useState(initial?.heartbeatEnabled ?? true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(null); setBusy(true);
    try { await onSubmit({ name, host, daemonPort, token, heartbeatEnabled }); done(); } catch (e) { setErr(e instanceof ApiError ? e.message : "Failed to save node"); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-[15px]">
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Name</span><input className={FIELD} value={name} onChange={(e) => setName(e.target.value)} required /></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Host</span><input className={FIELD} value={host} onChange={(e) => setHost(e.target.value)} required /></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Daemon port</span><input className={FIELD} type="number" value={daemonPort} onChange={(e) => setDaemonPort(Number(e.target.value) || 8080)} required /></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Node token</span><input className={FIELD} value={token} onChange={(e) => setToken(e.target.value)} required /></label>
      <label className="flex items-center gap-[9px] text-[12.5px] text-text-2"><input type="checkbox" checked={heartbeatEnabled} onChange={(e) => setHeartbeatEnabled(e.target.checked)} /> Include this node in heartbeat webhooks. Turn off for hidden/internal nodes.</label>
      {err && <div className="flex items-center gap-[8px] rounded-lg border border-red-500/30 bg-[rgba(248,113,113,0.1)] px-[13px] py-[10px] text-[12.5px] text-red-400">{err}</div>}
      <div className="mt-[4px] flex justify-end gap-[9px]">
        <button type="button" className="btn btn-ghost" onClick={done}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <span className="btn-spinner" /> : null}{initial ? "Save node" : "Create node"}</button>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------- discord */

interface DiscordAdmin {
  enabled: boolean;
  source: "panel" | "env" | "none";
  clientId: string;
  secretMask: string;
  hasPanelOverride: boolean;
  redirectUri: string;
}

export function DiscordTab() {
  const toast = useToast();
  const [state, setState] = useState<DiscordAdmin | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    api<DiscordAdmin>("/api/admin/discord").then((d) => {
      setState(d);
      setClientId((prev) => prev || d.clientId);
    }).catch(() => toast.pushError("Could not load Discord settings"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { load(); }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null); setBusy(true);
    try {
      const d = await api<{ enabled: boolean; source: string }>("/api/admin/discord", { method: "PATCH", body: { clientId, clientSecret } });
      setClientSecret("");
      toast.push(d.enabled ? "Discord sign-in enabled" : "Discord sign-in disabled", d.enabled ? "success" : "success");
      load();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Save failed");
    } finally { setBusy(false); }
  }

  async function useEnv() {
    setErr(null); setBusy(true);
    try {
      await api("/api/admin/discord", { method: "PATCH", body: { clientId: "", clientSecret: "" } });
      setClientId("");
      toast.push("Reverted to .env credentials", "success");
      load();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Reset failed");
    } finally { setBusy(false); }
  }

  async function copyRedirect() {
    if (!state) return;
    try {
      await navigator.clipboard.writeText(state.redirectUri);
      toast.push("Redirect URI copied", "success");
    } catch {
      toast.pushError("Clipboard blocked by the browser");
    }
  }

  return (
    <div className="rise flex flex-col gap-[18px]">
      <PageHead title="Discord sign-in" sub="Let users link their Discord account and sign in with it — configured right here, no .env editing needed." />

      <div className="grid grid-cols-1 items-start gap-[18px] lg:grid-cols-[1fr_360px]">
        <section className="card">
          <div className="mb-[16px] flex items-center justify-between gap-[10px]">
            <div className="flex items-center gap-[10px]">
              <span className="grid h-[34px] w-[34px] flex-none place-items-center rounded-[10px] border border-[rgba(88,101,242,0.4)] bg-[rgba(88,101,242,0.14)] text-[#aab4ff]"><IconDiscord size={17} /></span>
              <div>
                <h3 className="text-[15px] font-bold">OAuth application</h3>
                <p className="text-[11.5px] text-text-3">Client ID + Secret from the Discord developer portal.</p>
              </div>
            </div>
            {state && (
              <span className={`inline-flex items-center gap-[7px] rounded-full border px-[11px] py-[4px] text-[11px] font-bold ${
                state.enabled
                  ? "border-green/30 bg-[rgba(52,211,153,0.1)] text-green-400"
                  : "border-yellow-500/30 bg-[rgba(250,204,21,0.08)] text-yellow-300"
              }`}>
                <span className={`h-[7px] w-[7px] rounded-full ${state.enabled ? "bg-green-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]" : "bg-yellow-400"}`} />
                {state.enabled ? "Live" : "Not configured"}
                {state.source === "panel" ? " · saved here" : state.source === "env" ? " · from .env" : ""}
              </span>
            )}
          </div>

          <form onSubmit={save} className="flex flex-col gap-[14px]">
            <label className="flex flex-col gap-[7px]">
              <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Client ID</span>
              <input className={FIELD + " font-mono !text-[13px]"} value={clientId} onChange={(e) => setClientId(e.target.value.trim())} placeholder="e.g. 1234567890123456789" autoComplete="off" />
            </label>
            <label className="flex flex-col gap-[7px]">
              <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Client secret{state?.secretMask ? " — stored, leave blank to keep" : ""}</span>
              <input className={FIELD + " font-mono !text-[13px]"} type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder={state?.secretMask || "Paste the client secret"} autoComplete="new-password" />
            </label>
            {state?.secretMask && (
              <p className="text-[11px] text-text-3">Current secret: <span className="font-mono">{state.secretMask}</span></p>
            )}
            {err && <div className="rounded-lg border border-red-500/30 bg-[rgba(248,113,113,0.1)] px-[13px] py-[10px] text-[12.5px] text-red-400">{err}</div>}
            <div className="flex flex-wrap justify-end gap-[9px]">
              {state?.hasPanelOverride && (
                <button type="button" className="btn btn-ghost" onClick={() => void useEnv()} disabled={busy}>Use .env instead</button>
              )}
              <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <span className="btn-spinner" /> : null} Save & enable</button>
            </div>
          </form>
        </section>

        <aside className="card flex flex-col gap-[14px] self-start">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Setup — 3 steps</span>
          <ol className="flex flex-col gap-[12px] text-[12.5px] leading-[1.6] text-text-2">
            <li className="flex gap-[10px]">
              <span className="grid h-[20px] w-[20px] flex-none place-items-center rounded-full border border-brand/35 bg-brand/10 text-[9.5px] font-black text-brand">1</span>
              <span>Create an app at <b className="text-white">discord.com/developers</b> → <b className="text-white">OAuth2</b>.</span>
            </li>
            <li className="flex gap-[10px]">
              <span className="grid h-[20px] w-[20px] flex-none place-items-center rounded-full border border-brand/35 bg-brand/10 text-[9.5px] font-black text-brand">2</span>
              <span className="min-w-0">
                Add this redirect URI there (click to copy):
                <button type="button" onClick={() => void copyRedirect()} className="mono mt-[7px] flex w-full items-center gap-[8px] break-all rounded-lg border border-border bg-[rgba(0,0,0,0.3)] px-[10px] py-[7px] text-left text-[11.5px] text-text-2 transition-all duration-150 hover:border-brand/60 hover:text-brand" title="Click to copy">
                  <IconCopy size={13} className="flex-none text-text-3" />
                  <span className="min-w-0 flex-1 break-all">{state?.redirectUri ?? "…"}</span>
                </button>
              </span>
            </li>
            <li className="flex gap-[10px]">
              <span className="grid h-[20px] w-[20px] flex-none place-items-center rounded-full border border-brand/35 bg-brand/10 text-[9.5px] font-black text-brand">3</span>
              <span>Paste the Client ID & Secret here and save — the sign-in buttons appear instantly on login and profile.</span>
            </li>
          </ol>
          <p className="rounded-xl border border-border bg-white/3 px-[13px] py-[10px] text-[11px] leading-[1.55] text-text-3">
            Secrets are stored server-side in the panel database and never sent back in full — you'll only ever see the last 4 characters after saving.
          </p>
        </aside>
      </div>
    </div>
  );
}

export function ServersTab() {
  const toast = useToast();
  const [servers, setServers] = useState<AdminServer[] | null>(null);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [nodes, setNodes] = useState<Node[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<AdminServer | null>(null);
  const [transferring, setTransferring] = useState<AdminServer | null>(null);
  const [cloning, setCloning] = useState<AdminServer | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, u, n] = await Promise.all([
        api<{ servers?: AdminServer[] } | AdminServer[]>("/api/admin/servers"),
        api<{ users?: AdminUser[] } | AdminUser[]>("/api/admin/users"),
        api<{ nodes?: Node[] } | Node[]>("/api/admin/nodes"),
      ]);
      setServers(Array.isArray(s) ? s : (s.servers ?? []));
      setUsers(Array.isArray(u) ? u : (u.users ?? []));
      setNodes(Array.isArray(n) ? n : (n.nodes ?? []));
    } catch (e) { toast.pushError(e); }
  }, [toast]);
  useEffect(() => { void load(); }, [load]);

  async function del(s: AdminServer) {
    if (!window.confirm(`Delete server ${s.name}?`)) return;
    try { await api(`/api/admin/servers/${encodeURIComponent(s.id)}`, { method: "DELETE" }); toast.push("Server deleted", "success"); void load(); } catch (e) { toast.pushError(e); }
  }

  async function toggleSuspend(s: AdminServer) {
    const next = !s.suspended;
    try {
      await api(`/api/admin/servers/${encodeURIComponent(s.id)}/suspend`, { method: "POST", body: { suspended: next } });
      toast.push(next ? `${s.name} suspended` : `${s.name} unsuspended`, "success");
      void load();
    } catch (e) { toast.pushError(e); }
  }

  async function detect(s: AdminServer) {
    toast.push(`Detecting startup command for ${s.name}…`, "info");
    try {
      const d = await api<{ result?: { command?: string; detected?: boolean } }>(`/api/admin/servers/${encodeURIComponent(s.id)}/detect`, { method: "POST" });
      toast.push(d.result?.command ? `Startup set to: ${d.result.command}` : "No startup command detected — set one manually", d.result?.command ? "success" : "info");
      void load();
    } catch (e) { toast.pushError(e); }
  }

  async function reinstall(s: AdminServer) {
    if (!window.confirm(`Reinstall ${s.name}? This stops the server and runs the egg's install script in a one-shot container. Files in /data are kept.`)) return;
    toast.push("Reinstall started — this can take several minutes…", "info");
    try {
      const d = await api<{ result?: { exitCode?: number; output?: string } }>(`/api/admin/servers/${encodeURIComponent(s.id)}/reinstall`, { method: "POST" });
      toast.push(`Reinstall finished (exit ${d.result?.exitCode ?? 0})`, "success");
      void load();
    } catch (e) { toast.pushError(e); }
  }

  const badgeFor = (st?: string | null) => {
    const s = (st ?? "").toLowerCase();
    if (["running", "started", "online"].includes(s)) return "badge-green";
    if (["stopped", "exited", "", "offline", "no-node"].includes(s)) return "badge-gray";
    if (["starting", "restarting", "created"].includes(s)) return "badge-blue";
    if (["killed", "error", "node-offline"].includes(s)) return "badge-red";
    return "badge-yellow";
  };

  return (
    <div className="flex flex-col gap-[18px]">
      <PageHead title="Servers" sub="Provision and manage every game server." />
      <div className="card overflow-hidden p-0">
        <div className="flex items-center justify-between border-b border-border bg-white/1 px-[15px] py-[13px]">
          <span className="text-[12.5px] font-bold text-text-2">{servers?.length ?? 0} servers</span>
          <Link to="/admin/servers/new" className="btn btn-primary btn-sm"><IconPlus size={15} className="flex-none" /> New server</Link>
        </div>
        <table className="table">
          <thead><tr><th>Owner</th><th>Name</th><th>Image</th><th>Ports</th><th>Status</th><th className="th-actions">Actions</th></tr></thead>
          <tbody>
            {servers?.map((s) => {
              const owner = users?.find((u) => u.id === s.userId)?.email ?? s.userId;
              return (
                <tr key={s.id}>
                  <td className="font-semibold">{owner}</td>
                  <td>{s.name}</td>
                  <td className="mono trunc max-w-[240px] text-[13px]">{s.image}</td>
                  <td><div className="flex flex-wrap gap-[4px]">{s.ports?.map((p) => (<span className="rounded-[4px] border border-border bg-white/4 px-[6px] py-[2px] text-[10px] font-bold text-text-2" key={`${p.port}-${p.protocol}`}>{p.port}/{p.protocol}</span>))}</div></td>
                  <td><span className={`status-badge ${s.suspended ? "badge-yellow" : badgeFor(s.status)}`}>{s.suspended ? "suspended" : (s.status ?? "").toLowerCase() || "unknown"}</span></td>
                  <td className="td-actions">
                    <button className="btn btn-ghost btn-sm" onClick={() => setEditing(s)}>Edit</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => setTransferring(s)}>Transfer</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => setCloning(s)}>Clone</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => void toggleSuspend(s)}>{s.suspended ? "Unsuspend" : "Suspend"}</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => void reinstall(s)}>Reinstall</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => void detect(s)}>Detect startup</button>
                    <button className="btn btn-red btn-sm" onClick={() => void del(s)}>Delete</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {adding && <Modal title="New server" onClose={() => setAdding(false)}><ServerForm onSubmit={async (body) => { await api("/api/admin/servers", { method: "POST", body }); toast.push("Server created", "success"); }} done={() => { setAdding(false); void load(); }} users={users ?? []} nodes={nodes ?? []} /></Modal>}
      {editing && <Modal title={`Edit ${editing.name}`} onClose={() => setEditing(null)}><ServerForm initial={editing} onSubmit={async (body) => { await api(`/api/admin/servers/${encodeURIComponent(editing.id)}`, { method: "PATCH", body }); toast.push("Server updated", "success"); }} done={() => { setEditing(null); void load(); }} users={users ?? []} nodes={nodes ?? []} /></Modal>}
      {transferring && <Modal title={`Transfer ${transferring.name}`} onClose={() => setTransferring(null)}><TransferForm server={transferring} nodes={nodes ?? []} onSubmit={async (body) => { const d = await api<{ to: { name: string } }>(`/api/admin/servers/${encodeURIComponent(transferring.id)}/transfer`, { method: "POST", body }); toast.push(`Transferred to ${d.to?.name ?? "the new node"}`, "success"); }} done={() => { setTransferring(null); void load(); }} /></Modal>}
      {cloning && <Modal title={`Clone ${cloning.name}`} onClose={() => setCloning(null)}><CloneForm server={cloning} nodes={nodes ?? []} onSubmit={async (body) => { const d = await api<{ server: AdminServer }>(`/api/admin/servers/${encodeURIComponent(cloning.id)}/clone`, { method: "POST", body }); toast.push(`Created ${d.server?.name ?? "clone"}`, "success"); }} done={() => { setCloning(null); void load(); }} /></Modal>}
    </div>
  );
}

function TransferForm({ server, nodes, onSubmit, done }: {
  server: AdminServer;
  nodes: Node[];
  onSubmit: (body: { nodeId: string; allocationId?: string }) => void | Promise<void>;
  done: () => void;
}) {
  const [nodeId, setNodeId] = useState("");
  const [allocationId, setAllocationId] = useState("");
  const [allocs, setAllocs] = useState<Array<{ id: string; nodeId: string; port: number; protocol: string; serverId: string | null; ip: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api<{ allocations?: typeof allocs }>("/api/admin/allocations")
      .then((d) => setAllocs(d.allocations ?? []))
      .catch(() => setAllocs([]));
  }, []);

  const targets = nodes.filter((n) => n.id !== server.nodeId);
  const free = allocs.filter((a) => a.nodeId === nodeId && !a.serverId);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null); setBusy(true);
    try {
      await onSubmit({ nodeId, allocationId: allocationId || undefined });
      done();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Transfer failed");
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-[15px]">
      <p className="rounded-lg border border-yellow-500/30 bg-[rgba(250,204,21,0.08)] px-[13px] py-[10px] text-[11.5px] leading-[1.55] text-yellow-200">
        The server is stopped, its files are copied to the target node, and the old copy is deleted. This can take a while for large servers.
      </p>
      <label className="flex flex-col gap-[7px]">
        <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Target node</span>
        <select className={FIELD} value={nodeId} onChange={(e) => { setNodeId(e.target.value); setAllocationId(""); }} required>
          <option value="">Select a node…</option>
          {targets.map((n) => <option key={n.id} value={n.id}>{n.name} ({n.host})</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-[7px]">
        <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Allocation on target (optional)</span>
        <select className={FIELD} value={allocationId} onChange={(e) => setAllocationId(e.target.value)} disabled={!nodeId}>
          <option value="">Keep the current port settings</option>
          {free.map((a) => <option key={a.id} value={a.id}>{a.ip}:{a.port}/{a.protocol}</option>)}
        </select>
      </label>
      {nodeId && free.length === 0 && (
        <p className="text-[11.5px] text-text-3">No free allocations on this node — the server will keep its configured ports.</p>
      )}
      {err && <div className="flex items-center gap-[8px] rounded-lg border border-red-500/30 bg-[rgba(248,113,113,0.1)] px-[13px] py-[10px] text-[12.5px] text-red-400">{err}</div>}
      <div className="mt-[4px] flex justify-end gap-[9px]">
        <button type="button" className="btn btn-ghost" onClick={done}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy || !nodeId}>{busy ? <span className="btn-spinner" /> : null}{busy ? "Transferring…" : "Start transfer"}</button>
      </div>
    </form>
  );
}

function CloneForm({ server, nodes, onSubmit, done }: {
  server: AdminServer;
  nodes: Node[];
  onSubmit: (body: { name: string; nodeId: string; allocationId?: string }) => void | Promise<void>;
  done: () => void;
}) {
  const [name, setName] = useState(`${server.name} copy`);
  const [nodeId, setNodeId] = useState(server.nodeId ?? "");
  const [allocationId, setAllocationId] = useState("");
  const [allocs, setAllocs] = useState<Array<{ id: string; nodeId: string; port: number; protocol: string; serverId: string | null; ip: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api<{ allocations?: typeof allocs }>("/api/admin/allocations")
      .then((d) => setAllocs(d.allocations ?? []))
      .catch(() => setAllocs([]));
  }, []);
  const free = allocs.filter((a) => a.nodeId === nodeId && !a.serverId);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null); setBusy(true);
    try {
      await onSubmit({ name, nodeId, allocationId: allocationId || undefined });
      done();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Clone failed");
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-[15px]">
      <p className="rounded-lg border border-border bg-white/3 px-[13px] py-[10px] text-[11.5px] leading-[1.55] text-text-3">
        Creates a new server with the same image, environment, limits and files. The source is stopped briefly while its files are copied, then restarted if it was running.
      </p>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Name</span><input className={FIELD} value={name} onChange={(e) => setName(e.target.value)} required /></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Target node</span><select className={FIELD} value={nodeId} onChange={(e) => { setNodeId(e.target.value); setAllocationId(""); }} required>{nodes.map((n) => <option key={n.id} value={n.id}>{n.name} ({n.host})</option>)}</select></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Allocation (optional)</span><select className={FIELD} value={allocationId} onChange={(e) => setAllocationId(e.target.value)}><option value="">Keep the current port settings</option>{free.map((a) => <option key={a.id} value={a.id}>{a.ip}:{a.port}/{a.protocol}</option>)}</select></label>
      {err && <div className="flex items-center gap-[8px] rounded-lg border border-red-500/30 bg-[rgba(248,113,113,0.1)] px-[13px] py-[10px] text-[12.5px] text-red-400">{err}</div>}
      <div className="mt-[4px] flex justify-end gap-[9px]">
        <button type="button" className="btn btn-ghost" onClick={done}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy || !name.trim() || !nodeId}>{busy ? <span className="btn-spinner" /> : null}{busy ? "Cloning…" : "Clone server"}</button>
      </div>
    </form>
  );
}

function ServerForm({ initial, onSubmit, done, users, nodes }: { initial?: AdminServer; onSubmit: (body: Partial<AdminServer>) => void | Promise<void>; done: () => void; users: AdminUser[]; nodes: Node[]; }) {
  const [name, setName] = useState(initial?.name ?? "");
  const [image, setImage] = useState(initial?.image ?? "");
  const [userId, setUserId] = useState(initial?.userId ?? "");
  const [nodeId, setNodeId] = useState(initial?.nodeId ?? "");
  const [memoryMB, setMemoryMB] = useState(String(initial?.memoryMB ?? ""));
  const [cpus, setCpus] = useState(String(initial?.cpus ?? ""));
  const [diskLimitMB, setDiskLimitMB] = useState(String(initial?.diskLimitMB ?? ""));
  const [networkMode, setNetworkMode] = useState(initial?.networkMode ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(null); setBusy(true);
    try { await onSubmit({ name, image, userId, nodeId, memoryMB: Number(memoryMB) || undefined, cpus: Number(cpus) || undefined, diskLimitMB: Number(diskLimitMB) || 0, networkMode }); done(); } catch (e) { setErr(e instanceof ApiError ? e.message : "Failed to save server"); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-[15px]">
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Name</span><input className={FIELD} value={name} onChange={(e) => setName(e.target.value)} required /></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Docker image</span><input className={FIELD} value={image} onChange={(e) => setImage(e.target.value)} required /></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Owner</span><select className={FIELD} value={userId} onChange={(e) => setUserId(e.target.value)} required>{users.map((u) => (<option key={u.id} value={u.id}>{u.email}</option>))}</select></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Node</span><select className={FIELD} value={nodeId} onChange={(e) => setNodeId(e.target.value)} required>{nodes.map((n) => (<option key={n.id} value={n.id}>{n.name}</option>))}</select></label>
      <div className="grid grid-cols-2 gap-[12px]">
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Memory (MB)</span><input className={FIELD} type="number" value={memoryMB} onChange={(e) => setMemoryMB(e.target.value)} /></label>
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">CPUs</span><input className={FIELD} type="number" value={cpus} onChange={(e) => setCpus(e.target.value)} /></label>
      </div>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Disk limit (MB, 0 = unlimited)</span><input className={FIELD} type="number" min={0} value={diskLimitMB} onChange={(e) => setDiskLimitMB(e.target.value)} /><span className="text-[11px] text-text-3">Enforced by the daemon on file writes and uploads.</span></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Docker network mode</span><input className={FIELD} value={networkMode} onChange={(e) => setNetworkMode(e.target.value)} placeholder="bridge / host / my-network" /><span className="text-[11px] text-text-3">Leave blank for the default bridge. Host networking skips port bindings.</span></label>
      <p className="flex items-start gap-[8px] rounded-lg border border-border bg-white/3 px-[13px] py-[10px] text-[11.5px] text-text-3"><IconShield size={15} className="mt-[1px] flex-none" /> Ports and environment come from the image defaults. Advanced egg presets arrive in a later update.</p>
      {err && <div className="flex items-center gap-[8px] rounded-lg border border-red-500/30 bg-[rgba(248,113,113,0.1)] px-[13px] py-[10px] text-[12.5px] text-red-400">{err}</div>}
      <div className="mt-[4px] flex justify-end gap-[9px]">
        <button type="button" className="btn btn-ghost" onClick={done}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <span className="btn-spinner" /> : null}{initial ? "Save server" : "Create server"}</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- eggs & nests

interface AdminNest { id: string; name: string; sort: number; eggCount: number }
interface AdminEgg {
  id: string;
  name: string;
  description: string;
  image: string;
  ports: EggPort[];
  env: Record<string, string>;
  memoryMB: number;
  cpus: number;
  sort?: number;
  nestId: string;
  nestName: string | null;
  startup?: string;
  rconPort?: number | null;
  installImage?: string | null;
  installScript?: string | null;
  startupDetect?: string | null;
  networkMode?: string | null;
}

const ENV_FIELD =
  "w-full min-h-[120px] resize-y rounded-lg border border-border bg-[rgba(0,0,0,0.26)] px-[13px] py-[10px] font-mono text-[12.5px] leading-[1.7] text-white outline-none transition-all duration-150 focus:border-brand/60";

/** "25565/tcp, 19132/udp" -> [{port, protocol}] */
export function parsePortsText(text: string): EggPort[] {
  return text
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [port, proto = "tcp"] = s.split("/");
      return { port: Number(port), protocol: proto.trim().toLowerCase() || "tcp" };
    })
    .filter((p) => Number.isInteger(Number(p.port)) && p.port > 0 && p.port <= 65535 && ["tcp", "udp"].includes(p.protocol));
}

/** "KEY=VALUE" lines -> object */
export function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key) out[key] = value;
  }
  return out;
}

export function EggsTab() {
  const toast = useToast();
  const [eggs, setEggs] = useState<AdminEgg[] | null>(null);
  const [nests, setNests] = useState<AdminNest[] | null>(null);
  const [eggModal, setEggModal] = useState<{ egg?: AdminEgg; nestId?: string } | null>(null);
  const [nestModal, setNestModal] = useState<AdminNest | "new" | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const [e, n] = await Promise.all([
        api<{ eggs?: AdminEgg[] }>("/api/admin/eggs"),
        api<{ nests?: AdminNest[] }>("/api/admin/nests"),
      ]);
      setEgs(e.eggs ?? []);
      setNests(n.nests ?? []);
    } catch (err) { toast.pushError(err); }
  }, [toast]);
  useEffect(() => { void load(); }, [load]);
  function setEgs(list: AdminEgg[]) { setEggs(list); }

  async function delEgg(egg: AdminEgg) {
    if (!window.confirm(`Delete preset "${egg.name}"? Servers already created keep their image.`)) return;
    try { await api(`/api/admin/eggs/${encodeURIComponent(egg.id)}`, { method: "DELETE" }); toast.push("Egg deleted", "success"); void load(); }
    catch (err) { toast.pushError(err); }
  }

  async function delNest(nest: AdminNest) {
    if (!window.confirm(`Delete nest "${nest.name}"?`)) return;
    try { await api(`/api/admin/nests/${encodeURIComponent(nest.id)}`, { method: "DELETE" }); toast.push("Nest deleted", "success"); void load(); }
    catch (err) { toast.pushError(err instanceof ApiError ? err.message : "Failed — the nest may still have eggs"); }
  }

  const grouped = useMemo(() => {
    const map = new Map<string, AdminEgg[]>();
    for (const e of eggs ?? []) {
      const list = map.get(e.nestId || "game-servers") ?? [];
      list.push(e);
      map.set(e.nestId || "game-servers", list);
    }
    return nests?.map((n) => ({ nest: n, eggs: map.get(n.id) ?? [] })) ?? [];
  }, [eggs, nests]);

  return (
    <div className="flex flex-col gap-[18px]">
      <PageHead title="Eggs & nests" sub="Game presets offered in the server creation wizard." />
      <div className="card overflow-hidden p-0">
        <div className="flex items-center justify-between border-b border-border bg-white/1 px-[15px] py-[13px]">
          <span className="text-[12.5px] font-bold text-text-2">{eggs?.length ?? 0} presets · {nests?.length ?? 0} nests</span>
          <div className="flex gap-[8px]">
            <button className="btn btn-ghost btn-sm" onClick={() => setImportOpen(true)}>Import JSON</button>
            <button className="btn btn-ghost btn-sm" onClick={() => {
              const blob = new Blob([JSON.stringify(eggs ?? [], null, 2)], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = "aether-eggs.json";
              a.click();
              URL.revokeObjectURL(url);
            }}><IconDownload size={14} className="flex-none" /> Export all</button>
            <button className="btn btn-ghost btn-sm" onClick={() => setNestModal("new")}><IconPlus size={15} className="flex-none" /> New nest</button>
            <button className="btn btn-primary btn-sm" onClick={() => setEggModal({ nestId: nests?.[0]?.id })}><IconPlus size={15} className="flex-none" /> New egg</button>
          </div>
        </div>

        <div className="flex flex-col gap-[20px] p-[15px]">
          {eggs === null && <div className="py-8 text-center text-[13px] text-text-3">Loading presets…</div>}
          {grouped.map(({ nest, eggs: list }) => (
            <section key={nest.id} className="flex flex-col gap-[10px]">
              <div className="flex items-center gap-[10px] border-b border-border pb-[9px]">
                <IconLayers size={15} className="flex-none text-fuchsia-300" />
                <h3 className="text-[14px] font-bold">{nest.name}</h3>
                <span className="rounded-full border border-border bg-white/4 px-[8px] py-[2px] text-[10px] font-bold text-text-3">{list.length} egg{list.length === 1 ? "" : "s"}</span>
                <div className="ml-auto flex gap-[6px]">
                  <button className="btn btn-ghost btn-sm" onClick={() => setNestModal(nest)}>Rename</button>
                  <button className="btn btn-red btn-sm" onClick={() => void delNest(nest)}>Delete</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setEggModal({ nestId: nest.id })}><IconPlus size={14} className="flex-none" /> Egg</button>
                </div>
              </div>
              {list.length === 0 ? (
                <p className="text-[12px] text-text-3">No presets in this nest yet.</p>
              ) : (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-[12px]">
                  {list.map((egg) => (
                    <article key={egg.id} className="flex flex-col gap-[8px] rounded-[16px] border border-border bg-surface-2 p-[15px] transition-all duration-200 hover:border-fuchsia-400/40 hover:-translate-y-[2px]">
                      <div className="flex items-center justify-between gap-[8px]">
                        <h4 className="trunc text-[14.5px] font-bold">{egg.name}</h4>
                        <div className="flex flex-none gap-[5px]">
                          <button className="btn btn-ghost btn-sm !px-2" onClick={() => setEggModal({ egg })} aria-label={`Edit ${egg.name}`}>Edit</button>
                          <button className="btn btn-red btn-sm !px-2" onClick={() => void delEgg(egg)} aria-label={`Delete ${egg.name}`}>✕</button>
                        </div>
                      </div>
                      <span className="mono trunc rounded-lg border border-border bg-[rgba(0,0,0,0.3)] px-[9px] py-[4px] text-[11px] text-text-3" title={egg.image}>{egg.image}</span>
                      <p className="min-h-[32px] text-[11.5px] leading-[1.5] text-text-2">{egg.description || "No description"}</p>
                      <div className="flex flex-wrap gap-[4px] text-[10.5px] font-bold text-text-3">
                        <span className="rounded-[4px] border border-border bg-white/4 px-[6px] py-[2px]">{egg.memoryMB} MB</span>
                        <span className="rounded-[4px] border border-border bg-white/4 px-[6px] py-[2px]">{egg.cpus} vCPU</span>
                        {(egg.ports ?? []).slice(0, 3).map((p) => (
                          <span key={`${p.port}-${p.protocol}`} className="rounded-[4px] border border-border bg-white/4 px-[6px] py-[2px]">{p.port}/{p.protocol}</span>
                        ))}
                        {egg.rconPort != null && <span className="rounded-[4px] border border-brand/30 bg-brand/8 px-[6px] py-[2px] text-brand">RCON {egg.rconPort}</span>}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>
      </div>

      {eggModal && (
        <Modal title={eggModal.egg ? `Edit ${eggModal.egg.name}` : "New egg"} onClose={() => setEggModal(null)}>
          <EggForm
            initial={eggModal.egg}
            defaultNestId={eggModal.nestId ?? nests?.[0]?.id}
            nests={nests ?? []}
            onSubmit={async (body) => {
              if (eggModal.egg) await api(`/api/admin/eggs/${encodeURIComponent(eggModal.egg.id)}`, { method: "PATCH", body });
              else await api("/api/admin/eggs", { method: "POST", body });
              toast.push(eggModal.egg ? "Egg updated" : "Egg created", "success");
            }}
            done={() => { setEggModal(null); void load(); }}
          />
        </Modal>
      )}
      {importOpen && (
        <Modal title="Import egg JSON" onClose={() => setImportOpen(false)}>
          <ImportEggForm
            nests={nests ?? []}
            done={(ok, msg) => {
              setImportOpen(false);
              if (ok) { toast.push(msg, "success"); void load(); }
              else toast.pushError(msg);
            }}
          />
        </Modal>
      )}
      {nestModal && (
        <Modal title={nestModal === "new" ? "New nest" : `Rename ${nestModal.name}`} onClose={() => setNestModal(null)}>
          <NestForm
            initial={nestModal === "new" ? undefined : nestModal}
            onSubmit={async (body) => {
              if (nestModal === "new") await api("/api/admin/nests", { method: "POST", body });
              else await api(`/api/admin/nests/${encodeURIComponent(nestModal.id)}`, { method: "PATCH", body });
              toast.push(nestModal === "new" ? "Nest created" : "Nest renamed", "success");
            }}
            done={() => { setNestModal(null); void load(); }}
          />
        </Modal>
      )}
    </div>
  );
}

function EggForm({ initial, defaultNestId, nests, onSubmit, done }: {
  initial?: AdminEgg;
  defaultNestId?: string;
  nests: AdminNest[];
  onSubmit: (body: Record<string, unknown>) => void | Promise<void>;
  done: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [image, setImage] = useState(initial?.image ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [nestId, setNestId] = useState(initial?.nestId ?? defaultNestId ?? "");
  const [memoryMB, setMemoryMB] = useState(String(initial?.memoryMB ?? 2048));
  const [cpus, setCpus] = useState(String(initial?.cpus ?? 1));
  const [sort, setSort] = useState(String(initial?.sort ?? 100));
  const [startup, setStartup] = useState(initial?.startup ?? "");
  const [rconPort, setRconPort] = useState(initial?.rconPort == null ? "" : String(initial.rconPort));
  const [installImage, setInstallImage] = useState(initial?.installImage ?? "");
  const [installScript, setInstallScript] = useState(initial?.installScript ?? "");
  const [startupDetect, setStartupDetect] = useState(initial?.startupDetect ?? "");
  const [networkMode, setNetworkMode] = useState(initial?.networkMode ?? "");
  const [portsText, setPortsText] = useState((initial?.ports ?? []).map((p) => `${p.port}/${p.protocol}`).join(", "));
  const [envText, setEnvText] = useState(Object.entries(initial?.env ?? {}).map(([k, v]) => `${k}=${v}`).join("\n"));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null); setBusy(true);
    try {
      await onSubmit({
        name, image, description, nestId,
        memoryMB: Number(memoryMB) || 2048,
        cpus: Number(cpus) || 1,
        sort: Number(sort) || 100,
        ports: parsePortsText(portsText),
        env: parseEnvText(envText),
        startup: startup.trim() || null,
        rconPort: rconPort.trim() === "" ? null : Number(rconPort),
        installImage: installImage.trim() || null,
        installScript: installScript.trim() || null,
        startupDetect: startupDetect.trim() || null,
        networkMode: networkMode.trim(),
      });
      done();
    } catch (err) {
      setErr(err instanceof ApiError ? err.message : "Failed to save egg");
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-[14px]">
      <div className="grid grid-cols-1 gap-[12px] sm:grid-cols-2">
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Preset name</span><input className={FIELD} value={name} onChange={(e) => setName(e.target.value)} required placeholder="e.g. Minecraft Paper" /></label>
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Nest</span><select className={FIELD} value={nestId} onChange={(e) => setNestId(e.target.value)} required>{nests.map((n) => (<option key={n.id} value={n.id}>{n.name}</option>))}</select></label>
      </div>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Docker image</span><input className={FIELD + " font-mono !text-[12.5px]"} value={image} onChange={(e) => setImage(e.target.value)} required placeholder="itzg/minecraft-server" /></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Description</span><input className={FIELD} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Short description shown in the wizard" /></label>
      <div className="grid grid-cols-3 gap-[12px]">
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Memory (MB)</span><input className={FIELD} type="number" min={128} value={memoryMB} onChange={(e) => setMemoryMB(e.target.value)} /></label>
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">vCPUs</span><input className={FIELD} type="number" min={0.5} step={0.5} value={cpus} onChange={(e) => setCpus(e.target.value)} /></label>
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Sort order</span><input className={FIELD} type="number" value={sort} onChange={(e) => setSort(e.target.value)} /></label>
      </div>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Ports</span><input className={FIELD + " font-mono !text-[12.5px]"} value={portsText} onChange={(e) => setPortsText(e.target.value)} placeholder="25565/tcp, 19132/udp" /><span className="text-[11px] text-text-3">Comma-separated port/protocol list.</span></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Environment variables</span><textarea className={ENV_FIELD} value={envText} onChange={(e) => setEnvText(e.target.value)} placeholder={"EULA=TRUE\nTYPE=PAPER"} /><span className="text-[11px] text-text-3">One KEY=VALUE per line; merged with user input at creation.</span></label>
      <div className="grid grid-cols-1 gap-[12px] sm:grid-cols-2">
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Startup command (optional)</span><input className={FIELD + " font-mono !text-[12.5px]"} value={startup} onChange={(e) => setStartup(e.target.value)} placeholder='node "$STARTUP_FILE"' /><span className="text-[11px] text-text-3">Overrides the image entrypoint. Runs via /bin/sh -c inside the container.</span></label>
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">RCON port (optional)</span><input className={FIELD} type="number" min={1} max={65535} value={rconPort} onChange={(e) => setRconPort(e.target.value)} placeholder="25575" /><span className="text-[11px] text-text-3">Enables the Players tab (Source RCON, e.g. Minecraft).</span></label>
      </div>
      <div className="grid grid-cols-1 gap-[12px] sm:grid-cols-2">
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Install image (optional)</span><input className={FIELD + " font-mono !text-[12.5px]"} value={installImage} onChange={(e) => setInstallImage(e.target.value)} placeholder="node:20-bookworm-slim" /><span className="text-[11px] text-text-3">One-shot container image used by Reinstall.</span></label>
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Install script (optional)</span><input className={FIELD + " font-mono !text-[12.5px]"} value={installScript} onChange={(e) => setInstallScript(e.target.value)} placeholder="npm install --omit=dev" /><span className="text-[11px] text-text-3">Runs with /data mounted; leaves the game container stopped.</span></label>
      </div>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Startup detection (optional)</span><input className={FIELD + " font-mono !text-[12.5px]"} value={startupDetect} onChange={(e) => setStartupDetect(e.target.value)} placeholder='if [ -f index.js ]; then echo "node index.js"; fi' /><span className="text-[11px] text-text-3">Runs in /data and prints the startup command (server.jar / index.js / main.py).</span></label>
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Docker network mode (optional)</span><input className={FIELD} value={networkMode} onChange={(e) => setNetworkMode(e.target.value)} placeholder="bridge / host / my-network" /><span className="text-[11px] text-text-3">Applied when a server is (re)created from this egg. Host networking ignores port bindings.</span></label>
      {err && <FormErrorInline msg={err} />}
      <div className="mt-[2px] flex justify-end gap-[9px]">
        <button type="button" className="btn btn-ghost" onClick={done}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <span className="btn-spinner" /> : null}{initial ? "Save egg" : "Create egg"}</button>
      </div>
    </form>
  );
}

function FormErrorInline({ msg }: { msg: string }) {
  return <div className="flex items-center gap-[8px] rounded-lg border border-red-500/30 bg-[rgba(248,113,113,0.1)] px-[13px] py-[10px] text-[12.5px] text-red-400">{msg}</div>;
}

/** Paste an exported egg JSON (single egg or an array) and re-create the eggs. */
function ImportEggForm({ nests, done }: { nests: AdminNest[]; done: (ok: boolean, msg: string) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      const parsed = JSON.parse(text) as Record<string, unknown> | Array<Record<string, unknown>>;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      if (list.length === 0) return done(false, "Nothing to import");
      let created = 0;
      for (const raw of list) {
        const egg = raw as Record<string, unknown>;
        const name = String(egg.name ?? "").trim();
        const image = String(egg.image ?? "").trim();
        if (!name || !image) return done(false, "Each egg needs at least name and image");
        const nestId = String(egg.nestId ?? "");
        await api("/api/admin/eggs", {
          method: "POST",
          body: {
            name, image,
            description: String(egg.description ?? ""),
            nestId: nests.some((n) => n.id === nestId) ? nestId : nests[0]?.id,
            memoryMB: Number(egg.memoryMB) || 2048,
            cpus: Number(egg.cpus) || 1,
            sort: Number(egg.sort) || 100,
            ports: Array.isArray(egg.ports) ? egg.ports : [],
            env: typeof egg.env === "object" && egg.env ? egg.env : {},
            startup: egg.startup ? String(egg.startup) : null,
            rconPort: egg.rconPort != null ? Number(egg.rconPort) : null,
          },
        });
        created++;
      }
      done(true, `Imported ${created} egg${created === 1 ? "" : "s"}`);
    } catch (e) {
      done(false, e instanceof ApiError ? e.message : "Invalid JSON");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-[12px]">
      <p className="flex items-start gap-[8px] rounded-lg border border-border bg-white/3 px-[12px] py-[10px] text-[12px] leading-[1.6] text-text-2">
        <IconUpload size={14} className="mt-[2px] flex-none text-text-3" />
        Paste one egg JSON object (or an array from “Export all”). Names that already exist are rejected — rename first if needed.
      </p>
      <textarea
        className="w-full min-h-[190px] resize-y rounded-lg border border-border bg-[rgba(0,0,0,0.26)] px-[13px] py-[10px] font-mono text-[12px] leading-[1.6] text-white outline-none focus:border-brand/60"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder='{ "name": "Minecraft Paper", "image": "itzg/minecraft-server", ... }'
        spellCheck={false}
      />
      <div className="flex justify-end gap-[9px]">
        <button type="button" className="btn btn-ghost" onClick={() => done(false, "Import cancelled")}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || !text.trim()} onClick={() => void submit()}>
          {busy ? <span className="btn-spinner" /> : null} Import
        </button>
      </div>
    </div>
  );
}

function NestForm({ initial, onSubmit, done }: { initial?: AdminNest; onSubmit: (body: { name: string }) => void | Promise<void>; done: () => void; }) {
  const [name, setName] = useState(initial?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null); setBusy(true);
    try { await onSubmit({ name }); done(); }
    catch (e2) { setErr(e2 instanceof ApiError ? e2.message : "Failed to save nest"); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-[14px]">
      <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Nest name</span><input className={FIELD} value={name} onChange={(e) => setName(e.target.value)} required placeholder="e.g. Minecraft" /></label>
      {err && <FormErrorInline msg={err} />}
      <div className="flex justify-end gap-[9px]">
        <button type="button" className="btn btn-ghost" onClick={done}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <span className="btn-spinner" /> : null}{initial ? "Rename nest" : "Create nest"}</button>
      </div>
    </form>
  );
}
