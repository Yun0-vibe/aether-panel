import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError, useAuth } from "../auth/AuthContext";
import { useToast } from "../components/Toasts";
import { IconArchive, IconLock, IconMail, IconShield, IconActivity } from "../components/Icons";

const FIELD =
  "h-[40px] w-full rounded-lg border border-border bg-[#13161c] px-[13px] text-[13.5px] text-white outline-none transition-all duration-150 focus:border-brand/60 focus:bg-[rgba(79,155,237,0.06)]";

function PageHead({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="mb-[22px]">
      <h1 className="page-title text-[clamp(26px,3vw,34px)] font-bold tracking-tight text-white">{title}</h1>
      <p className="mt-[6px] text-[13.5px] text-text-2">{sub}</p>
    </div>
  );
}

function CardHead({ icon, title, sub }: { icon: React.ReactNode; title: string; sub: string }) {
  return (
    <div className="mb-[18px] flex items-center gap-[10px]">
      <span className="grid h-[34px] w-[34px] flex-none place-items-center rounded-[10px] border border-white/8 bg-white/4 text-brand">{icon}</span>
      <div>
        <h3 className="text-[15px] font-bold">{title}</h3>
        <p className="text-[11.5px] text-text-3">{sub}</p>
      </div>
    </div>
  );
}

function ErrorBox({ msg }: { msg: string | null }) {
  if (!msg) return null;
  return <div className="rounded-lg border border-red-500/30 bg-[rgba(248,113,113,0.1)] px-[13px] py-[10px] text-[12.5px] text-red-400">{msg}</div>;
}

function OkBox({ msg }: { msg: string | null }) {
  if (!msg) return null;
  return <div className="rounded-lg border border-green/30 bg-[rgba(52,211,153,0.08)] px-[13px] py-[10px] text-[12.5px] text-green-400">{msg}</div>;
}

interface SecurityState { require2fa: boolean; smtpConfigured: boolean; s3Configured: boolean; webhookConfigured: boolean; }
interface SmtpState { host: string; port: number; secure: boolean; user: string; from: string; hasPassword: boolean; configured: boolean; }
interface WebhookState { url: string; secret: string; events: string; configured: boolean; heartbeat: { enabled: boolean; minutes: number }; }
interface DbBackupState {
  enabled: boolean; everyHours: number; keep: number; uploadToS3: boolean;
  dir: string; s3Configured: boolean;
  archives: Array<{ name: string; sizeBytes: number; createdAt: number }>;
}
interface S3State {
  endpoint: string; region: string; bucket: string; accessKey: string; hasSecret: boolean;
  prefix: string; pathStyle: boolean; configured: boolean;
}

export function AdminSettings() {
  return (
    <div className="rise flex flex-col gap-[20px]">
      <PageHead title="Panel settings" sub="Security policy, outgoing email and off-site backups — all stored in the panel database." />
      <SecurityCard />
      <SmtpCard />
      <S3Card />
      <WebhookCard />
      <DatabaseBackupCard />
    </div>
  );
}

