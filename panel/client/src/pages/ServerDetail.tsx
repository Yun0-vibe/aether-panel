import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError, gameAddress, hasServerPerm, useIsAdmin } from "../auth/AuthContext";
import type { ServerSummary } from "../auth/AuthContext";
import { StatusBadge } from "../components/ServerCard";
import { useToast } from "../components/Toasts";
import { useServerNav } from "../components/ServerNav";
import { FilesTab } from "./ServerFiles";
import { BackupsTab } from "./ServerBackups";
import { PlayersTab } from "./ServerPlayers";
import { AccessTab } from "./ServerAccess";
import { DatabasesTab } from "./ServerDatabases";
import { IconChevronLeft, IconPower, IconRefresh, IconSkull, IconStop, IconTerminal, IconClock, IconGlobe, IconServer, IconActivity, IconCpu, IconMemory, IconCopy, IconCheck, IconUsers, IconZap, IconHardDrive, IconLock, IconSettings, IconPlus, IconTrash } from "../components/Icons";

interface ConsoleLine { kind: "out" | "status"; text: string; }

type Action = "start" | "stop" | "restart" | "kill";
type ServerTab = "Console" | "Players" | "Files" | "Backups" | "Databases" | "Access" | "Startup" | "Network" | "Activity" | "Settings";

interface StatsSnap {
  running: boolean;
  cpuPercent: number;
  memUsedMB: number;
  memLimitMB: number;
  pids: number;
}

/** Polls the daemon relay for one server's live resource usage. */
function LiveStats({ id, runningStatus }: { id: string; runningStatus: boolean }) {
  const [stats, setStats] = useState<StatsSnap | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let dead = false;
    async function poll() {
      try {
        const d = await api<{ stats?: StatsSnap }>(`/api/servers/${encodeURIComponent(id)}/stats`);
        if (dead) return;
        const s = d.stats ?? null;
        setStats(s);
        setFailed(false);
        if (s && s.running) {
          setHistory((h) => {
            const next = [...h, s.cpuPercent];
            return next.length > 40 ? next.slice(-40) : next;
          });
        }
      } catch {
        if (!dead) setFailed(true);
      }
    }
    void poll();
    const t = window.setInterval(poll, 5000);
    return () => { dead = true; window.clearInterval(t); };
  }, [id]);

  if (failed) return null; // offline node: hide silently, status badge already shows it

  const cpu = stats?.cpuPercent ?? 0;
  const memU = stats?.memUsedMB ?? 0;
  const memL = Math.max(stats?.memLimitMB ?? 0, 1);
  const memPct = Math.min(100, (memU / memL) * 100);

  // Sparkline path (0-100 scaled, right-aligned).
  const W = 240, H = 42;
  const pts = history.length > 1
    ? history.map((v, i) => `${(i / (history.length - 1)) * W},${H - Math.min(100, v) / 100 * (H - 4) - 2}`).join(" ")
    : null;

  return (
    <section className="card p-[16px] flex flex-col gap-[13px]">
      <h3 className="flex items-center gap-[8px] text-[13px] font-bold tracking-[0.04em] uppercase text-text-2">
        <IconActivity size={15} className="flex-none text-brand" /> Live usage
        <span className={`ml-auto inline-flex items-center gap-[6px] text-[10.5px] font-bold normal-case tracking-normal ${runningStatus ? "text-green-400" : "text-text-3"}`}>
          <span className={`w-[6px] h-[6px] rounded-full ${runningStatus ? "bg-green-500 animate-pulse" : "bg-slate-500"}`} />
          {runningStatus ? "live" : "stopped"}
        </span>
      </h3>

      <div>
        <div className="flex items-baseline justify-between">
          <span className="inline-flex items-center gap-[6px] text-[11px] font-bold uppercase tracking-wider text-text-3"><IconCpu size={13} className="flex-none" /> CPU</span>
          <span className="font-mono text-[16px] font-bold text-white">{cpu.toFixed(1)}<span className="text-[11px] text-text-3">%</span></span>
        </div>
        {pts && (
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} className="mt-[6px] overflow-visible" preserveAspectRatio="none" aria-hidden="true">
            <polyline points={pts} fill="none" stroke="#4f9bed" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" opacity="0.9" />
            <polyline points={`0,${H} ${pts} ${W},${H}`} fill="rgba(79,155,237,0.10)" stroke="none" />
          </svg>
        )}
      </div>

      <div>
        <div className="flex items-baseline justify-between">
          <span className="inline-flex items-center gap-[6px] text-[11px] font-bold uppercase tracking-wider text-text-3"><IconMemory size={13} className="flex-none" /> Memory</span>
          <span className="font-mono text-[13px] font-bold text-white">{memU.toFixed(0)}<span className="text-[11px] text-text-3"> / {memL.toFixed(0)} MB</span></span>
        </div>
        <div className="mt-[7px] h-[6px] w-full overflow-hidden rounded-full bg-white/6">
          <div
            className="h-full rounded-full transition-all duration-500 brand-grad"
            style={{ width: `${runningStatus ? memPct : 0}%` }}
          />
        </div>
      </div>

      <div className="flex items-center justify-between border-t border-border pt-[11px] text-[11.5px] text-text-3">
        <span>Processes</span>
        <span className="font-mono text-white">{stats?.pids ?? 0}</span>
      </div>
    </section>
  );
}

