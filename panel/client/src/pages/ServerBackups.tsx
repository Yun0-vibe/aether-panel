import React, { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../auth/AuthContext";
import { useToast } from "../components/Toasts";
import { ConfirmModal } from "../components/ConfirmModal";
import type { ConfirmRequest } from "../components/ConfirmModal";
import { IconDownload, IconRefresh, IconTrash, IconArchive, IconUpload, IconHardDrive } from "../components/Icons";

interface Backup { id: string; sizeBytes: number; createdAt: string; }
interface S3State { configured: boolean; prefix?: string; backups: Backup[]; }

function humanSize(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"]; let v = n; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 10 ? 0 : 1)} ${units[i]}`;
}

export function BackupsTab({ serverId }: { serverId: string }) {
  const toast = useToast();
  const base = `/api/servers/${encodeURIComponent(serverId)}`;
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [s3, setS3] = useState<S3State | null>(null);
  const [s3Err, setS3Err] = useState<string | null>(null);
  const [s3Busy, setS3Busy] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const data = await api<{ backups: Backup[] }>(`${base}/backups`);
      setBackups(data.backups); setLoadErr(null);
    } catch (e) { setLoadErr(e instanceof ApiError ? e.message : "Failed to load backups"); }
  }, [base]);

  const loadS3 = useCallback(async () => {
    try {
      const data = await api<S3State>(`${base}/backups/s3`);
      setS3(data); setS3Err(null);
    } catch (e) { setS3Err(e instanceof ApiError ? e.message : "Failed to load off-site backups"); }
  }, [base]);

  useEffect(() => { void reload(); void loadS3(); }, [reload, loadS3]);

  async function createBackup() {
    setCreating(true);
    toast.push("Backup started — this can take a while depending on server size…", "info");
    try {
      const b = await api<Backup>(`${base}/backups`, { method: "POST" });
      toast.push(`Backup ${b.id} created (${humanSize(b.sizeBytes)})`, "success");
      await reload();
    } catch (e) { toast.pushError(e instanceof ApiError ? e.message : "Backup failed"); } finally { setCreating(false); }
  }

  function downloadBackup(b: Backup) { window.open(`${base}/backups/${encodeURIComponent(b.id)}`); }
  function downloadS3(b: Backup) { window.open(`${base}/backups/s3/${encodeURIComponent(b.id)}`); }

  async function uploadToS3(b: Backup) {
    setS3Busy(b.id);
    toast.push(`Uploading ${b.id} to S3…`, "info");
    try {
      await api(`${base}/backups/s3/${encodeURIComponent(b.id)}`, { method: "POST" });
      toast.push(`Uploaded ${b.id} to off-site storage`, "success");
      await loadS3();
    } catch (e) {
      toast.pushError(e instanceof ApiError ? e.message : "S3 upload failed");
    } finally { setS3Busy(null); }
  }

  function askRestore(b: Backup) {
    setConfirmReq({ title: "Restore backup", confirmLabel: "Restore", message: (<>Restore backup <span className="mono">{b.id}</span> ({humanSize(b.sizeBytes)})?</>), warning: "Restoring replaces EVERY file currently on the server with the contents of this backup — anything added or changed since the backup was taken will be wiped. The server is stopped during the restore and must be started again from the Console tab.", onConfirm: async () => { setConfirmBusy(true); try { await api(`${base}/backups/${encodeURIComponent(b.id)}/restore`, { method: "POST" }); toast.push("Restored; server stopped (start it in Console tab)", "success"); setConfirmReq(null); } catch (e) { toast.pushError(e instanceof ApiError ? e.message : "Restore failed"); } finally { setConfirmBusy(false); } } });
  }

  function askDelete(b: Backup) {
    setConfirmReq({ title: "Delete backup", danger: true, confirmLabel: "Delete", message: (<>Permanently delete backup <span className="mono">{b.id}</span>?</>), warning: "Deleted backups cannot be recovered. Download it first if you want to keep a copy.", onConfirm: async () => { setConfirmBusy(true); try { await api(`/api/servers/${encodeURIComponent(serverId)}/backups/${encodeURIComponent(b.id)}`, { method: "DELETE" }); toast.push(`Deleted backup ${b.id}`, "success"); setConfirmReq(null); await reload(); } catch (e) { toast.pushError(e instanceof ApiError ? e.message : "Delete failed"); } finally { setConfirmBusy(false); } } });
  }

  function askS3Restore(b: Backup) {
    setConfirmReq({ title: "Restore off-site backup", confirmLabel: "Download & restore", message: (<>Restore <span className="mono">{b.id}</span> ({humanSize(b.sizeBytes)}) from S3?</>), warning: "The archive is downloaded from your bucket and replaces every file on the server. The server is stopped during the restore and must be started again from the Console tab.", onConfirm: async () => { setConfirmBusy(true); try { await api(`${base}/backups/s3/${encodeURIComponent(b.id)}/restore`, { method: "POST" }); toast.push("Restored from S3; server stopped (start it in Console tab)", "success"); setConfirmReq(null); } catch (e) { toast.pushError(e instanceof ApiError ? e.message : "S3 restore failed"); } finally { setConfirmBusy(false); } } });
  }

  function askS3Delete(b: Backup) {
    setConfirmReq({ title: "Delete off-site backup", danger: true, confirmLabel: "Delete", message: (<>Delete <span className="mono">{b.id}</span> from the S3 bucket?</>), warning: "This removes the object from your bucket. Local backups are not affected.", onConfirm: async () => { setConfirmBusy(true); try { await api(`${base}/backups/s3/${encodeURIComponent(b.id)}`, { method: "DELETE" }); toast.push(`Deleted S3 backup ${b.id}`, "success"); setConfirmReq(null); await loadS3(); } catch (e) { toast.pushError(e instanceof ApiError ? e.message : "S3 delete failed"); } finally { setConfirmBusy(false); } } });
  }

  return (
    <>
      <section className="card table-card files-card overflow-hidden">
        <div className="files-toolbar flex items-center justify-between gap-[14px] px-[14px] py-[14px] border-b border-border bg-white/1 flex-wrap">
          <p className="backup-hint text-[12.5px] text-text-2">Backups are full snapshots of the server directory, including the world.</p>
          <div className="files-actions flex gap-[6px] flex-wrap"><button className="btn btn-primary btn-sm" onClick={() => void createBackup()} disabled={creating}>{creating ? <span className="btn-spinner" /> : null}{creating ? "Creating backup…" : "Create backup"}</button></div>
        </div>
        {loadErr !== null && <div className="files-error p-[16px] text-red-400 text-[13px]">{loadErr}</div>}
        {loadErr === null && backups !== null && backups.length === 0 && (
          <div className="files-empty flex flex-col items-center gap-[6px] p-[44px] p-[20px] text-center text-[13px] text-text-3"><span className="empty-art small flex items-center justify-center w-[54px] h-[54px] rounded-[16px] bg-brand/7 border border-brand/22 mb-[4px] mx-auto text-brand"><IconArchive size={26} className="flex-none" /></span><strong className="text-text text-[14.5px]">No backups yet</strong><span>Create one to snapshot the entire server directory.</span></div>
        )}
        {loadErr === null && backups !== null && backups.length > 0 && (
          <table className="table files-table">
            <thead><tr><th>Backup</th><th>Size</th><th>Created</th><th className="th-actions">Actions</th></tr></thead>
            <tbody>
              {backups.map((b) => (
                <tr key={b.id}>
                  <td className="mono text-[13px]">{b.id}</td><td className="muted text-[13px]">{humanSize(b.sizeBytes)}</td><td className="muted text-[13px]">{b.createdAt ? new Date(b.createdAt).toLocaleString() : "—"}</td>
                  <td className="td-actions flex justify-end gap-[6px]">
                    <button className="btn btn-ghost btn-sm btn-icon-text" onClick={() => downloadBackup(b)}><IconDownload size={14} className="flex-none" /> Download</button>
                    {s3?.configured && (
                      <button className="btn btn-ghost btn-sm btn-icon-text" onClick={() => void uploadToS3(b)} disabled={s3Busy === b.id}><IconUpload size={14} className="flex-none" /> {s3Busy === b.id ? "Uploading…" : "To S3"}</button>
                    )}
                    <button className="btn btn-ghost btn-sm btn-icon-text" onClick={() => askRestore(b)}><IconRefresh size={14} className="flex-none" /> Restore</button>
                    <button className="btn btn-ghost btn-sm btn-icon-text btn-danger-text" onClick={() => askDelete(b)}><IconTrash size={14} className="flex-none" /> Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card table-card files-card overflow-hidden">
        <div className="files-toolbar flex items-center justify-between gap-[14px] px-[14px] py-[14px] border-b border-border bg-white/1 flex-wrap">
          <div className="min-w-0">
            <p className="flex items-center gap-[7px] text-[13px] font-semibold text-white"><IconHardDrive size={15} className="flex-none text-brand" /> Off-site backups (S3)</p>
            <p className="mt-[3px] text-[12px] text-text-3">{s3?.configured ? <>Stored under <span className="mono">{s3.prefix}</span> in your bucket.</> : "An admin can connect a bucket in Admin → Settings."}</p>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={() => void loadS3()}><IconRefresh size={14} className="flex-none" /> Refresh</button>
        </div>
        {s3Err !== null && <div className="p-[16px] text-[13px] text-red-400">{s3Err}</div>}
        {s3Err === null && s3 !== null && !s3.configured && (
          <div className="p-[22px] text-center text-[12.5px] text-text-3">S3 backup storage is not configured for this panel.</div>
        )}
        {s3Err === null && s3?.configured && s3.backups.length === 0 && (
          <div className="p-[22px] text-center text-[12.5px] text-text-3">No off-site backups yet — upload a local backup with the <b>To S3</b> button above.</div>
        )}
        {s3Err === null && s3?.configured && s3.backups.length > 0 && (
          <table className="table files-table">
            <thead><tr><th>Backup</th><th>Size</th><th>Uploaded</th><th className="th-actions">Actions</th></tr></thead>
            <tbody>
              {s3.backups.map((b) => (
                <tr key={b.id}>
                  <td className="mono text-[13px]">{b.id}</td><td className="muted text-[13px]">{humanSize(b.sizeBytes)}</td><td className="muted text-[13px]">{b.createdAt ? new Date(b.createdAt).toLocaleString() : "—"}</td>
                  <td className="td-actions flex justify-end gap-[6px]">
                    <button className="btn btn-ghost btn-sm btn-icon-text" onClick={() => downloadS3(b)}><IconDownload size={14} className="flex-none" /> Download</button>
                    <button className="btn btn-ghost btn-sm btn-icon-text" onClick={() => askS3Restore(b)}><IconRefresh size={14} className="flex-none" /> Restore</button>
                    <button className="btn btn-ghost btn-sm btn-icon-text btn-danger-text" onClick={() => askS3Delete(b)}><IconTrash size={14} className="flex-none" /> Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <ConfirmModal req={confirmReq} busy={confirmBusy} onClose={() => setConfirmReq(null)} />
    </>
  );
}