function SecurityCard() {
  const toast = useToast();
  const [state, setState] = useState<SecurityState | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    api<SecurityState>("/api/admin/security").then(setState).catch((e) => toast.pushError(e));
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  async function toggle(next: boolean) {
    setErr(null); setBusy(true);
    try {
      const fresh = await api<SecurityState>("/api/admin/security", { method: "PATCH", body: { require2fa: next } });
      setState(fresh);
      toast.push(next ? "Two-factor authentication is now required" : "Two-factor enforcement disabled", "success");
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Could not save the policy");
    } finally { setBusy(false); }
  }

  return (
    <section className="card">
      <CardHead icon={<IconShield size={17} />} title="Two-factor policy" sub="Require an authenticator app or passkey for every account." />
      <div className="flex flex-wrap items-center justify-between gap-[14px] rounded-[12px] border border-border bg-white/2 px-[15px] py-[13px]">
        <div className="min-w-0">
          <p className="text-[13.5px] font-semibold text-white">Require two-factor authentication</p>
          <p className="mt-[3px] text-[11.5px] leading-[1.5] text-text-3">
            Accounts without a second factor can still open Profile → Security to enrol, but every other page is blocked until they do.
          </p>
        </div>
        <button
          type="button"
          className={state?.require2fa ? "btn btn-red btn-sm" : "btn btn-primary btn-sm"}
          disabled={busy || !state}
          onClick={() => void toggle(!state?.require2fa)}
        >
          {busy ? <span className="btn-spinner" /> : null}
          {state?.require2fa ? "Disable enforcement" : "Enforce 2FA"}
        </button>
      </div>
      {state?.require2fa && (
        <p className="mt-[10px] flex items-center gap-[7px] text-[11.5px] text-green-400"><IconLock size={13} className="flex-none" /> Enforcement is active.</p>
      )}
      <ErrorBox msg={err} />
      {err && <p className="mt-[8px] text-[11.5px] text-text-3">Set up 2FA on your own account first from <Link to="/profile#security" className="font-semibold text-brand hover:underline">Profile → Security</Link>.</p>}
      <div className="mt-[14px] grid grid-cols-1 gap-[8px] text-[11.5px] text-text-3 sm:grid-cols-3">
        <span className={`rounded-lg border px-[10px] py-[7px] ${state?.smtpConfigured ? "border-green/30 text-green-400" : "border-border"}`}>SMTP {state?.smtpConfigured ? "ready" : "not set"}</span>
        <span className={`rounded-lg border px-[10px] py-[7px] ${state?.s3Configured ? "border-green/30 text-green-400" : "border-border"}`}>S3 {state?.s3Configured ? "ready" : "not set"}</span>
        <span className={`rounded-lg border px-[10px] py-[7px] ${state?.webhookConfigured ? "border-green/30 text-green-400" : "border-border"}`}>Webhooks {state?.webhookConfigured ? "ready" : "not set"}</span>
        <span className="rounded-lg border border-border px-[10px] py-[7px]">API keys: enabled</span>
      </div>
    </section>
  );
}

function SmtpCard() {
  const toast = useToast();
  const [state, setState] = useState<SmtpState | null>(null);
  const [host, setHost] = useState("");
  const [port, setPort] = useState(587);
  const [secure, setSecure] = useState(false);
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [from, setFrom] = useState("");
  const [testTo, setTestTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const { user: me } = useAuth();

  const load = useCallback(() => {
    api<SmtpState>("/api/admin/smtp").then((d) => {
      setState(d); setHost(d.host); setPort(d.port); setSecure(d.secure); setUser(d.user); setFrom(d.from);
      setTestTo((prev) => prev || me?.email || "");
    }).catch((e) => toast.pushError(e));
  }, [toast, me?.email]);
  useEffect(() => { load(); }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null); setOk(null); setBusy(true);
    try {
      const d = await api<SmtpState>("/api/admin/smtp", { method: "PATCH", body: { host, port, secure, user, pass, from } });
      setState(d); setPass("");
      toast.push(host ? "SMTP settings saved" : "SMTP disabled", "success");
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Save failed");
    } finally { setBusy(false); }
  }

  async function test() {
    setErr(null); setOk(null); setTesting(true);
    try {
      const d = await api<{ to: string }>("/api/admin/smtp/test", { method: "POST", body: { to: testTo } });
      setOk(`Test message sent to ${d.to}`);
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Test failed");
    } finally { setTesting(false); }
  }

  return (
    <section className="card">
      <CardHead icon={<IconMail size={17} />} title="Outgoing email (SMTP)" sub="Powers password-reset links. Works with any standard SMTP server." />
      <form onSubmit={save} className="flex flex-col gap-[14px]">
        <div className="grid grid-cols-1 gap-[12px] sm:grid-cols-[1fr_130px]">
          <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Host</span><input className={FIELD} value={host} onChange={(e) => setHost(e.target.value)} placeholder="smtp.example.com" /></label>
          <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Port</span><input className={FIELD} type="number" value={port} onChange={(e) => setPort(Number(e.target.value) || 587)} /></label>
        </div>
        <label className="flex items-center gap-[9px] text-[12.5px] text-text-2"><input type="checkbox" checked={secure} onChange={(e) => setSecure(e.target.checked)} /> Implicit TLS (usually port 465). Leave off for STARTTLS on 587.</label>
        <div className="grid grid-cols-1 gap-[12px] sm:grid-cols-2">
          <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Username</span><input className={FIELD} value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" /></label>
          <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Password {state?.hasPassword ? "— stored, leave blank to keep" : ""}</span><input className={FIELD} type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder={state?.hasPassword ? "••••••••" : ""} autoComplete="new-password" /></label>
        </div>
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">From address</span><input className={FIELD} value={from} onChange={(e) => setFrom(e.target.value)} placeholder="Aether Panel <no-reply@example.com>" /></label>
        <ErrorBox msg={err} />
        <OkBox msg={ok} />
        <div className="flex flex-wrap items-center justify-end gap-[9px]">
          <div className="mr-auto flex min-w-[200px] flex-1 items-center gap-[8px]">
            <input className={FIELD} value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="test recipient" />
            <button type="button" className="btn btn-ghost btn-sm flex-none" onClick={() => void test()} disabled={testing || !state?.configured}>{testing ? <span className="btn-spinner" /> : null} Send test</button>
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <span className="btn-spinner" /> : null} Save email settings</button>
        </div>
      </form>
    </section>
  );
}

