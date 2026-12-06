import { Link } from "react-router-dom";
import { gameAddress } from "../auth/AuthContext";
import type { ServerSummary } from "../auth/AuthContext";
import { useToast } from "../components/Toasts";
import { useTilt } from "../hooks/useTilt";
import { IconActivity, IconGlobe, IconHardDrive, IconCopy, IconCheck, IconServer, IconUsers } from "../components/Icons";

export function StatusBadge({ status }: { status: string | null }) {
  const s = (status ?? "").toLowerCase();
  const cls =
    s === "running" || s === "started" || s === "online"
      ? "badge-green"
      : s === "stopped" || s === "exited" || s === "" || s === "offline" || s === "no-node"
        ? "badge-gray"
        : s === "starting" || s === "restarting" || s === "created"
          ? "badge-blue"
          : s === "killed" || s === "error" || s === "node-offline"
            ? "badge-red"
            : "badge-yellow";
  const label =
    s === "no-node" ? "unassigned" : s === "node-offline" ? "node offline" : s || "unknown";
  return (
    <span className={`status-badge ${cls}`}>
      <span className="w-1.5 h-1.5 rounded-full bg-current shadow-[0_0_6px_currentColor]" />
      {label}
    </span>
  );
}

function artFor(image: string) {
  const seed = image.replace(/[:@]/g, "/");
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % 360;
}

function gameName(image: string) {
  const parts = image.replace(/:latest$/, "").split("/").filter(Boolean);
  const raw = parts.length > 1 ? parts[parts.length - 1] : parts[0] ?? image;
  return raw.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 28);
}

export function ServerCard({ server }: { server: ServerSummary }) {
  const hue = artFor(server.image);
  const running = ["running", "started", "online"].includes((server.status ?? "").toLowerCase());
  const name = gameName(server.image);
  const initials = name.split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  const toast = useToast();
  const address = gameAddress(server.node?.host, server.port);
  const tilt = useTilt<HTMLAnchorElement>(5, 1.015);

  async function copyAddress(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      toast.push(`Copied ${server.name} — ${address}`, "success");
    } catch {
      toast.pushError("Clipboard blocked by the browser");
    }
  }

  return (
    <div className="tilt-wrap animate-[fade-up_520ms_var(--ease)_backwards]">
      <Link
        to={`/servers/${server.id}`}
        ref={tilt.ref}
        onPointerMove={tilt.onPointerMove}
        onPointerLeave={tilt.onPointerLeave}
        className="tilt-host relative flex flex-col overflow-hidden rounded-[4px] border border-border bg-surface transition-colors duration-150 hover:border-brand/50 group"
      >
      <div className="relative h-[118px] grid place-items-center overflow-hidden border-b border-border" style={{ background: `linear-gradient(135deg, hsla(${hue},45%,38%,0.35), hsla(${(hue + 45) % 360},35%,28%,0.18) 60%, #17191f)` }}>
        <span className="absolute inset-0 bg-[linear-gradient(rgba(255,255,255,0.05)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.05)_1px,transparent_1px)] bg-[26px_26px] mask-[linear-gradient(180deg,#000,transparent)] -webkit-mask-[linear-gradient(180deg,#000,transparent)]" />
        <span className="relative z-10 flex items-center justify-center min-w-[54px] h-[14px] rounded-[4px] px-3 font-display text-[20px] font-bold tracking-[0.04em] text-white/95 bg-black/30 border border-white/10">
          {initials}
        </span>
        {running && <span className="absolute top-3 right-3 w-2 h-2 rounded-full bg-green-400 animate-pulse" />}
      </div>

      <div className="flex flex-col gap-[13px] p-[16px]">
        <div className="flex items-start justify-between gap-[10px]">
          <div className="min-w-0 flex flex-col gap-[3px]">
            <h3 className="text-[16px] font-bold trunc">{server.name}</h3>
            <span className="text-[11px] font-semibold tracking-widest uppercase trunc text-text-3">{name}</span>
          </div>
          <StatusBadge status={server.status} />
        </div>

        <div className="flex flex-wrap gap-[6px]">
          {server.owner && (
            <span className="inline-flex items-center gap-[5px] max-w-full px-[3.5px] py-[3px] rounded-[3px] bg-white/4 border border-border text-[11px] font-semibold text-text-2" title={server.owner.email}>
              <IconUsers size={14} className="flex-none opacity-80" />
              <span className="trunc">{server.owner.displayName}</span>
            </span>
          )}
          <span className="inline-flex items-center gap-[5px] max-w-full px-[3.5px] py-[3px] rounded-lg bg-white/4 border border-border text-[11px] font-semibold text-text-2">
            <IconHardDrive size={14} className="text-text-3 flex-none" />
            <span className="trunc" title={server.image}>{name}</span>
          </span>
          <span className="inline-flex items-center gap-[5px] max-w-full px-[3.5px] py-[3px] rounded-lg bg-white/4 border border-border text-[11px] font-semibold text-text-2">
            <IconActivity size={14} className="text-text-3 flex-none" />
            {server.node?.name ?? server.nodeId ?? "—"}
          </span>
          {address ? (
            <button
              onClick={copyAddress}
              title={`Click to copy ${address}`}
              aria-label={`Copy server address ${address}`}
              className="inline-flex items-center gap-[5px] max-w-full px-[3.5px] py-[3px] rounded-lg bg-white/4 border border-border text-[11px] font-semibold text-text-2 font-mono transition-colors duration-150 hover:border-brand/60 hover:text-brand cursor-copy"
            >
              <IconGlobe size={14} className="text-text-3 flex-none" />
              <span className="trunc">{address}</span>
              <IconCopy size={12} className="text-text-3 flex-none" />
            </button>
          ) : server.port != null ? (
            <span className="inline-flex items-center gap-[5px] max-w-full px-[3.5px] py-[3px] rounded-lg bg-white/4 border border-border text-[11px] font-semibold text-text-2">
              <IconGlobe size={14} className="text-text-3 flex-none" />
              {server.port}
            </span>
          ) : null}
        </div>

      <span className="self-start text-[12px] font-bold text-brand opacity-0 translate-x-[-6px] transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:opacity-100 group-hover:translate-x-0">Manage server</span>
      </div>

      </Link>
    </div>
  );
}
