import React, { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../auth/AuthContext";
import { useToast } from "../components/Toasts";
import { IconAlert, IconRefresh, IconUsers, IconZap } from "../components/Icons";

/**
 * Player management tab, backed by RCON (Source protocol — Minecraft parses
 * `list` into a roster; other eggs get a raw console). Requires the server's
 * egg to define an RCON port and RCON_PASSWORD in env.
 */

interface PlayersData {
  raw: string;
  players: string[];
}

export function PlayersTab({ serverId }: { serverId: string }) {
  const toast = useToast();
  const [players, setPlayers] = useState<string[] | null>(null);
  const [raw, setRaw] = useState("");
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [command, setCommand] = useState("");
  const [out, setOut] = useState<string>("");
  const outRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const d = await api<PlayersData>(`/api/servers/${encodeURIComponent(serverId)}/players`);
      setPlayers(d.players ?? []);
      setRaw(d.raw ?? "");
      setFailed(null);
    } catch (e) {
      setFailed(e instanceof ApiError ? e.message : "Failed to reach RCON");
    }
  }, [serverId]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 8000);
    return () => window.clearInterval(t);
  }, [load]);

  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [out]);

  async function send(cmd: string) {
    if (!cmd.trim()) return;
    setBusy(cmd);
    try {
      const d = await api<{ response?: string }>(`/api/servers/${encodeURIComponent(serverId)}/rcon`, {
        method: "POST",
        body: { command: cmd },
      });
      setOut((o) => `${o}${o ? "\n" : ""}> ${cmd}\n${d.response ?? "(no output)"}`);
      if (cmd.trim().toLowerCase() === "list" || /kick|ban|op|deop/.test(cmd.toLowerCase())) void load();
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : "RCON command failed";
      setOut((o) => `${o}${o ? "\n" : ""}> ${cmd}\n✕ ${msg}`);
    } finally {
      setBusy(null);
    }
  }

  const configured = failed === null || !failed.includes("RCON is not configured");
  const unreachable = failed !== null && /connection refused|dial failed|no route/i.test(failed);

  return (
    <div className="flex flex-col gap-[16px]">
      <div className="grid grid-cols-1 items-start gap-[16px] lg:grid-cols-[1fr_360px]">
        {/* Player roster */}
        <section className="card flex flex-col gap-[14px] p-[16px]">
          <div className="flex items-center justify-between border-b border-border pb-[11px]">
            <h3 className="flex items-center gap-[8px] text-[13px] font-bold tracking-[0.04em] uppercase text-text-2">
              <IconUsers size={15} className="flex-none text-brand" /> Online players
              {players !== null && (
                <span className="rounded-full border border-border bg-white/4 px-[8px] py-[2px] text-[10.5px] font-bold text-text-3">
                  {players.length}
                </span>
              )}
            </h3>
            <button className="btn btn-ghost btn-sm" onClick={() => void load()} disabled={busy !== null}>
              <IconRefresh size={14} className="flex-none" /> Refresh
            </button>
          </div>

          {!configured ? (
            <div className="flex items-start gap-[9px] rounded-lg border border-yellow-500/30 bg-[rgba(250,204,21,0.08)] px-[13px] py-[11px] text-[12.5px] leading-[1.6] text-yellow-300">
              <IconAlert size={15} className="mt-[1px] flex-none" />
              <span>
                RCON is not configured on this server. Its preset needs an <b>RCON port</b> and the env{" "}
                <span className="mono">RCON_PASSWORD</span> set — Minecraft presets ship with it enabled.
              </span>
            </div>
          ) : players === null && !failed ? (
            <div className="py-[26px] text-center text-[12.5px] text-text-3">Querying server via RCON…</div>
          ) : players !== null && players.length === 0 ? (
            <div className="py-[26px] text-center text-[12.5px] text-text-3">
              Nobody is online right now.
              {raw && <div className="mono mt-[6px] text-[11px] text-text-3/80">{raw}</div>}
            </div>
          ) : players !== null ? (
            <div className="flex flex-wrap gap-[8px]">
              {players.map((p) => (
                <span
                  key={p}
                  className="group inline-flex items-center gap-[6px] rounded-lg border border-border bg-white/4 px-[10px] py-[7px] text-[12.5px] font-semibold text-text-2"
                >
                  <span className="w-[7px] h-[7px] rounded-full bg-green-400 shadow-[0_0_8px_rgba(52,211,153,0.5)]" />
                  {p}
                  <span className="ml-[2px] flex gap-[4px]">
                    <QuickAction label="Kick" onClick={() => void send(`kick ${p}`)} busy={busy === `kick ${p}`} />
                    <QuickAction label="Ban" tone="red" onClick={() => void send(`ban ${p}`)} busy={busy === `ban ${p}`} />
                  </span>
                </span>
              ))}
            </div>
          ) : (
            <div className="flex items-start gap-[9px] rounded-lg border border-red-500/30 bg-[rgba(248,113,113,0.08)] px-[13px] py-[11px] text-[12.5px] leading-[1.6] text-red-400">
              <IconAlert size={15} className="mt-[1px] flex-none" />
              <span>
                {failed}
                {unreachable && (
                  <span className="mt-[4px] block text-text-3">
                    RCON only answers while the server is running. Start it from the Console tab, and make sure
                    <span className="mono"> ENABLE_RCON=TRUE</span> and <span className="mono">RCON_PASSWORD</span> match the preset env.
                  </span>
                )}
              </span>
            </div>
          )}
        </section>

        {/* RCON console */}
        <section className="card flex flex-col gap-[12px] p-[16px]">
          <h3 className="flex items-center gap-[8px] text-[13px] font-bold tracking-[0.04em] uppercase text-text-2">
            <IconZap size={15} className="flex-none text-brand" /> RCON console
          </h3>
          <div
            ref={outRef}
            className="h-[190px] overflow-y-auto rounded-lg border border-border bg-[#04060c] p-[11px] font-mono text-[11.5px] leading-[1.65] text-slate-300 whitespace-pre-wrap break-words"
          >
            {out || <span className="italic text-text-3">// run commands like “say hello”, “list”, “kick Steve”…</span>}
          </div>
          <form
            className="flex items-center gap-[8px]"
            onSubmit={(e) => {
              e.preventDefault();
              void send(command);
              setCommand("");
            }}
          >
            <input
              className="h-[36px] flex-1 min-w-[0] rounded-lg border border-border bg-[rgba(0,0,0,0.3)] px-[12px] font-mono text-[12.5px] text-white outline-none transition-colors focus:border-brand/60"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="say hello"
              spellCheck={false}
              autoComplete="off"
            />
            <button className="btn btn-primary" type="submit" disabled={busy !== null || !command.trim()}>
              Send
            </button>
          </form>
          <div className="flex flex-wrap gap-[6px]">
            {["list", "save-all", "whitelist list"].map((c) => (
              <button key={c} className="btn btn-ghost btn-sm mono !text-[11px]" onClick={() => void send(c)} disabled={busy !== null}>
                {c}
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function QuickAction({ label, onClick, busy, tone = "default" }: { label: string; onClick: () => void; busy: boolean; tone?: "default" | "red" }) {
  return (
    <button
      onClick={onClick}
      disabled={busy}
      title={label}
      className={`inline-flex items-center gap-[3px] rounded-[6px] border px-[7px] py-[3px] text-[10.5px] font-bold transition-all duration-150 ${
        tone === "red"
          ? "border-red-500/30 text-red-400 hover:bg-[rgba(248,113,113,0.12)]"
          : "border-border text-text-3 hover:border-brand/50 hover:text-brand"
      } disabled:opacity-50`}
    >
      {busy ? <span className="btn-spinner !h-[11px] !w-[11px]" /> : null}
      {label}
    </button>
  );
}