function S3Card() {
  const toast = useToast();
  const [state, setState] = useState<S3State | null>(null);
  const [endpoint, setEndpoint] = useState("");
  const [region, setRegion] = useState("us-east-1");
  const [bucket, setBucket] = useState("");
  const [accessKey, setAccessKey] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [prefix, setPrefix] = useState("aether/");
  const [pathStyle, setPathStyle] = useState(true);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const load = useCallback(() => {
    api<S3State>("/api/admin/s3").then((d) => {
      setState(d); setEndpoint(d.endpoint); setRegion(d.region); setBucket(d.bucket);
      setAccessKey(d.accessKey); setPrefix(d.prefix); setPathStyle(d.pathStyle);
    }).catch((e) => toast.pushError(e));
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null); setOk(null); setBusy(true);
    try {
      const d = await api<S3State>("/api/admin/s3", { method: "PATCH", body: { endpoint, region, bucket, accessKey, secretKey, prefix, pathStyle } });
      setState(d); setSecretKey("");
      toast.push(bucket ? "S3 settings saved" : "S3 disabled", "success");
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Save failed");
    } finally { setBusy(false); }
  }

  async function test() {
    setErr(null); setOk(null); setTesting(true);
    try {
      const d = await api<{ bucket: string; objects: number }>("/api/admin/s3/test", { method: "POST" });
      setOk(`Connected to ${d.bucket} — ${d.objects} object(s) under the prefix`);
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "S3 test failed");
    } finally { setTesting(false); }
  }

  return (
    <section className="card">
      <CardHead icon={<IconArchive size={17} />} title="S3 backup storage" sub="Copy server backups off-site to AWS S3, R2, B2 or MinIO." />
      <form onSubmit={save} className="flex flex-col gap-[14px]">
        <div className="grid grid-cols-1 gap-[12px] sm:grid-cols-2">
          <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Endpoint</span><input className={FIELD} value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://s3.us-east-1.amazonaws.com" /></label>
          <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Region</span><input className={FIELD} value={region} onChange={(e) => setRegion(e.target.value)} placeholder="us-east-1" /></label>
        </div>
        <div className="grid grid-cols-1 gap-[12px] sm:grid-cols-2">
          <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Bucket</span><input className={FIELD} value={bucket} onChange={(e) => setBucket(e.target.value)} placeholder="my-backups" /></label>
          <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Key prefix</span><input className={FIELD} value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="aether/" /></label>
        </div>
        <div className="grid grid-cols-1 gap-[12px] sm:grid-cols-2">
          <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Access key ID</span><input className={FIELD} value={accessKey} onChange={(e) => setAccessKey(e.target.value)} autoComplete="off" /></label>
          <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Secret key {state?.hasSecret ? "— stored, leave blank to keep" : ""}</span><input className={FIELD} type="password" value={secretKey} onChange={(e) => setSecretKey(e.target.value)} placeholder={state?.hasSecret ? "••••••••" : ""} autoComplete="new-password" /></label>
        </div>
        <label className="flex items-center gap-[9px] text-[12.5px] text-text-2"><input type="checkbox" checked={pathStyle} onChange={(e) => setPathStyle(e.target.checked)} /> Path-style addressing (required by MinIO and some S3-compatible stores)</label>
        <p className="rounded-lg border border-border bg-white/3 px-[13px] py-[10px] text-[11.5px] leading-[1.55] text-text-3">
          Backups are stored as <span className="mono">prefix/server-id/backup-id.tar.gz</span>. Uploads up to 2 GB are supported from the server's Backups tab.
        </p>
        <ErrorBox msg={err} />
        <OkBox msg={ok} />
        <div className="flex flex-wrap justify-end gap-[9px]">
          <button type="button" className="btn btn-ghost" onClick={() => void test()} disabled={testing || !state?.configured}>{testing ? <span className="btn-spinner" /> : null} Test connection</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <span className="btn-spinner" /> : null} Save storage settings</button>
        </div>
      </form>
    </section>
  );
}