/** host:port chip with one-click copy-to-clipboard. */
function CopyAddress({ address, label }: { address: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      toast.push(`Copied ${label} — ${address}`, "success");
      setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.pushError("Clipboard blocked by the browser");
    }
  }

  return (
    <button
      onClick={copy}
      className="group inline-flex items-center gap-[7px] px-[10px] py-[7px] rounded-lg bg-white/4 border border-border font-mono text-[11.5px] text-text-2 transition-all duration-150 hover:border-brand/60 hover:text-brand"
      title={`Click to copy ${address}`}
      aria-label={`Copy server address ${address}`}
    >
      <IconGlobe size={14} className="flex-none text-text-3 group-hover:text-brand" />
      <span className="trunc max-w-[220px]">{address}</span>
      {copied ? <IconCheck size={13} className="flex-none text-green-400" /> : <IconCopy size={13} className="flex-none text-text-3 group-hover:text-brand" />}
    </button>
  );
}

function buildWsUrl(id: string) {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/api/servers/${encodeURIComponent(id)}/console`;
}

interface DiskSnap { bytes: number; files: number; limitMB: number; }

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 10 ? 0 : 1)} ${units[i]}`;
}

/** Disk usage polled from the daemon, with the admin-configured quota. */
function DiskUsage({ id, limitMB }: { id: string; limitMB?: number | null }) {
  const [disk, setDisk] = useState<DiskSnap | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const d = await api<DiskSnap>(`/api/servers/${encodeURIComponent(id)}/disk`);
      setDisk(d); setFailed(false);
    } catch { setFailed(true); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  if (failed) return null;

  const used = disk?.bytes ?? 0;
  const limit = (disk?.limitMB ?? limitMB ?? 0) * 1024 * 1024;
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
  const tone = pct >= 95 ? "bg-red-500" : pct >= 80 ? "bg-yellow-400" : "bg-brand";

  return (
    <section className="card p-[16px] flex flex-col gap-[11px]">
      <div className="flex items-center justify-between gap-[8px]">
        <h3 className="flex items-center gap-[8px] text-[13px] font-bold tracking-[0.04em] uppercase text-text-2">
          <IconHardDrive size={15} className="flex-none text-brand" /> Disk usage
        </h3>
        <button className="text-text-3 transition-colors hover:text-brand" title="Refresh disk usage" onClick={() => void load()}><IconRefresh size={14} /></button>
      </div>
      <div className="flex items-baseline justify-between gap-[8px]">
        <span className="text-[16px] font-bold text-white">{formatBytes(used)}</span>
        <span className="text-[11.5px] text-text-3">{limit > 0 ? `of ${formatBytes(limit)}` : "unlimited"}</span>
      </div>
      {limit > 0 && (
        <div className="h-[7px] overflow-hidden rounded-full border border-border bg-[rgba(0,0,0,0.3)]">
          <div className={`h-full rounded-full ${tone} transition-[width] duration-300`} style={{ width: `${pct}%` }} />
        </div>
      )}
      <p className="text-[11px] text-text-3">{disk?.files ?? 0} files · quota enforced on uploads and file edits</p>
    </section>
  );
}

/* ------------------------------------------------------------ startup tab */

interface StartupInfo {
  command: string;
  env: Record<string, string>;
  image: string;
  eggId: string | null;
  eggName: string | null;
  eggStartup: string | null;
  startupDetect: string | null;
  ports: Array<{ port: number; protocol: string }>;
  canEdit: boolean;
}

