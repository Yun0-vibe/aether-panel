import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../auth/AuthContext";
import { useToast } from "../components/Toasts";
import { IconAlert, IconGlobe, IconLayers, IconPlus, IconTrash } from "../components/Icons";

/**
 * Pterodactyl-style allocation pools: blocks of ip:port pairs per node that
 * servers claim as their primary public binding.
 */

interface Allocation {
  id: string;
  nodeId: string;
  node: { id: string; name: string; host: string } | null;
  ip: string;
  port: number;
  protocol: string;
  alias: string;
  serverId: string | null;
  server: { id: string; name: string } | null;
  createdAt: number;
}

interface NodeOpt { id: string; name: string; host: string }
interface ServerOpt { id: string; name: string; nodeId: string }

const FIELD =
  "h-[40px] w-full rounded-lg border border-border bg-[rgba(0,0,0,0.26)] px-[13px] text-[13.5px] text-white outline-none transition-all duration-150 focus:border-brand/60";

export function AllocationsTab() {
  const toast = useToast();
  const [allocs, setAllocs] = useState<Allocation[] | null>(null);
  const [nodes, setNodes] = useState<NodeOpt[]>([]);
  const [servers, setServers] = useState<ServerOpt[]>([]);
  const [nodeId, setNodeId] = useState("");
  const [ip, setIp] = useState("0.0.0.0");
  const [alias, setAlias] = useState("");
  const [protocol, setProtocol] = useState("tcp");
  const [portStart, setPortStart] = useState("");
  const [portEnd, setPortEnd] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [assignTo, setAssignTo] = useState<Allocation | null>(null);
  const [assignServerId, setAssignServerId] = useState("");

  const load = useCallback(async () => {
    try {
      const [a, n, s] = await Promise.all([
        api<{ allocations?: Allocation[] }>("/api/admin/allocations"),
        api<{ nodes?: NodeOpt[] }>("/api/admin/nodes"),
        api<{ servers?: Array<{ id: string; name: string; nodeId: string }> }>("/api/admin/servers"),
      ]);
      setAllocs(a.allocations ?? []);
      setNodes(n.nodes ?? []);
      setServers(s.servers ?? []);
      if (!nodeId && n.nodes?.length) setNodeId(n.nodes[0].id);
    } catch (e) {
      toast.pushError(e);
    }
  }, [toast, nodeId]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const grouped = useMemo(() => {
    const map = new Map<string, { node: NodeOpt | null; list: Allocation[] }>();
    for (const a of allocs ?? []) {
      const key = a.nodeId;
      if (!map.has(key)) {
        map.set(key, {
          node: nodes.find((n) => n.id === key) ?? (a.node ? { id: a.node.id, name: a.node.name, host: a.node.host } : null),
          list: [],
        });
      }
      map.get(key)!.list.push(a);
    }
    for (const g of map.values()) g.list.sort((x, y) => x.port - y.port);
    return [...map.values()];
  }, [allocs, nodes]);

  async function create() {
    setErr(null);
    setBusy(true);
    try {
      const d = await api<{ created: number; skipped: number }>("/api/admin/allocations", {
        method: "POST",
        body: {
          nodeId,
          ip: ip.trim() || "0.0.0.0",
          alias: alias.trim(),
          protocol,
          portStart: Number(portStart),
          portEnd: portEnd.trim() === "" ? Number(portStart) : Number(portEnd),
        },
      });
      toast.push(`${d.created} allocation${d.created === 1 ? "" : "s"} created${d.skipped ? ` (${d.skipped} already existed)` : ""}`, "success");
      setPortStart("");
      setPortEnd("");
      void load();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Failed to create allocations");
    } finally {
      setBusy(false);
    }
  }

  async function del(a: Allocation) {
    try {
      await api(`/api/admin/allocations/${encodeURIComponent(a.id)}`, { method: "DELETE" });
      toast.push(`Port ${a.port} released`, "success");
      void load();
    } catch (e) {
      toast.pushError(e instanceof ApiError ? e.message : "Failed to delete allocation");
    }
  }

  async function unassign(a: Allocation) {
    try {
      await api(`/api/admin/allocations/${encodeURIComponent(a.id)}/unassign`, { method: "POST" });
      toast.push(`Port ${a.port} unassigned`, "success");
      void load();
    } catch (e) {
      toast.pushError(e instanceof ApiError ? e.message : "Failed to unassign");
    }
  }

  async function assign() {
    if (!assignTo || !assignServerId) return;
    try {
      await api(`/api/admin/allocations/${encodeURIComponent(assignTo.id)}/assign`, {
        method: "POST",
        body: { serverId: assignServerId },
      });
      toast.push(`Port ${assignTo.port} assigned`, "success");
      setAssignTo(null);
      setAssignServerId("");
      void load();
    } catch (e) {
      toast.pushError(e instanceof ApiError ? e.message : "Failed to assign");
    }
  }

  const nodeServers = servers.filter((s) => s.nodeId === assignTo?.nodeId);

  return (
    <div className="flex flex-col gap-[18px]">
      {/* creation form */}
      <section className="card flex flex-col gap-[14px] p-[20px]">
        <h3 className="flex items-center gap-[9px] text-[14.5px] font-bold">
          <IconPlus size={16} className="text-fuchsia-300" /> New allocations
        </h3>
        <div className="grid grid-cols-2 gap-[12px] lg:grid-cols-6">
          <label className="flex flex-col gap-[7px] lg:col-span-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Node</span>
            <select className={FIELD} value={nodeId} onChange={(e) => setNodeId(e.target.value)}>
              {nodes.length === 0 && <option value="">No nodes yet</option>}
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>{n.name} — {n.host}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-[7px]">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">IP</span>
            <input className={FIELD + " font-mono !text-[12.5px]"} value={ip} onChange={(e) => setIp(e.target.value)} placeholder="0.0.0.0" />
          </label>
          <label className="flex flex-col gap-[7px]">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Protocol</span>
            <select className={FIELD} value={protocol} onChange={(e) => setProtocol(e.target.value)}>
              <option value="tcp">TCP</option>
              <option value="udp">UDP</option>
            </select>
          </label>
          <label className="flex flex-col gap-[7px]">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Port start</span>
            <input className={FIELD} type="number" min={1} max={65535} value={portStart} onChange={(e) => setPortStart(e.target.value)} placeholder="25565" />
          </label>
          <label className="flex flex-col gap-[7px]">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Port end</span>
            <input className={FIELD} type="number" min={1} max={65535} value={portEnd} onChange={(e) => setPortEnd(e.target.value)} placeholder="= start" />
          </label>
        </div>
        <div className="grid grid-cols-1 gap-[12px] lg:grid-cols-6">
          <label className="flex flex-col gap-[7px] lg:col-span-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Alias (optional)</span>
            <input className={FIELD} value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="play.example.com" />
          </label>
          <div className="flex items-end lg:col-span-4">
            <button className="btn btn-primary" disabled={busy || !nodeId || !portStart} onClick={() => void create()}>
              {busy ? <span className="btn-spinner" /> : <IconPlus size={15} className="flex-none" />} Create block
            </button>
          </div>
        </div>
        {err && (
          <div className="flex items-center gap-[8px] rounded-lg border border-red-500/30 bg-[rgba(248,113,113,0.1)] px-[13px] py-[10px] text-[12.5px] text-red-400">
            <IconAlert size={14} className="flex-none" /> {err}
          </div>
        )}
        <p className="text-[11.5px] leading-[1.6] text-text-3">
          Ports bind 1:1 on the node — a block of 25570-25579 creates ten claimable allocations. Servers created in the
          wizard can pick one, or an allocation can be assigned to an existing server below.
        </p>
      </section>

      {/* listing */}
      {allocs === null ? (
        <div className="card p-6 text-center text-[13px] text-text-3">Loading allocations…</div>
      ) : allocs.length === 0 ? (
        <div className="card flex flex-col items-center gap-[10px] p-[40px] text-center">
          <span className="grid h-[64px] w-[64px] place-items-center rounded-[20px] border border-border bg-white/4">
            <IconGlobe size={26} className="text-text-3" />
          </span>
          <h3 className="text-[16px] font-bold">No allocations yet</h3>
          <p className="max-w-[440px] text-[12.5px] text-text-2">
            Allocations are dedicated ip:port pairs per node. Servers claim one as their public address — exactly like
            Pterodactyl. Create your first block above.
          </p>
        </div>
      ) : (
        grouped.map(({ node, list }) => (
          <section key={node?.id ?? "?"} className="card overflow-hidden p-0">
            <div className="flex items-center gap-[9px] border-b border-border bg-white/1 px-[15px] py-[12px]">
              <IconLayers size={15} className="flex-none text-fuchsia-300" />
              <h3 className="text-[13.5px] font-bold">{node?.name ?? "Unknown node"}</h3>
              <span className="mono text-[11px] text-text-3">{node?.host}</span>
              <span className="ml-auto rounded-full border border-border bg-white/4 px-[8px] py-[2px] text-[10.5px] font-bold text-text-3">
                {list.filter((a) => !a.serverId).length} free / {list.length}
              </span>
            </div>
            <div className="max-h-[380px] overflow-y-auto">
              <table className="w-full text-[12.5px]">
                <thead>
                  <tr className="text-left text-[10.5px] font-black uppercase tracking-wider text-text-3">
                    <th className="px-[15px] py-[9px]">Port</th>
                    <th className="px-[10px] py-[9px]">Proto</th>
                    <th className="px-[10px] py-[9px]">IP</th>
                    <th className="px-[10px] py-[9px]">Alias</th>
                    <th className="px-[10px] py-[9px]">Assigned to</th>
                    <th className="px-[15px] py-[9px] text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((a) => (
                    <tr key={a.id} className="border-t border-border/60">
                      <td className="mono px-[15px] py-[8px] font-bold text-white">{a.port}</td>
                      <td className="px-[10px] py-[8px] text-text-3 uppercase">{a.protocol}</td>
                      <td className="mono px-[10px] py-[8px] text-text-2">{a.ip}</td>
                      <td className="px-[10px] py-[8px] text-text-3">{a.alias || "—"}</td>
                      <td className="px-[10px] py-[8px]">
                        {a.server ? (
                          <span className="rounded-[5px] border border-brand/30 bg-brand/8 px-[7px] py-[3px] text-[11px] font-bold text-brand">{a.server.name}</span>
                        ) : (
                          <span className="text-[11.5px] text-text-3">free</span>
                        )}
                      </td>
                      <td className="px-[15px] py-[8px] text-right">
                        <div className="inline-flex gap-[6px]">
                          {a.serverId ? (
                            <button className="btn btn-ghost btn-sm" onClick={() => void unassign(a)}>Unassign</button>
                          ) : (
                            <button className="btn btn-ghost btn-sm" onClick={() => { setAssignTo(a); setAssignServerId(""); }}>Assign</button>
                          )}
                          {!a.serverId && (
                            <button className="btn btn-red btn-sm !px-2" onClick={() => void del(a)} aria-label={`Delete allocation ${a.port}`}>
                              <IconTrash size={13} className="flex-none" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}

      {/* assign modal */}
      {assignTo && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm" onClick={() => setAssignTo(null)}>
          <div className="card w-full max-w-[440px] p-[20px]" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-[15px] font-bold">Assign port {assignTo.port} ({assignTo.protocol.toUpperCase()})</h3>
            <p className="mt-[6px] text-[12.5px] leading-[1.6] text-text-2">
              The allocation becomes the server's primary public address. If the server is running, restart it to apply
              the new port binding.
            </p>
            <label className="mt-[14px] flex flex-col gap-[7px]">
              <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Server on this node</span>
              <select className={FIELD} value={assignServerId} onChange={(e) => setAssignServerId(e.target.value)}>
                <option value="">Select a server…</option>
                {nodeServers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </label>
            {nodeServers.length === 0 && (
              <p className="mt-[10px] flex items-center gap-[8px] rounded-lg border border-yellow-500/30 bg-[rgba(250,204,21,0.08)] px-[12px] py-[9px] text-[12px] text-yellow-300">
                <IconAlert size={14} className="flex-none" /> No servers exist on this node yet.
              </p>
            )}
            <div className="mt-[16px] flex justify-end gap-[9px]">
              <button className="btn btn-ghost" onClick={() => setAssignTo(null)}>Cancel</button>
              <button className="btn btn-primary" disabled={!assignServerId} onClick={() => void assign()}>Assign</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