function humanSize(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(1)} ${units[i]}`;
}

function DatabaseBackupCard() {
  const toast = useToast();
  const [state, setState] = useState<DbBackupState | null>(null);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const load = useCallback(() => {
    api<DbBackupState>("/api/admin/database-backup").then(setState).catch((e) => toast.pushError(e));
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  async function save(next: Partial<DbBackupState>) {
    setErr(null); setBusy(true);
    try {
      const d = await api<DbBackupState>("/api/admin/database-backup", { method: "PATCH", body: next });
      setState(d);
      toast.push("Database backup settings saved", "success");
    } catch (e) { setErr(e instanceof ApiError ? e.message : "Save failed"); }
    finally { setBusy(false); }
  }

  async function runNow() {
    setErr(null); setOk(null); setRunning(true);
    try {
      const d = await api<{ name: string; sizeBytes: number; uploaded: boolean }>("/api/admin/database-backup/run", { method: "POST" });
      setOk(`${d.name} created (${humanSize(d.sizeBytes)})${d.uploaded ? " and uploaded to S3" : ""}`);
      load();
    } catch (e) { setErr(e instanceof ApiError ? e.message : "Backup failed"); }
    finally { setRunning(false); }
  }

  return (
    <section className="card">
      <CardHead icon={<IconArchive size={17} />} title="Panel database backups" sub="Consistent SQLite snapshots of settings, accounts and server metadata." />
      <div className="flex flex-wrap items-center gap-[9px]">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void save({ enabled: !state?.enabled })} disabled={busy || !state}>
          {state?.enabled ? "Disable automatic backups" : "Enable automatic backups"}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void save({ uploadToS3: !state?.uploadToS3 })} disabled={busy || !state || !state?.s3Configured}>
          S3 upload: {state?.uploadToS3 ? "on" : "off"}
        </button>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void runNow()} disabled={running}>{running ? <span className="btn-spinner" /> : null} Back up now</button>
      </div>
      <div className="mt-[14px] grid grid-cols-1 gap-[12px] sm:grid-cols-2">
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Every (hours)</span><input className={FIELD} type="number" min={1} defaultValue={state?.everyHours ?? 24} key={`h-${state?.everyHours}`} onBlur={(e) => { const v = Number(e.target.value); if (state && v && v !== state.everyHours) void save({ everyHours: v }); }} /></label>
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Keep (archives)</span><input className={FIELD} type="number" min={1} defaultValue={state?.keep ?? 7} key={`k-${state?.keep}`} onBlur={(e) => { const v = Number(e.target.value); if (state && v && v !== state.keep) void save({ keep: v }); }} /></label>
      </div>
      <p className="mt-[12px] text-[11px] text-text-3">Stored in <span className="mono break-all">{state?.dir ?? "…"}</span>. Oldest archives beyond the cap are removed automatically.</p>
      {state?.archives && state.archives.length > 0 && (
        <div className="mt-[12px] flex flex-col divide-y divide-[rgba(255,255,255,0.06)]">
          {state.archives.slice(0, 5).map((a) => (
            <div key={a.name} className="flex items-center justify-between gap-[8px] py-[7px] text-[11.5px]">
              <span className="mono truncate">{a.name}</span>
              <span className="flex-none text-text-3">{humanSize(a.sizeBytes)} · {new Date(a.createdAt).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}
      <ErrorBox msg={err} />
      <OkBox msg={ok} />
    </section>
  );
}

function WebhookCard() {
  const toast = useToast();
  const [state, setState] = useState<WebhookState | null>(null);
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [events, setEvents] = useState("server.*,backup.*,user.*,node.*,admin.*");
  const [heartbeatEnabled, setHeartbeatEnabled] = useState(false);
  const [heartbeatMinutes, setHeartbeatMinutes] = useState(3);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const load = useCallback(() => {
    api<WebhookState>("/api/admin/webhooks").then((d) => {
      setState(d); setUrl(d.url); setEvents(d.events);
      setHeartbeatEnabled(Boolean(d.heartbeat?.enabled));
      setHeartbeatMinutes(d.heartbeat?.minutes ?? 3);
    }).catch((e) => toast.pushError(e));
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null); setOk(null); setBusy(true);
    try {
      const d = await api<WebhookState>("/api/admin/webhooks", { method: "PATCH", body: { url, secret, events, heartbeatEnabled, heartbeatMinutes } });
      setState(d); setSecret("");
      toast.push(url ? "Webhook saved" : "Webhook disabled", "success");
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Save failed");
    } finally { setBusy(false); }
  }

  async function test() {
    setErr(null); setOk(null); setTesting(true);
    try {
      await api("/api/admin/webhooks/test", { method: "POST" });
      setOk("Test event delivered");
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Webhook test failed");
    } finally { setTesting(false); }
  }

  async function testHeartbeat() {
    setErr(null); setOk(null); setTesting(true);
    try {
      await api("/api/admin/webhooks/heartbeat", { method: "POST" });
      setOk("Heartbeat sent — check your webhook receiver");
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Heartbeat failed");
    } finally { setTesting(false); }
  }

  return (
    <section className="card">
      <CardHead icon={<IconActivity size={17} />} title="Webhooks" sub="Mirror activity events to an HTTP endpoint with a signed payload." />
      <form onSubmit={save} className="flex flex-col gap-[14px]">
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Endpoint URL</span><input className={FIELD} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hooks.example.com/aether or https://discord.com/api/webhooks/…" /></label>
        <label className="flex flex-col gap-[7px]"><span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Signing secret {state?.configured ? "— leave blank to keep" : ""}</span><input className={FIELD} type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" /></label>
        <label className="flex flex-col gap-[7px]">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-3">Events (comma-separated, * is a wildcard)</span>
          <input className={FIELD + " font-mono !text-[12.5px]"} value={events} onChange={(e) => setEvents(e.target.value)} placeholder="server.*,backup.*,user.*,node.*,admin.*" />
          <span className="text-[11px] text-text-3">Example: <span className="mono">server.power,backup.*,user.login</span>. Leave blank for all common events.</span>
        </label>
        <p className="rounded-lg border border-border bg-white/3 px-[13px] py-[10px] text-[11.5px] leading-[1.55] text-text-3">
          Each POST contains <span className="mono">{"{ event, at, data }"}</span> and an <span className="mono">X-Aether-Signature: sha256=…</span> HMAC of the raw body using your secret.
          Paste a <span className="text-text-2">Discord webhook URL</span> and events are sent as Discord embeds instead (no signature needed).
        </p>
        <div className="mt-[4px] rounded-[12px] border border-border bg-white/2 px-[13px] py-[12px]">
          <p className="text-[12.5px] font-semibold text-white">Heartbeat / uptime pings</p>
          <p className="mt-[3px] text-[11px] leading-[1.5] text-text-3">Send a signed <span className="mono">panel.heartbeat</span> message with panel status plus which nodes are online/offline. Missing pings mean the panel is offline. Nodes with the heartbeat switch disabled are hidden from the payload.</p>
          <div className="mt-[11px] flex flex-wrap items-end gap-[10px]">
            <label className="flex items-center gap-[7px] text-[12px] text-text-2"><input type="checkbox" checked={heartbeatEnabled} onChange={(e) => setHeartbeatEnabled(e.target.checked)} /> Enabled</label>
            <label className="flex items-center gap-[8px] text-[12px] text-text-2">Every
              <select className={FIELD + " !w-[80px]"} value={heartbeatMinutes} onChange={(e) => setHeartbeatMinutes(Number(e.target.value))}>
                {[2, 3, 4, 5].map((m) => <option key={m} value={m}>{m} min</option>)}
              </select>
            </label>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void testHeartbeat()} disabled={testing || !state?.configured}>Send heartbeat now</button>
          </div>
        </div>
        <ErrorBox msg={err} />
        <OkBox msg={ok} />
        <div className="flex flex-wrap justify-end gap-[9px]">
          <button type="button" className="btn btn-ghost" onClick={() => void test()} disabled={testing || !state?.configured}>{testing ? <span className="btn-spinner" /> : null} Send test event</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <span className="btn-spinner" /> : null} Save webhook</button>
        </div>
      </form>
    </section>
  );
}