function StartupTab({ id }: { id: string }) {
  const toast = useToast();
  const [info, setInfo] = useState<StartupInfo | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [command, setCommand] = useState("");
  const [rows, setRows] = useState<Array<{ k: string; v: string }>>([]);
  const [motd, setMotd] = useState("");
  const [iconBusy, setIconBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detecting, setDetecting] = useState(false);

  const load = useCallback(async () => {
    try {
      setLoadErr(null);
      const d = await api<{ startup: StartupInfo }>(`/api/servers/${encodeURIComponent(id)}/startup`);
      setInfo(d.startup);
      setCommand(d.startup.command);
      setMotd(d.startup.env.MOTD ?? "");
      setRows(Object.entries(d.startup.env).map(([k, v]) => ({ k, v })));
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : "Failed to load startup settings";
      setLoadErr(msg);
      toast.pushError(msg);
    }
  }, [id, toast]);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    setBusy(true);
    try {
      const env: Record<string, string> = {};
      for (const r of rows) if (r.k.trim()) env[r.k.trim()] = r.v;
      if (info && (info.eggId === "minecraft-java" || info.image.includes("minecraft-server"))) env.MOTD = motd;
      await api(`/api/servers/${encodeURIComponent(id)}/startup`, { method: "PATCH", body: { command, env } });
      toast.push("Startup settings saved — restart the server to apply them", "success");
      void load();
    } catch (e) {
      toast.pushError(e instanceof ApiError ? e.message : "Could not save startup settings");
    } finally { setBusy(false); }
  }

  async function detect() {
    setDetecting(true);
    try {
      const d = await api<{ result?: { command?: string } }>(`/api/servers/${encodeURIComponent(id)}/detect`, { method: "POST" });
      if (d.result?.command) { setCommand(d.result.command); toast.push(`Detected: ${d.result.command}`, "success"); }
      else toast.push("No startup command detected in /data", "info");
    } catch (e) {
      toast.pushError(e instanceof ApiError ? e.message : "Detection failed");
    } finally { setDetecting(false); }
  }

  async function uploadIcon(file: File | null) {
    if (!file) return;
    setIconBusy(true);
    try {
      const img = new Image();
      const url = URL.createObjectURL(file);
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("That file is not an image"));
        img.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas is unavailable");
      ctx.drawImage(img, 0, 0, 64, 64);
      URL.revokeObjectURL(url);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Could not convert the image");
      const res = await fetch(
        `/api/servers/${encodeURIComponent(id)}/files/upload?path=${encodeURIComponent("/server-icon.png")}`,
        { method: "POST", credentials: "include", body: blob },
      );
      if (!res.ok) throw new Error((await res.text()).slice(0, 200) || `upload failed (${res.status})`);
      toast.push("Server icon updated — restart the server to show it", "success");
    } catch (e) {
      toast.pushError(e instanceof Error ? e.message : "Icon upload failed");
    } finally {
      setIconBusy(false);
    }
  }

  if (loadErr && !info) {
    return (
      <div className="card p-6 flex flex-col items-start gap-[10px] text-[13px] text-text-3">
        <span>Could not load startup settings: {loadErr}</span>
        <span className="text-[12px]">The panel backend may be running an older build. Restart it, then retry.</span>
        <button className="btn btn-ghost btn-sm" onClick={() => void load()}>Retry</button>
      </div>
    );
  }
  if (!info) return <div className="card p-6 text-[13px] text-text-3">Loading startup settings…</div>;
  const editable = info.canEdit;
  const isMc = info.eggId === "minecraft-java" || info.image.includes("minecraft-server");

  return (
    <div className="flex flex-col gap-[16px] max-w-[900px]">
      <section className="card p-[18px] flex flex-col gap-[12px]">
        <h3 className="flex items-center gap-[8px] text-[13px] font-bold uppercase tracking-[0.04em] text-text-2">
          <IconZap size={15} className="flex-none text-brand" /> Startup command
        </h3>
        <p className="text-[12px] text-text-3">
          The command the container runs. Preset: <span className="text-text-2">{info.eggName ?? "Custom"}</span>
          {info.eggStartup && <> · default <code className="mono text-[11px] text-text-2">{info.eggStartup}</code></>}
        </p>
        <div className="flex flex-col sm:flex-row gap-[8px]">
          <input
            className="h-[40px] flex-1 min-w-0 rounded-lg border border-border bg-[#13161c] px-[13px] font-mono text-[12.5px] text-white outline-none transition-all duration-150 focus:border-brand/60"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            disabled={!editable}
            placeholder={isMc ? "/start (image default)" : "java -Xms128M -Xmx1024M -jar server.jar nogui"}
            spellCheck={false}
          />
          <button className="btn btn-ghost" type="button" onClick={() => void detect()} disabled={!editable || detecting}>
            {detecting ? <span className="btn-spinner" /> : null}{detecting ? "Detecting…" : "Detect"}
          </button>
        </div>
        {isMc && !command && (
          <p className="text-[11.5px] leading-[1.6] text-text-3">
            The itzg Minecraft image starts the server itself (<span className="mono">/start</span>) and downloads
            the jar chosen by <span className="mono">TYPE</span>/<span className="mono">VERSION</span> — there is no
            fixed <span className="mono">server.jar</span> to point at. Leave this empty unless you want to override it.
          </p>
        )}
      </section>

      {isMc && (
        <section className="card p-[18px] flex flex-col gap-[12px]">
          <h3 className="flex items-center gap-[8px] text-[13px] font-bold uppercase tracking-[0.04em] text-text-2">
            <IconServer size={15} className="flex-none text-brand" /> Minecraft appearance
          </h3>
          <label className="flex flex-col gap-[6px]">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">MOTD (message of the day)</span>
            <input
              className="h-[40px] w-full rounded-lg border border-border bg-[#13161c] px-[13px] text-[13.5px] text-white outline-none transition-all duration-150 focus:border-brand/60"
              value={motd}
              onChange={(e) => setMotd(e.target.value)}
              disabled={!editable}
              maxLength={120}
              placeholder="A Minecraft Server"
            />
          </label>
          <label className="flex flex-col gap-[6px]">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Server icon</span>
            <input
              type="file"
              accept="image/png,image/jpeg"
              className="text-[12.5px] text-text-2 file:mr-[10px] file:rounded-md file:border file:border-border file:bg-white/5 file:px-[10px] file:py-[6px] file:text-[12px] file:font-semibold file:text-text-2"
              onChange={(e) => { void uploadIcon(e.target.files?.[0] ?? null); e.target.value = ""; }}
              disabled={!editable || iconBusy}
            />
            {iconBusy && <span className="text-[11.5px] text-text-3">Resizing to 64×64 and uploading…</span>}
          </label>
          <span className="text-[11px] text-text-3">MOTD applies after Save + restart. The icon is resized to 64×64 PNG and written to /server-icon.png.</span>
        </section>
      )}

      <section className="card p-[18px] flex flex-col gap-[12px]">
        <div className="flex items-center justify-between gap-[10px]">
          <h3 className="flex items-center gap-[8px] text-[13px] font-bold uppercase tracking-[0.04em] text-text-2">
            <IconSettings size={15} className="flex-none text-brand" /> Environment variables
          </h3>
          {editable && (
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => setRows((r) => [...r, { k: "", v: "" }])}>
              <IconPlus size={13} /> Add
            </button>
          )}
        </div>
        <p className="text-[12px] text-text-3">Minecraft presets read these on boot, e.g. <span className="mono text-text-2">TYPE=PAPER</span>, <span className="mono text-text-2">VERSION=LATEST</span>, <span className="mono text-text-2">EULA=TRUE</span>.</p>
        <div className="flex flex-col gap-[7px]">
          {rows.map((r, i) => (
            <div key={i} className="flex items-center gap-[6px]">
              <input
                className="h-[34px] w-[38%] min-w-[120px] rounded-md border border-border bg-[#13161c] px-[9px] font-mono text-[12px] text-white outline-none focus:border-brand/60"
                value={r.k}
                placeholder="KEY"
                onChange={(e) => setRows((cur) => cur.map((x, j) => (j === i ? { ...x, k: e.target.value } : x)))}
                disabled={!editable}
                spellCheck={false}
              />
              <input
                className="h-[34px] flex-1 min-w-0 rounded-md border border-border bg-[#13161c] px-[9px] font-mono text-[12px] text-white outline-none focus:border-brand/60"
                value={r.v}
                placeholder="value"
                onChange={(e) => setRows((cur) => cur.map((x, j) => (j === i ? { ...x, v: e.target.value } : x)))}
                disabled={!editable}
                spellCheck={false}
              />
              {editable && (
                <button className="grid h-[34px] w-[34px] flex-none place-items-center rounded-md border border-border text-text-3 hover:border-red/40 hover:text-red-400" type="button" onClick={() => setRows((cur) => cur.filter((_, j) => j !== i))} aria-label={`Remove ${r.k || "variable"}`}>
                  <IconTrash size={13} />
                </button>
              )}
            </div>
          ))}
          {rows.length === 0 && <p className="text-[12px] text-text-3">No environment variables.</p>}
        </div>
        {editable && (
          <div className="flex items-center gap-[10px] border-t border-border pt-[12px]">
            <button className="btn btn-primary" type="button" onClick={() => void save()} disabled={busy}>
              {busy ? <span className="btn-spinner" /> : null}{busy ? "Saving…" : "Save changes"}
            </button>
            <span className="text-[11.5px] text-text-3">Restart the server to apply.</span>
          </div>
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------ network tab */

function NetworkTab({ server }: { server: ServerSummary & { ports?: Array<{ port: number; protocol: string }> } }) {
  const ports = server.ports ?? [];
  const primary = server.port ?? ports.find((p) => p.protocol === "tcp")?.port ?? null;
  const address = gameAddress(server.node?.host, primary);
  return (
    <div className="flex flex-col gap-[16px] max-w-[900px]">
      <section className="card p-[18px] flex flex-col gap-[12px]">
        <h3 className="flex items-center gap-[8px] text-[13px] font-bold uppercase tracking-[0.04em] text-text-2">
          <IconGlobe size={15} className="flex-none text-brand" /> Connection
        </h3>
        {address ? <CopyAddress address={address} label="server address" /> : <p className="text-[12.5px] text-text-3">No allocation assigned yet.</p>}
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-[10px] text-[12.5px]">
          <div><dt className="text-[10px] font-bold uppercase tracking-widest text-text-3">Node</dt><dd className="text-white">{server.node?.name ?? server.nodeId}</dd></div>
          <div><dt className="text-[10px] font-bold uppercase tracking-widest text-text-3">Host</dt><dd className="mono text-white">{server.node?.host ?? "—"}</dd></div>
          <div><dt className="text-[10px] font-bold uppercase tracking-widest text-text-3">Primary port</dt><dd className="mono text-white">{primary ?? "—"}</dd></div>
          <div><dt className="text-[10px] font-bold uppercase tracking-widest text-text-3">SFTP</dt><dd className="mono text-white">{server.node?.host ?? "—"}:2022</dd></div>
        </dl>
      </section>
      <section className="card p-[18px] flex flex-col gap-[10px]">
        <h3 className="text-[13px] font-bold uppercase tracking-[0.04em] text-text-2">Allocated ports</h3>
        {ports.length === 0 && <p className="text-[12.5px] text-text-3">No ports allocated.</p>}
        <div className="flex flex-wrap gap-[6px]">
          {ports.map((p) => (
            <span key={`${p.port}-${p.protocol}`} className="rounded-[3px] border border-border bg-white/4 px-[8px] py-[4px] font-mono text-[11.5px] text-text-2">{p.port}/{p.protocol}</span>
          ))}
        </div>
        <p className="text-[11.5px] text-text-3">Ports are assigned by an admin from Allocations.</p>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------ activity tab */

interface ActivityRow { id: number; user_email: string; action: string; detail: string; ip: string; created_at: number; }

function ActivityTab({ id }: { id: string }) {
  const toast = useToast();
  const [rows, setRows] = useState<ActivityRow[] | null>(null);
  useEffect(() => {
    let dead = false;
    api<{ activity: ActivityRow[] }>(`/api/servers/${encodeURIComponent(id)}/activity`)
      .then((d) => { if (!dead) setRows(d.activity); })
      .catch((e) => { if (!dead) { setRows([]); toast.pushError(e instanceof ApiError ? e.message : "Failed to load activity"); } });
    return () => { dead = true; };
  }, [id, toast]);
  if (!rows) return <div className="card p-6 text-[13px] text-text-3">Loading activity…</div>;
  return (
    <section className="card p-[18px] flex flex-col gap-[10px] max-w-[1000px]">
      <h3 className="flex items-center gap-[8px] text-[13px] font-bold uppercase tracking-[0.04em] text-text-2"><IconActivity size={15} className="flex-none text-brand" /> Recent activity</h3>
      {rows.length === 0 && <p className="text-[12.5px] text-text-3">Nothing recorded for this server yet.</p>}
      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="table">
            <thead><tr><th>When</th><th>Action</th><th>User</th><th>IP</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap text-text-2">{new Date(r.created_at).toLocaleString()}</td>
                  <td className="font-semibold text-white">{r.action}</td>
                  <td className="text-text-2">{r.user_email || "system"}</td>
                  <td className="mono text-text-3">{r.ip || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------ settings tab */

function SettingsTab({ id, server, onChanged }: { id: string; server: ServerSummary; onChanged: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(server.name);
  const [busy, setBusy] = useState(false);
  const [reinstalling, setReinstalling] = useState(false);

  async function rename() {
    if (!name.trim() || name.trim() === server.name) return;
    setBusy(true);
    try {
      await api(`/api/servers/${encodeURIComponent(id)}`, { method: "PATCH", body: { name: name.trim() } });
      toast.push("Server renamed", "success");
      onChanged();
    } catch (e) {
      toast.pushError(e instanceof ApiError ? e.message : "Rename failed");
    } finally { setBusy(false); }
  }

  async function reinstall() {
    if (!window.confirm(`Reinstall ${server.name}? The install script runs again in /data and can overwrite files.`)) return;
    setReinstalling(true);
    try {
      await api(`/api/servers/${encodeURIComponent(id)}/reinstall`, { method: "POST" });
      toast.push("Reinstall finished", "success");
    } catch (e) {
      toast.pushError(e instanceof ApiError ? e.message : "Reinstall failed");
    } finally { setReinstalling(false); }
  }

  return (
    <div className="flex flex-col gap-[16px] max-w-[900px]">
      <section className="card p-[18px] flex flex-col gap-[12px]">
        <h3 className="flex items-center gap-[8px] text-[13px] font-bold uppercase tracking-[0.04em] text-text-2"><IconSettings size={15} className="flex-none text-brand" /> General</h3>
        <label className="flex flex-col gap-[6px]">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Server name</span>
          <div className="flex gap-[8px]">
            <input className="h-[40px] flex-1 min-w-0 rounded-lg border border-border bg-[#13161c] px-[13px] text-[13.5px] text-white outline-none focus:border-brand/60" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} />
            <button className="btn btn-primary" onClick={() => void rename()} disabled={busy || !name.trim() || name.trim() === server.name}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </label>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-[10px] text-[12.5px] border-t border-border pt-[12px]">
          <div><dt className="text-[10px] font-bold uppercase tracking-widest text-text-3">Server ID</dt><dd className="mono text-white">{server.id}</dd></div>
          <div><dt className="text-[10px] font-bold uppercase tracking-widest text-text-3">Image</dt><dd className="mono text-white">{server.image}</dd></div>
        </dl>
      </section>

      <section className="card p-[18px] flex flex-col gap-[10px]">
        <h3 className="text-[13px] font-bold uppercase tracking-[0.04em] text-text-2">Reinstall</h3>
        <p className="text-[12.5px] text-text-3">Runs the preset's install script again in a one-shot container with <span className="mono">/data</span> mounted. Use it to repair missing files.</p>
        <div>
          <button className="btn btn-amber" onClick={() => void reinstall()} disabled={reinstalling}>
            {reinstalling ? <span className="btn-spinner" /> : null}{reinstalling ? "Reinstalling…" : "Reinstall server"}
          </button>
        </div>
      </section>
    </div>
  );
}

export function ServerDetail() {
  const { id = "" } = useParams();
  const isAdmin = useIsAdmin();
  const [server, setServer] = useState<(ServerSummary & { ports?: Array<{ port: number; protocol: string }> }) | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [stopping, setStopping] = useState(false);
  const [connected, setConnected] = useState(false);
  const [lines, setLines] = useState<ConsoleLine[]>([]);
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [tab, setTab] = useState<ServerTab>("Console");

  const wsRef = useRef<WebSocket | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const refresh = useCallback(async () => {
    try {
      const data = await api<{ server?: ServerSummary } & Partial<ServerSummary>>(`/api/servers/${encodeURIComponent(id)}`);
      const s = ("server" in data && data.server ? data.server : (data as ServerSummary));
      setServer(s);
    } catch (e) {
      setLoadErr(e instanceof ApiError ? e.message : "Failed to load server");
    }
  }, [id]);

  useEffect(() => {
    void refresh();
    const t = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    let dead = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | undefined;
    function connect() {
      if (dead) return;
      ws = new WebSocket(buildWsUrl(id));
      wsRef.current = ws;
      ws.onopen = () => { if (!dead) setConnected(true); };
      ws.onmessage = (ev) => {
        try {
          const frame = JSON.parse(ev.data as string) as { t?: string; d?: string };
          if (frame.t === "out" && typeof frame.d === "string") {
            // Strip ANSI colour codes so the console shows plain text.
            const text = frame.d.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
            setLines((prev: ConsoleLine[]) => {
              const next: ConsoleLine[] = [...prev, { kind: "out", text }];
              return next.length > 2000 ? next.slice(-2000) : next;
            });
          }
        } catch { /* ignore */ }
      };
      ws.onclose = () => { if (dead) return; setConnected(false); retryTimer = window.setTimeout(connect, 1500); };
      ws.onerror = () => ws?.close();
    }
    connect();
    return () => { dead = true; if (retryTimer) window.clearTimeout(retryTimer); ws?.close(); wsRef.current = null; };
  }, [id]);

  useEffect(() => { const el = scrollRef.current; if (el) el.scrollTop = el.scrollHeight; }, [lines]);

  useEffect(() => {
    if (!stopping) return;
    const st = (server?.status ?? "").toLowerCase();
    if (!["running", "started", "online", "starting", "restarting"].includes(st)) setStopping(false);
  }, [stopping, server?.status]);

  async function power(action: Action) {
    if (server?.suspended && ["start", "restart"].includes(action)) {
      toast.push("This server is suspended — ask an admin to unsuspend it", "error");
      return;
    }
    if (action === "stop") setStopping(true);
    if (action === "start" || action === "kill") setStopping(false);
    setBusy(action);
    try {
      await api(`/api/servers/${encodeURIComponent(id)}/power`, { method: "POST", body: { action } });
      toast.push(`Sent "${action}" to server`, "success");
      void refresh();
    } catch (e) {
      toast.pushError(e instanceof ApiError ? e.message : "Power action failed");
    } finally { setBusy(null); }
  }

  function sendCommand(e?: React.FormEvent) {
    e?.preventDefault();
    const cmd = input.trim();
    if (!cmd) return;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ t: "in", d: cmd }));
      setHistory((h) => [...h, cmd]);
      setHistIdx(-1);
      setInput("");
    } else { toast.push("Console not connected", "error"); }
    inputRef.current?.focus();
  }

  function onInputKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      if (history.length === 0) return;
      let idx = histIdx;
      idx = e.key === "ArrowUp" ? (histIdx < 0 ? history.length - 1 : Math.max(0, histIdx - 1)) : (histIdx < 0 ? -1 : histIdx + 1 >= history.length ? -1 : histIdx + 1);
      setHistIdx(idx);
      setInput(idx >= 0 ? history[idx] : "");
    }
  }

  if (loadErr) {
    return (<div className="container"><div className="card p-6">{loadErr} — <Link to="/servers">back to servers</Link></div></div>);
  }
  if (!server) {
    return (<div className="container page-loading flex flex-col items-center justify-center gap-[14px] min-h-[46vh] text-text-3 text-[13px]"><div className="spinner" /></div>);
  }

  const status = server.status ?? "";
  const running = ["running", "started", "online"].includes(status.toLowerCase());
  const starting = ["starting", "restarting"].includes(status.toLowerCase());

  // Tab availability follows subuser permissions; owners/admins get everything.
  const canConsole = hasServerPerm(server, "console.view", isAdmin);
  const canSend = hasServerPerm(server, "console.send", isAdmin);
  const canPower = hasServerPerm(server, "power", isAdmin);
  const canFiles = hasServerPerm(server, "files", isAdmin);
  const canBackups = hasServerPerm(server, "backups", isAdmin);
  const canRcon = Boolean(server.rconPort) && hasServerPerm(server, "rcon", isAdmin);
  const canDatabases = hasServerPerm(server, "databases", isAdmin);
  const canManage = isAdmin || server.via !== "subuser";

  const tabs = [
    canConsole && { key: "Console" as ServerTab, label: "Console", icon: <IconTerminal size={16} className="flex-none opacity-80" /> },
    canRcon && { key: "Players" as ServerTab, label: "Players", icon: <IconZap size={16} className="flex-none opacity-80" /> },
    canFiles && { key: "Files" as ServerTab, label: "Files", icon: <IconServer size={16} className="flex-none opacity-80" /> },
    canBackups && { key: "Backups" as ServerTab, label: "Backups", icon: <IconClock size={16} className="flex-none opacity-80" /> },
    canDatabases && { key: "Databases" as ServerTab, label: "Databases", icon: <IconServer size={16} className="flex-none opacity-80" /> },
    canManage && { key: "Access" as ServerTab, label: "Access", icon: <IconUsers size={16} className="flex-none opacity-80" /> },
    canManage && { key: "Startup" as ServerTab, label: "Startup", icon: <IconZap size={16} className="flex-none opacity-80" /> },
    canConsole && { key: "Network" as ServerTab, label: "Network", icon: <IconGlobe size={16} className="flex-none opacity-80" /> },
    canManage && { key: "Activity" as ServerTab, label: "Activity", icon: <IconActivity size={16} className="flex-none opacity-80" /> },
    canManage && { key: "Settings" as ServerTab, label: "Settings", icon: <IconSettings size={16} className="flex-none opacity-80" /> },
  ].filter(Boolean) as Array<{ key: ServerTab; label: string; icon: React.ReactNode }>;

  return (
    <div className="container server-detail">
      <ServerNavSync serverName={server.name} tabs={tabs} tab={tab} setTab={setTab} />
      {server.suspended && (
        <div className="mb-[14px] flex items-center gap-[9px] rounded-[12px] border border-yellow-500/35 bg-[rgba(250,204,21,0.09)] px-[15px] py-[11px] text-[12.5px] text-yellow-200">
          <IconLock size={15} className="flex-none" /> This server is suspended. Power-on is blocked until an admin unsuspends it.
        </div>
      )}
      <div className="breadcrumbs flex items-center gap-[8px] mb-[14px] text-[12.5px] text-text-3">
        <Link to="/servers" className="crumb-link inline-flex items-center gap-[4px] font-semibold text-text-2 hover:text-brand transition-colors duration-150">
          <IconChevronLeft size={14} className="flex-none" />
          Servers
        </Link>
        <span className="crumb-sep">/</span>
        <span className="crumb-current text-[12.5px] font-semibold text-white">{server.name}</span>
      </div>

      <div className="card detail-head flex items-center justify-between gap-[18px] flex-wrap mb-[18px]">
        <div className="detail-head-left min-w-0 flex flex-col gap-[9px]">
          <h1 className="page-title text-[clamp(26px,3vw,34px)] font-bold text-white">{server.name}</h1>
          <div className="detail-meta flex items-center gap-[8px] flex-wrap">
            <span className="detail-chip inline-flex items-center gap-[6px] px-[4px] py-[10px] rounded-lg bg-white/4 border border-border text-[11.5px] font-semibold text-text-2"><IconServer size={14} className="flex-none text-text-3" /><span className="trunc max-w-[260px]" title={server.image}>{server.image}</span></span>
            <span className="detail-chip inline-flex items-center gap-[6px] px-[4px] py-[10px] rounded-lg bg-white/4 border border-border text-[11.5px] font-semibold text-text-2"><IconActivity size={14} className="flex-none text-text-3" /><span>Node: {server.node?.name ?? server.nodeId}</span></span>
            {(() => {
              const primary = server.port ?? server.ports?.find((p) => p.protocol === "tcp")?.port ?? null;
              const addr = gameAddress(server.node?.host, primary);
              return addr ? <CopyAddress address={addr} label="server address" /> : null;
            })()}
            <StatusBadge status={status} />
          </div>
        </div>
        {tab === "Console" && (
        <div className="power-buttons flex gap-[8px] flex-wrap">
          {stopping ? (
            <PowerBtn label="Kill" action="kill" busy={busy} onClick={power} tone="red" icon={<IconSkull size={16} className="flex-none" />} disabled={!canPower} />
          ) : running || starting ? (
            <>
              {running && <PowerBtn label="Restart" action="restart" busy={busy} onClick={power} tone="blue" icon={<IconRefresh size={16} className="flex-none" />} disabled={!canPower} />}
              <PowerBtn label="Stop" action="stop" busy={busy} onClick={power} tone="amber" icon={<IconStop size={16} className="flex-none" />} disabled={!canPower} />
              <PowerBtn label="Kill" action="kill" busy={busy} onClick={power} tone="red" icon={<IconSkull size={16} className="flex-none" />} disabled={!canPower} />
            </>
          ) : (
            <PowerBtn label="Start" action="start" busy={busy} onClick={power} tone="green" icon={<IconPower size={16} className="flex-none" />} disabled={!canPower} />
          )}
        </div>
        )}
      </div>

      <div className="tab-nav flex gap-[4px] mb-[18px] border-b border-border overflow-x-auto lg:hidden">
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} className={`tab relative h-[40px] px-[15px] border-r rounded-[10px]_rounded-[10px]_0_0 text-[13px] font-bold whitespace-nowrap transition-all duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] ${tab === t.key ? "text-brand" : "text-text-3"} hover:text-white hover:bg-white/4`} onClick={() => setTab(t.key)}>
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {tab === "Console" && canConsole && (
        <div className="detail-grid grid grid-cols-[1fr_300px] gap-[16px] align-start">
          <section className="card console-card p-[16px] flex flex-col">
            <div className="console-head flex items-center justify-between gap-[10px] mb-[12px] pb-[11px] border-b border-border">
              <span className="console-title flex items-center gap-[8px] font-display text-[13px] font-bold tracking-[0.04em] uppercase">Console</span>
              <span className="ml-auto flex items-center gap-[10px]">
                <button type="button" className="text-[11px] font-semibold text-text-3 transition-colors hover:text-brand" onClick={() => setLines([])}>Clear</button>
                <span className={`conn-dot flex items-center gap-[7px] text-[11.5px] font-bold ${connected ? "text-green-400" : "text-text-3"}`}>
                  {connected ? "connected" : "connecting…"}
                  {connected && <span className="w-[7px] h-[7px] rounded-full bg-green-400 animate-pulse" />}
                </span>
              </span>
            </div>
            <div className="console flex-1 h-[calc(100vh-340px)] min-h-[280px] overflow-y-auto p-[14px] rounded-lg bg-[#04060c] border border-border font-mono text-[12px] leading-[1.7] text-slate-300" ref={scrollRef}>
              {lines.length === 0 && <div className="console-empty text-text-3 italic text-center pt-[40px]">// waiting for output…</div>}
              {lines.map((l, i) => (<div key={i} className="console-line mb-[2px] whitespace-pre-wrap break-words">{l.text}</div>))}
            </div>
            <form className="console-input-row flex items-center gap-[9px] mt-[12px]" onSubmit={sendCommand}>
              <span className="console-prompt font-mono font-bold text-brand">$</span>
              <input ref={inputRef} className="console-input flex-1 min-w-[0] h-[36px] px-[12px] rounded-lg bg-[#000]/3 border border-border font-mono text-[12.5px] outline-none focus:border-brand/60 focus-visible:ring-3 focus-visible:ring-brand/20 transition-all duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onInputKey} placeholder={canSend ? "Type a command and press Enter…" : "Read-only — you cannot send commands"} disabled={!canSend} spellCheck={false} autoComplete="off" />
              <button className="btn btn-primary" type="submit" disabled={!connected || !canSend}>Send</button>
            </form>
          </section>

          <aside className="flex flex-col gap-[16px]">
            <LiveStats id={id} runningStatus={running} />
            <DiskUsage id={id} limitMB={server.diskLimitMB} />
            <section className="card info-card flex flex-col gap-[14px] p-[16px]">
              <h3 className="text-[14px] font-bold tracking-[0.04em] uppercase text-text-2">Server info</h3>
              <dl className="info-list flex flex-col gap-[13px] m-0">
                <div className="flex flex-col gap-[4px]"><dt className="text-[10px] font-black tracking-widest uppercase text-text-3">Preset</dt><dd className="text-[13px] text-white">{server.eggName ?? "Custom image"}</dd></div>
                <div className="flex flex-col gap-[4px]"><dt className="text-[10px] font-black tracking-widest uppercase text-text-3">Image</dt><dd className="mono text-[13px] text-white">{server.image}</dd></div>
                <div className="flex flex-col gap-[4px]"><dt className="text-[10px] font-black tracking-widest uppercase text-text-3">Ports</dt><dd className="flex flex-wrap gap-[4px]">{(server.ports ?? []).map((p) => (<span key={`${p.port}-${p.protocol}`} className="rounded-[4px] border border-border bg-white/4 px-[6px] py-[2px] text-[10.5px] font-bold text-text-2">{p.port}/{p.protocol}</span>))}{!(server.ports ?? []).length && <span className="text-white">{server.port ?? "—"}</span>}</dd></div>
                <div className="flex flex-col gap-[4px]"><dt className="text-[10px] font-black tracking-widest uppercase text-text-3">Node</dt><dd className="text-[13px] text-white">{server.node?.name ?? server.nodeId}{server.node?.host && <span className="muted text-text-3"> ({server.node.host})</span>}</dd></div>
                <div className="flex flex-col gap-[4px]"><dt className="text-[10px] font-black tracking-widest uppercase text-text-3">Status</dt><dd className="flex items-center gap-[2px]"><StatusBadge status={status} /></dd></div>
              </dl>
              <div className="cpu-note mt-[12px] border-t border-border pt-[12px] text-[11.5px] text-text-3 leading-[1.6]">CPU/memory limits (cpus, memoryMB) are configured by admins when the server is created.</div>
            </section>
          </aside>
        </div>
      )}

      {tab === "Players" && canRcon && <PlayersTab serverId={id} />}
      {tab === "Files" && canFiles && <FilesTab serverId={id} />}
      {tab === "Backups" && canBackups && <BackupsTab serverId={id} />}
      {tab === "Databases" && canDatabases && <DatabasesTab serverId={id} />}
      {tab === "Access" && canManage && <AccessTab serverId={id} />}
      {tab === "Startup" && canManage && <StartupTab id={id} />}
      {tab === "Network" && canConsole && <NetworkTab server={server} />}
      {tab === "Activity" && canManage && <ActivityTab id={id} />}
      {tab === "Settings" && canManage && <SettingsTab id={id} server={server} onChanged={() => void refresh()} />}
    </div>
  );
}

function PowerBtn({ label, action, busy, onClick, tone, icon, disabled }: { label: string; action: Action; busy: Action | null; onClick: (a: Action) => void; tone: "green" | "blue" | "amber" | "red"; icon: React.ReactNode; disabled?: boolean }) {
  const active = busy === action;
  const tones: Record<string, string> = { green: "btn-green", blue: "btn-blue", amber: "btn-amber", red: "btn-red" };
  return (
    <button className={`btn ${tones[tone]}`} disabled={busy !== null || disabled} title={disabled ? `${label} requires power permission` : undefined} onClick={() => onClick(action)}>
      {active ? <span className="btn-spinner" /> : icon}
      {active ? `${label}…` : label}
    </button>
  );
}

/** Mirrors the server's tab list into the main sidebar while this page is open. */
function ServerNavSync({ serverName, tabs, tab, setTab }: { serverName: string; tabs: Array<{ key: ServerTab; label: string; icon: React.ReactNode }>; tab: ServerTab; setTab: (t: ServerTab) => void }) {
  const { setNav } = useServerNav();
  const keys = tabs.map((t) => t.key).join(",");
  useEffect(() => {
    setNav({
      serverName,
      items: tabs.map((t) => ({ key: t.key, label: t.label, icon: t.icon })),
      active: tab,
      onSelect: (k) => setTab(k as ServerTab),
    });
    // `keys` captures tab membership; icons/labels are stable per key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverName, keys, tab, setNav, setTab]);
  useEffect(() => () => setNav(null), [setNav]);
  return null;
}
