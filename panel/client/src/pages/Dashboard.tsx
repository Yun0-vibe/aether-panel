import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError, useAuth } from "../auth/AuthContext";
import type { ServerSummary } from "../auth/AuthContext";
import { useBranding } from "../brand/BrandContext";
import { ServerCard, StatusBadge } from "../components/ServerCard";
import { useTilt } from "../hooks/useTilt";
import { useCountUp } from "../hooks/useCountUp";
import {
  IconActivity,
  IconChevronRight,
  IconCpu,
  IconLayers,
  IconServer,
  IconSparkle,
  IconZap,
} from "../components/Icons";

export { StatusBadge };

export function Dashboard() {
  const { user } = useAuth();
  const [servers, setServers] = useState<ServerSummary[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const heroTilt = useTilt<HTMLElement>(2.2, 1.004);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await api<{ servers: ServerSummary[] }>("/api/servers");
        if (!cancelled) setServers(data.servers);
      } catch (e) {
        if (!cancelled) setErr(e instanceof ApiError ? e.message : "Failed to load servers");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const stats = useMemo(() => {
    const list = servers ?? [];
    const running = list.filter((s) => ["running", "started", "online"].includes((s.status ?? "").toLowerCase())).length;
    const nodes = new Set(list.map((s) => s.nodeId ?? s.node?.name ?? "")).size;
    return { total: list.length, running, stopped: list.length - running, nodes };
  }, [servers]);

  if (err) {
    return (
      <div className="container">
        <div className="card p-6 text-center">{err}</div>
      </div>
    );
  }

  const firstName = (user?.email ?? "").split("@")[0];
  const { branding } = useBranding();

  return (
    <div className="container dash flex flex-col gap-[24px] rise">
      <section
        ref={heroTilt.ref}
        onPointerMove={heroTilt.onPointerMove}
        onPointerLeave={heroTilt.onPointerLeave}
        className="hero tilt-host relative overflow-hidden flex items-center gap-5 sm:gap-[30px] p-5 sm:p-[34px] rounded-[4px] border border-border bg-[#1b1d23]"
      >
        <div className="relative z-10 max-w-[620px]">
          <span className="hero-eyebrow inline-flex items-center gap-[7px] px-[11px] py-[5px] rounded-full border border-brand/30 bg-brand/10 text-[10.5px] font-bold tracking-wider uppercase text-brand">
            <IconSparkle size={14} />
            {branding.panelName}
          </span>
          <h1 className="mt-[16px] text-[clamp(28px,4vw,44px)] font-bold tracking-[-0.035em] leading-[1.15] text-white">
            Welcome back,{firstName ? ` ${firstName}` : ""}.
          </h1>
          <p className="mt-[12px] max-w-[520px] text-[14.5px] text-text-2 leading-[1.65]">
            Spin up game servers, stream their console and manage backups — all from one control surface.
          </p>
          <div className="mt-[22px] flex gap-[10px] flex-wrap">
            <Link to="/servers" className="btn btn-primary">
              <IconServer size={17} className="flex-none" />
              Open servers
            </Link>
            {user?.role === "admin" && (
              <Link to="/admin" className="btn btn-ghost">
                <IconZap size={17} className="flex-none" />
                Provision a server
              </Link>
            )}
          </div>
        </div>
      </section>

      <section className="stat-grid grid grid-cols-2 gap-[10px] sm:grid-cols-[repeat(auto-fit,minmax(190px,1fr))] sm:gap-[14px]">
        <StatTile icon={<IconServer size={18} className="flex-none" />} label="Total servers" value={stats.total} tone="cyan" />
        <StatTile icon={<IconActivity size={18} className="flex-none" />} label="Online" value={stats.running} tone="green" />
        <StatTile icon={<IconCpu size={18} className="flex-none" />} label="Offline" value={stats.stopped} tone="slate" />
        <StatTile icon={<IconLayers size={18} className="flex-none" />} label="Nodes" value={stats.nodes} tone="violet" />
      </section>

      <section className="dash-section flex flex-col">
        <header className="section-head flex items-end justify-between gap-[16px] mb-[16px]">
          <div>
            <h2 className="section-title text-[19px] font-bold">Your servers</h2>
            <p className="mt-[4px] text-[12.5px] text-text-3">{servers === null ? "Loading fleet…" : `${stats.total} server${stats.total === 1 ? "" : "s"} assigned to you`}</p>
          </div>
          <Link to="/servers" className="section-link inline-flex items-center gap-[4px] text-[12.5px] font-semibold text-text-2 px-[10px] py-[6px] rounded-md border border-border transition-all duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:text-brand hover:border-brand/60 hover:bg-brand/7 hover:gap-[7px]">
            View all
            <IconChevronRight size={15} className="flex-none" />
          </Link>
        </header>

        {!servers ? (
          <div className="server-grid grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] gap-[18px]" aria-busy="true" aria-label="Loading servers">
            {[0, 1, 2].map((i) => <ServerCardSkeleton key={i} />)}
          </div>
        ) : servers.length === 0 ? (
          <div className="card empty-card flex flex-col items-center text-center gap-[10px] px-[24px] py-[44px]">
            <span className="empty-art relative w-[84px] h-[84px] grid place-items-center rounded-[24px] bg-brand/7 border border-brand/22 mb-[6px]">
              <IconServer size={34} className="text-brand" />
              <span className="absolute inset-[-9px] rounded-[30px] border border-dashed border-brand/30 animate-[spin_18s_linear_infinite]" />
            </span>
            <h3 className="text-[19px] font-bold">No servers yet</h3>
            <p className="max-w-[460px] text-text-2 text-[13.5px]">Nothing has been assigned to your account. An admin can provision a game server and attach it to you — or head to the admin console and create one now.</p>
            <div className="empty-actions mt-[8px] flex gap-[10px] flex-wrap justify-center">
              {user?.role === "admin" ? (
                <Link to="/admin?tab=servers" className="btn btn-primary">
                  <IconZap size={17} className="flex-none" />
                  Provision a server
                </Link>
              ) : (
                <Link to="/servers" className="btn btn-ghost">
                  <IconServer size={17} className="flex-none" />
                  Browse servers
                </Link>
              )}
            </div>
          </div>
        ) : (
          <div className="server-grid grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] gap-[18px]">
            {servers.map((s) => <ServerCard server={s} key={s.id} />)}
          </div>
        )}
      </section>
    </div>
  );
}

function StatTile({ icon, label, value, tone }: { icon: React.ReactNode; label: string; value: number; tone: "cyan" | "green" | "slate" | "violet" }) {
  const shown = useCountUp(value);
  const tilt = useTilt<HTMLElement>(3.5, 1.015);
  return (
    <article
      ref={tilt.ref}
      onPointerMove={tilt.onPointerMove}
      onPointerLeave={tilt.onPointerLeave}
      className={`stat-tile tilt-host relative overflow-hidden flex items-center gap-[13px] px-[16px] py-[18px] rounded-[4px] border border-border bg-surface transition-colors duration-150 group hover:border-brand/60 tone-${tone}`}
    >
      <span className={`stat-icon flex-none w-[40px] h-[40px] grid place-items-center rounded-[4px] border border-white/10 bg-white/4 transition-colors duration-150 ${tone === "cyan" ? "text-sky-300 bg-brand/11 border-brand/26" : tone === "green" ? "text-green-400 bg-green/11 border-green/26" : tone === "slate" ? "text-slate-400 bg-slate/10 border-slate/24" : "text-brand bg-brand/12 border-brand/28"}`}>{icon}</span>
      <div className="stat-body flex flex-col leading-[1.2]">
        <span className="stat-value text-[25px] font-display font-black tracking-[-0.03em] tabular-nums">{shown}</span>
        <span className="stat-label mt-[3px] text-[11.5px] font-bold tracking-[0.04em] uppercase text-text-3">{label}</span>
      </div>
      <span className="stat-sheen absolute inset-0 bg-[linear-gradient(120deg,transparent_40%,rgba(255,255,255,0.06)_50%,transparent_60%)] translate-x-[-100%] transition-transform duration-[900ms] ease-[cubic-bezier(0.22,1,0.36,1)] pointer-events-none group-hover:translate-x-[100%]" />
      <span className="tilt-glare rounded-[18px]" aria-hidden="true" />
    </article>
  );
}

/** Shimmer placeholder shown while the fleet loads. */
export function ServerCardSkeleton() {
  return (
    <div className="relative flex flex-col overflow-hidden rounded-[18px] border border-border bg-surface" aria-hidden="true">
      <div className="h-[118px] border-b border-border bg-white/4 skeleton-shimmer" />
      <div className="flex flex-col gap-[13px] p-[16px]">
        <div className="h-[16px] w-[55%] rounded-md bg-white/6 skeleton-shimmer" />
        <div className="h-[11px] w-[35%] rounded-md bg-white/5 skeleton-shimmer" />
        <div className="flex gap-[6px]">
          <div className="h-[24px] w-[92px] rounded-lg bg-white/4 skeleton-shimmer" />
          <div className="h-[24px] w-[110px] rounded-lg bg-white/4 skeleton-shimmer" />
        </div>
      </div>
    </div>
  );
}
