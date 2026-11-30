import React, { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../auth/AuthContext";
import { useToast } from "../components/Toasts";
import { IconCopy, IconPlus, IconTrash, IconServer, IconKey } from "../components/Icons";

const FIELD =
  "h-[40px] w-full rounded-lg border border-border bg-[rgba(0,0,0,0.26)] px-[13px] text-[13.5px] text-white outline-none transition-all duration-150 focus:border-brand/60 focus:bg-[rgba(34,211,238,0.05)]";

interface Database {
  id: string;
  type: "mysql" | "redis";
  name: string;
  username: string;
  password: string;
  host: string;
  port: number;
  engineContainer: string;
  engineHost: string;
  enginePort: number;
  createdAt: number;
}

export function DatabasesTab({ serverId }: { serverId: string }) {
  const toast = useToast();
  const base = `/api/servers/${encodeURIComponent(serverId)}/databases`;
  const [databases, setDatabases] = useState<Database[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [type, setType] = useState<"mysql" | "redis">("mysql");
  const [name, setName] = useState("");
  const [engineContainer, setEngineContainer] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api<{ databases: Database[] }>(base);
      setDatabases(d.databases); setErr(null);
    } catch (e) { setErr(e instanceof ApiError ? e.message : "Failed to load databases"); }
  }, [base]);
  useEffect(() => { void load(); }, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setErr(null); setBusy(true);
    try {
      const d = await api<{ warning: string | null }>(base, { method: "POST", body: { type, name, engineContainer } });
      toast.push(d.warning ?? "Database created", d.warning ? "info" : "success");
      setName(""); setEngineContainer(""); await load();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Create failed");
    } finally { setBusy(false); }
  }

  async function remove(db: Database) {
    if (!window.confirm(`Delete database "${db.name}"? Its credentials are removed, and the engine user is dropped if provisioning is configured.`)) return;
    try {
      const d = await api<{ warning: string | null }>(`${base}/${encodeURIComponent(db.id)}`, { method: "DELETE" });
      toast.push(d.warning ?? "Database deleted", d.warning ? "info" : "success");
      await load();
    } catch (e) { toast.pushError(e); }
  }

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.push(`${label} copied`, "success");
    } catch { toast.pushError("Clipboard blocked by the browser"); }
  }

  return (
    <div className="flex flex-col gap-[18px]">
      <section className="card">
        <div className="mb-[16px] flex items-center gap-[10px]">
          <span className="grid h-[34px] w-[34px] flex-none place-items-center rounded-[10px] border border-white/8 bg-white/4 text-brand"><IconServer size={16} /></span>
          <div>
            <h3 className="text-[15px] font-bold">New database</h3>
            <p className="text-[11.5px] text-text-3">Credentials are generated and stored encrypted. The engine is updated if the node has one configured.</p>
          </div>
        </div>
        <form onSubmit={create} className="flex flex-wrap items-end gap-[10px]">
          <label className="flex min-w-[130px] flex-col gap-[7px]">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Engine</span>
            <select className={FIELD} value={type} onChange={(e) => setType(e.target.value as "mysql" | "redis")}>
              <option value="mysql">MySQL / MariaDB</option>
              <option value="redis">Redis</option>
            </select>
          </label>
          <label className="flex min-w-[180px] flex-1 flex-col gap-[7px]">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Database name</span>
            <input className={FIELD + " font-mono"} value={name} onChange={(e) => setName(e.target.value)} placeholder={type === "mysql" ? "my_app" : "session_cache"} required pattern="[A-Za-z0-9_]{1,48}" />
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <span className="btn-spinner" /> : null}<IconPlus size={14} className="flex-none" /> Create</button>
        </form>
        <label className="mt-[12px] flex flex-col gap-[7px]">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Engine container override (optional)</span>
          <input className={FIELD + " font-mono"} value={engineContainer} onChange={(e) => setEngineContainer(e.target.value)} placeholder="e.g. aether-mysql-myapp (leave blank for node default)" />
          <span className="text-[11px] text-text-3">Provision this database in its own container instead of the node-wide engine.</span>
        </label>
        {err && <div className="mt-[12px] rounded-lg border border-red-500/30 bg-[rgba(248,113,113,0.1)] px-[13px] py-[10px] text-[12.5px] text-red-400">{err}</div>}
        <p className="mt-[12px] rounded-lg border border-border bg-white/3 px-[13px] py-[10px] text-[11.5px] leading-[1.55] text-text-3">
          For automatic provisioning set <span className="mono">AETHER_DB_MYSQL_CONTAINER</span> + <span className="mono">AETHER_DB_MYSQL_ROOT_PASSWORD</span> (or <span className="mono">AETHER_DB_REDIS_CONTAINER</span>) on the node daemon. Without them, credentials are still saved and shown here.
        </p>
      </section>

      <section className="card table-card overflow-hidden">
        <div className="border-b border-border bg-white/1 px-[15px] py-[13px] text-[12.5px] font-bold text-text-2">{databases?.length ?? 0} database(s)</div>
        {databases?.length === 0 && <div className="p-[26px] text-center text-[12.5px] text-text-3">No databases yet.</div>}
        {databases && databases.length > 0 && (
          <table className="table">
            <thead><tr><th>Name</th><th>Engine</th><th>Endpoint</th><th>Credentials</th><th className="th-actions">Actions</th></tr></thead>
            <tbody>
              {databases.map((db) => (
                <tr key={db.id}>
                  <td className="mono font-semibold">{db.name}</td>
                  <td><span className="status-badge badge-blue">{db.type}</span></td>
                  <td className="mono text-[12px] text-text-2">{db.host}:{db.port}{db.engineContainer && <span className="mt-[3px] block text-[10.5px] text-text-3">container: {db.engineContainer}</span>}</td>
                  <td>
                    <div className="flex flex-col gap-[4px] text-[11.5px]">
                      <span className="flex items-center gap-[6px] mono">{db.username}<button className="text-text-3 hover:text-brand" title="Copy username" onClick={() => void copy(db.username, "Username")}><IconCopy size={12} /></button></span>
                      <span className="flex items-center gap-[6px] mono text-text-3">{db.password.replace(/./g, "•")}<button className="text-text-3 hover:text-brand" title="Copy password" onClick={() => void copy(db.password, "Password")}><IconKey size={12} /></button></span>
                    </div>
                  </td>
                  <td className="td-actions"><button className="btn btn-ghost btn-sm btn-danger-text" onClick={() => void remove(db)}><IconTrash size={14} className="flex-none" /> Delete</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
