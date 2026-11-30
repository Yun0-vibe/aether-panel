import React, { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../auth/AuthContext";
import { useToast } from "../components/Toasts";
import { IconActivity, IconChevronLeft, IconChevronRight, IconRefresh } from "../components/Icons";

/**
 * Admin activity log — the Pterodactyl-style audit trail of who did what to
 * which server/node/user and when.
 */

interface ActivityEntry {
  id: number;
  userId: string | null;
  userEmail: string;
  action: string;
  target: string;
  detail: string;
  ip: string;
  createdAt: number;
}

const PAGE_SIZE = 40;

const ACTION_TONE: Record<string, string> = {
  "server.power": "badge-green",
  "server.create": "badge-blue",
  "server.delete": "badge-red",
  "server.update": "badge-yellow",
  "user.login": "badge-gray",
  "user.login_passkey": "badge-gray",
  "user.register": "badge-blue",
  "user.create": "badge-blue",
  "user.delete": "badge-red",
  "node.create": "badge-blue",
  "node.delete": "badge-red",
  "backup.create": "badge-green",
  "backup.restore": "badge-yellow",
  "backup.delete": "badge-red",
};

function prettyDetail(detail: string): string {
  try {
    const obj = JSON.parse(detail) as Record<string, unknown>;
    const parts = Object.entries(obj)
      .filter(([, v]) => v !== undefined && v !== null && v !== "")
      .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
    return parts.length ? parts.join(" · ") : "";
  } catch {
    return detail;
  }
}

export function ActivityTab() {
  const toast = useToast();
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [action, setAction] = useState("");
  const [actions, setActions] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
      if (action) q.set("action", action);
      const d = await api<{ entries: ActivityEntry[]; total: number; actions?: string[] }>(
        `/api/admin/activity?${q.toString()}`,
      );
      setEntries(d.entries ?? []);
      setTotal(d.total ?? 0);
      if (d.actions) setActions(d.actions);
    } catch (e) {
      toast.pushError(e);
    }
  }, [toast, offset, action]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="flex flex-col gap-[16px]">
      <div className="flex flex-wrap items-center gap-[10px]">
        <select
          className="h-[36px] rounded-lg border border-border bg-[rgba(0,0,0,0.26)] px-[12px] text-[12.5px] text-white outline-none focus:border-brand/60"
          value={action}
          onChange={(e) => { setAction(e.target.value); setOffset(0); }}
        >
          <option value="">All actions</option>
          {actions.map((a) => (
            <option key={a} value={a}>{a}</option>
          ))}
        </select>
        <button className="btn btn-ghost btn-sm" onClick={() => void load()}>
          <IconRefresh size={14} className="flex-none" /> Refresh
        </button>
        <span className="ml-auto text-[11.5px] text-text-3">{total} entr{total === 1 ? "y" : "ies"}</span>
      </div>

      <div className="card overflow-hidden p-0">
        {entries === null ? (
          <div className="p-6 text-center text-[13px] text-text-3">Loading activity…</div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center gap-[9px] p-[36px] text-center">
            <span className="grid h-[56px] w-[56px] place-items-center rounded-[18px] border border-border bg-white/4">
              <IconActivity size={24} className="text-text-3" />
            </span>
            <h3 className="text-[15px] font-bold">Nothing logged yet</h3>
            <p className="max-w-[420px] text-[12.5px] text-text-2">
              Logins, power actions, file edits, backups and admin changes all land here as they happen.
            </p>
          </div>
        ) : (
          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="text-left text-[10.5px] font-black uppercase tracking-wider text-text-3">
                <th className="px-[15px] py-[10px]">When</th>
                <th className="px-[10px] py-[10px]">User</th>
                <th className="px-[10px] py-[10px]">Action</th>
                <th className="px-[10px] py-[10px]">Target</th>
                <th className="px-[15px] py-[10px]">Detail</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id} className="border-t border-border/60 align-top">
                  <td className="whitespace-nowrap px-[15px] py-[8px] text-text-3">
                    {new Date(e.createdAt).toLocaleString()}
                  </td>
                  <td className="px-[10px] py-[8px] font-semibold text-text-2">{e.userEmail || "—"}</td>
                  <td className="px-[10px] py-[8px]">
                    <span className={`status-badge ${ACTION_TONE[e.action] ?? "badge-blue"}`}>{e.action}</span>
                  </td>
                  <td className="px-[10px] py-[8px] font-bold text-white">{e.target || "—"}</td>
                  <td className="px-[15px] py-[8px] text-[11.5px] text-text-3">{prettyDetail(e.detail)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="flex items-center justify-end gap-[10px]">
        <button className="btn btn-ghost btn-sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
          <IconChevronLeft size={14} /> Prev
        </button>
        <span className="text-[11.5px] text-text-3">
          {total === 0 ? 0 : offset + 1}–{Math.min(offset + PAGE_SIZE, total)} of {total}
        </span>
        <button className="btn btn-ghost btn-sm" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>
          Next <IconChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}
