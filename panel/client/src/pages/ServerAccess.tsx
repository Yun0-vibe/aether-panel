import React, { useCallback, useEffect, useState } from "react";
import { api, ApiError, useAuth } from "../auth/AuthContext";
import { useToast } from "../components/Toasts";
import { IconAlert, IconCheck, IconPlus, IconTrash, IconUsers } from "../components/Icons";

/**
 * Subuser management, Pterodactyl-style: the owner (or an admin) grants other
 * panel accounts access to this server with per-area permissions.
 */

interface Subuser {
  serverId: string;
  userId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  permissions: string[];
  createdAt: number;
}

const PERM_LABELS: Record<string, { label: string; hint: string }> = {
  "console.view": { label: "View console", hint: "See live server output" },
  "console.send": { label: "Send commands", hint: "Type into the console" },
  power: { label: "Power control", hint: "Start, stop, restart, kill" },
  files: { label: "File manager", hint: "Browse, edit, upload, delete files" },
  backups: { label: "Backups", hint: "Create, restore and delete archives" },
  rcon: { label: "Players / RCON", hint: "Kick, ban and run RCON commands" },
  databases: { label: "Databases", hint: "View and manage server databases" },
};

const ALL_PERMS = Object.keys(PERM_LABELS);

export function AccessTab({ serverId }: { serverId: string }) {
  const toast = useToast();
  const { user } = useAuth();
  const [subusers, setSubusers] = useState<Subuser[] | null>(null);
  const [email, setEmail] = useState("");
  const [perms, setPerms] = useState<string[]>(["console.view", "console.send", "power"]);
  const [editing, setEditing] = useState<string | null>(null);
  const [editPerms, setEditPerms] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api<{ subusers: Subuser[] }>(`/api/servers/${encodeURIComponent(serverId)}/subusers`);
      setSubusers(d.subusers ?? []);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Failed to load subusers");
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function add() {
    setErr(null);
    setBusy(true);
    try {
      const d = await api<{ subusers: Subuser[] }>(`/api/servers/${encodeURIComponent(serverId)}/subusers`, {
        method: "POST",
        body: { email, permissions: perms },
      });
      setSubusers(d.subusers ?? []);
      setEmail("");
      toast.push(`${email} can now access this server`, "success");
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Failed to add subuser");
    } finally {
      setBusy(false);
    }
  }

  async function savePerms(uid: string) {
    try {
      const d = await api<{ subusers: Subuser[] }>(
        `/api/servers/${encodeURIComponent(serverId)}/subusers/${encodeURIComponent(uid)}`,
        { method: "PATCH", body: { permissions: editPerms } },
      );
      setSubusers(d.subusers ?? []);
      setEditing(null);
      toast.push("Permissions updated", "success");
    } catch (e) {
      toast.pushError(e instanceof ApiError ? e.message : "Failed to update permissions");
    }
  }

  async function remove(uid: string, userEmail: string) {
    if (!window.confirm(`Revoke ${userEmail}'s access to this server?`)) return;
    try {
      const d = await api<{ subusers: Subuser[] }>(
        `/api/servers/${encodeURIComponent(serverId)}/subusers/${encodeURIComponent(uid)}`,
        { method: "DELETE" },
      );
      setSubusers(d.subusers ?? []);
      toast.push("Access revoked", "success");
    } catch (e) {
      toast.pushError(e instanceof ApiError ? e.message : "Failed to remove subuser");
    }
  }

  function toggle(list: string[], perm: string): string[] {
    return list.includes(perm) ? list.filter((p) => p !== perm) : [...list, perm];
  }

  return (
    <div className="grid grid-cols-1 items-start gap-[16px] lg:grid-cols-[360px_minmax(0,1fr)]">
      {/* Add form */}
      <section className="card flex flex-col gap-[14px] p-[16px]">
        <h3 className="flex items-center gap-[8px] text-[13px] font-bold tracking-[0.04em] uppercase text-text-2">
          <IconPlus size={15} className="flex-none text-brand" /> Grant access
        </h3>
        <label className="flex flex-col gap-[7px]">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">User email</span>
          <input
            className="h-[40px] w-full rounded-lg border border-border bg-[rgba(0,0,0,0.26)] px-[13px] text-[13.5px] text-white outline-none transition-colors focus:border-brand/60"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="they must already have an account"
            type="email"
          />
        </label>
        <div className="flex flex-col gap-[8px]">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Permissions</span>
          {ALL_PERMS.map((p) => (
            <label key={p} className="flex cursor-pointer items-center gap-[9px] rounded-lg border border-border bg-white/3 px-[11px] py-[8px] text-[12.5px] transition-colors hover:border-brand/40">
              <input
                type="checkbox"
                className="accent-[#22d3ee]"
                checked={perms.includes(p)}
                onChange={() => setPerms((cur) => toggle(cur, p))}
              />
              <span className="flex flex-col leading-[1.3]">
                <span className="font-semibold text-white">{PERM_LABELS[p].label}</span>
                <span className="text-[11px] text-text-3">{PERM_LABELS[p].hint}</span>
              </span>
            </label>
          ))}
        </div>
        {err && (
          <div className="flex items-start gap-[8px] rounded-lg border border-red-500/30 bg-[rgba(248,113,113,0.1)] px-[13px] py-[10px] text-[12.5px] text-red-400">
            <IconAlert size={14} className="mt-[2px] flex-none" /> {err}
          </div>
        )}
        <button className="btn btn-primary self-start" disabled={busy || !email.trim()} onClick={() => void add()}>
          {busy ? <span className="btn-spinner" /> : <IconUsers size={15} className="flex-none" />} Grant access
        </button>
      </section>

      {/* List */}
      <section className="card flex flex-col gap-[12px] p-[16px]">
        <h3 className="flex items-center gap-[8px] border-b border-border pb-[11px] text-[13px] font-bold tracking-[0.04em] uppercase text-text-2">
          <IconUsers size={15} className="flex-none text-brand" /> Shared with
          {subusers !== null && (
            <span className="rounded-full border border-border bg-white/4 px-[8px] py-[2px] text-[10.5px] font-bold text-text-3">
              {subusers.length}
            </span>
          )}
        </h3>
        {subusers === null ? (
          <div className="py-[22px] text-center text-[12.5px] text-text-3">Loading…</div>
        ) : subusers.length === 0 ? (
          <div className="py-[26px] text-center text-[12.5px] text-text-3">
            This server is private to you. Grant access to teammates from the form on the left.
          </div>
        ) : (
          <div className="flex flex-col gap-[10px]">
            {subusers.map((s) => (
              <div key={s.userId} className="flex flex-col gap-[9px] rounded-[14px] border border-border bg-surface-2 p-[13px]">
                <div className="flex items-center gap-[10px]">
                  <span className="avatar !h-8 !w-8 flex-none text-[11px]">{s.displayName.slice(0, 2).toUpperCase()}</span>
                  <div className="min-w-0 flex flex-col leading-[1.25]">
                    <span className="trunc text-[13.5px] font-bold text-white">{s.displayName}</span>
                    <span className="trunc text-[11.5px] text-text-3">{s.email}</span>
                  </div>
                  <div className="ml-auto flex flex-none items-center gap-[6px]">
                    {editing === s.userId ? (
                      <>
                        <button className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>Cancel</button>
                        <button className="btn btn-primary btn-sm" onClick={() => void savePerms(s.userId)}>
                          <IconCheck size={13} className="flex-none" /> Save
                        </button>
                      </>
                    ) : (
                      <>
                        <button className="btn btn-ghost btn-sm" onClick={() => { setEditing(s.userId); setEditPerms(s.permissions); }}>Edit</button>
                        <button className="btn btn-red btn-sm" onClick={() => void remove(s.userId, s.email)} aria-label={`Revoke ${s.email}`}>
                          <IconTrash size={13} className="flex-none" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {editing === s.userId ? (
                  <div className="grid grid-cols-2 gap-[7px] sm:grid-cols-3">
                    {ALL_PERMS.map((p) => (
                      <label key={p} className="flex cursor-pointer items-center gap-[7px] rounded-lg border border-border bg-white/3 px-[9px] py-[7px] text-[11.5px] font-semibold text-text-2">
                        <input type="checkbox" className="accent-[#22d3ee]" checked={editPerms.includes(p)} onChange={() => setEditPerms((cur) => toggle(cur, p))} />
                        {PERM_LABELS[p].label}
                      </label>
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-[5px]">
                    {s.permissions.length === 0 ? (
                      <span className="text-[11.5px] text-text-3 italic">no permissions — view only shell</span>
                    ) : (
                      s.permissions.map((p) => (
                        <span key={p} className="rounded-[5px] border border-border bg-white/4 px-[7px] py-[3px] text-[10.5px] font-bold text-text-2">
                          {PERM_LABELS[p]?.label ?? p}
                        </span>
                      ))
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {user && (
          <p className="border-t border-border pt-[11px] text-[11.5px] leading-[1.6] text-text-3">
            Subusers see this server on their dashboard with only the areas you ticked. Admins always keep full access.
          </p>
        )}
      </section>
    </div>
  );
}
