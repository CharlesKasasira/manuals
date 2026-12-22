"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import Image from "next/image";
import Link from "next/link";
import type { Route } from "next";
import {
  ArrowDownWideNarrow, ArrowUpRight, Building2, ChevronDown, ChevronLeft, ChevronRight,
  CloudUpload, Download, FileText, FolderOpen, Globe2, LayoutGrid, List, Loader2,
  LockKeyhole, Search, ShieldAlert, Trash2, Upload, Video, X
} from "lucide-react";
import { useCurrentUser } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { api, API_URL, getToken } from "@/lib/api";
import { manualHref } from "@/lib/manual-links";
import type { Asset, AssetUsage, Visibility } from "@/lib/types";
import { cn, formatDate } from "@/lib/utils";

const accessLabels = { public: "Public", internal: "Internal", private: "Private", restricted: "Restricted" };
const sortLabels = { newest: "Newest", oldest: "Oldest", name: "Name A–Z", size: "Largest" };
type Sort = keyof typeof sortLabels;
const iconButton = "inline-flex size-9 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-950";
const field = "h-10 w-full min-w-0 rounded-lg border border-line bg-white text-sm text-slate-700 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/15";

function formatBytes(value = 0) {
  if (!value) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function fileType(file: Asset) {
  const extension = file.fileName.split(".").pop();
  return (file.fileName.includes(".") && extension ? extension : file.kind).toUpperCase();
}

export function filterFiles(files: Asset[], query: string, access: string, sort: Sort) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return files.filter(file => {
    if (access && file.visibility !== access) return false;
    const text = [file.fileName, file.kind, file.mimeType, file.uploadedBy?.name].join(" ").toLowerCase();
    return terms.every(term => text.includes(term));
  }).sort((a, b) => {
    if (sort === "size") return (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0);
    if (sort === "name") return a.fileName.localeCompare(b.fileName, undefined, { numeric: true });
    return (Date.parse(b.createdAt) - Date.parse(a.createdAt)) * (sort === "oldest" ? -1 : 1);
  });
}

export function scanLabel(file: Asset) {
  if (file.scanStatus === "clean" && file.scanDetails?.verdict === "skipped") return "Not scanned";
  return ({ clean: "Clean", failed: "Scan failed", pending: "Scan pending", flagged: "Flagged" })[file.scanStatus ?? "pending"];
}

function Access({ value }: { value: Visibility }) {
  const Icon = { public: Globe2, internal: Building2, restricted: LockKeyhole, private: LockKeyhole }[value];
  return <span className={cn("inline-flex items-center gap-1 text-xs font-medium", value === "public" ? "text-emerald-700" : "text-slate-600")}>
    <Icon size={13} />{accessLabels[value]}
  </span>;
}

async function fileBlob(file: Asset) {
  const token = getToken();
  const response = await fetch(`${API_URL}/assets/${file.id}/download`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined
  });
  if (!response.ok) throw new Error("File unavailable.");
  return response.blob();
}

function DownloadButton({ file, label = false }: { file: Asset; label?: boolean }) {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await fileBlob(file));
      link.download = file.fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      window.alert("Download failed. Check your connection and file access.");
    } finally {
      setBusy(false);
    }
  }
  return <button type="button" className={label ? "inline-flex h-10 items-center gap-2 rounded-lg bg-slate-950 px-4 text-sm font-semibold text-white" : iconButton}
    aria-label={`Download ${file.fileName}`} title="Download" onClick={download} disabled={busy}>
    {busy ? <Loader2 className="animate-spin" size={17} /> : <Download size={17} />}{label && "Download"}
  </button>;
}

function FileImage({ file, large = false, priority = false }: { file: Asset; large?: boolean; priority?: boolean }) {
  const [broken, setBroken] = useState(false);
  if (file.scanStatus === "flagged") return <ShieldAlert size={26} className="text-rose-700" aria-label="Flagged" />;
  if (broken) return <span className="text-xs text-slate-500">{large ? "Preview unavailable" : fileType(file)}</span>;
  if (file.kind === "image" || file.mimeType?.startsWith("image/")) {
    return <Image fill unoptimized priority={large || priority} src={`${API_URL}/assets/${file.id}/download`}
      alt={large ? file.fileName : ""} onError={() => setBroken(true)} className="object-contain" />;
  }
  const Icon = file.kind === "video" ? Video : FileText;
  return <Icon size={28} className="text-slate-500" />;
}

function FileItem({ file, grid, priority, open }: { file: Asset; grid: boolean; priority: boolean; open: () => void }) {
  const size = formatBytes(file.sizeBytes ?? 0);
  return <li className={cn("group relative min-w-0 bg-white transition-colors",
    grid ? "overflow-hidden rounded-xl border border-line shadow-sm hover:border-emerald-400" :
      "flex items-center gap-3 px-3 py-2.5 hover:bg-slate-50 sm:gap-5 sm:px-5")}>
    <div className={cn("relative grid shrink-0 place-items-center overflow-hidden bg-slate-100",
      grid ? "aspect-[16/9] border-b border-line" : "h-11 w-14 rounded-md border border-line")}>
      <FileImage file={file} priority={priority} />
    </div>
    <button type="button" onClick={open} title={file.fileName} aria-label={`Preview ${file.fileName}, ${size}, ${file.visibility}`}
      className="absolute inset-0 z-10 rounded-lg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-600" />
    <div className={cn("min-w-0 flex-1", grid && "relative p-3 sm:px-4")}>
      <p className={cn("truncate text-sm font-semibold text-slate-950 group-hover:text-emerald-700", grid && "pr-8")}>{file.fileName}</p>
      {grid && <div className="absolute right-1 top-1 z-10 sm:right-2"><DownloadButton file={file} /></div>}
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
        <span className="max-w-full truncate"><span className={grid ? "hidden sm:inline" : ""}>{fileType(file)} · </span>{size}</span>
        <span className={cn("inline-flex", !grid && "sm:hidden")}><Access value={file.visibility} /></span>
        {file.scanStatus === "flagged" || file.scanStatus === "failed" ? <span className="font-semibold text-rose-700">{scanLabel(file)}</span> : null}
      </div>
    </div>
    {!grid && <>
      <span className="hidden w-28 sm:inline-flex"><Access value={file.visibility} /></span>
      <span className="hidden w-44 truncate text-sm text-slate-600 lg:block">{file.uploadedBy?.name ?? "Unknown"}</span>
      <span className="hidden w-32 text-sm text-slate-600 md:block">{formatDate(file.createdAt)}</span>
      <span className="hidden w-20 text-sm text-slate-600 lg:block">{file.usages?.length ?? 0}</span>
      <div className="relative z-10"><DownloadButton file={file} /></div>
    </>}
  </li>;
}

export function AssetsPanel() {
  const user = useCurrentUser();
  const canUpload = user?.role === "admin" || user?.role === "manager";
  const [query, setQuery] = useState("");
  const [access, setAccess] = useState("");
  const [sort, setSort] = useState<Sort>("newest");
  const [grid, setGrid] = useState(true);
  const [upload, setUpload] = useState<{ file?: File } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const assets = useQuery({ queryKey: ["assets"], queryFn: async () => (await api<{ data: Asset[] }>("/assets")).data, retry: false });
  const files = assets.data ?? [];
  const results = filterFiles(files, query, access, sort);
  const index = results.findIndex(file => file.id === selected);
  const total = files.reduce((sum, file) => sum + (file.sizeBytes ?? 0), 0);
  const filtering = Boolean(query.trim() || access);

  function reset() {
    setAccess("");
    setQuery("");
  }

  function finish(message: string) {
    if (upload) {
      reset();
      setSort("newest");
    }
    setUpload(null);
    setSelected(null);
    setNotice(message);
    void assets.refetch();
  }

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!canUpload || upload || selected) return;
    function over(event: DragEvent) {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      setDragging(true);
    }
    function leave(event: DragEvent) {
      if (!event.relatedTarget) setDragging(false);
    }
    function drop(event: DragEvent) {
      event.preventDefault();
      setDragging(false);
      const files = event.dataTransfer?.files;
      if (files?.length === 1) setUpload({ file: files[0] });
      else if (files?.length) setNotice("Drop one file at a time.");
    }
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [canUpload, upload, selected]);

  return (
    <section className="space-y-5">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-950">Files</h1>
          <p className="mt-1 text-sm text-slate-500" aria-live="polite">
            {assets.isLoading ? "Loading files…" : assets.isError ? "Files unavailable" :
              `${filtering ? results.length + " of " : ""}${files.length} ${files.length === 1 ? "file" : "files"} · ${formatBytes(total)}`}
          </p>
        </div>
        {canUpload && <Button onClick={() => setUpload({})} className="rounded-lg bg-emerald-700 hover:bg-emerald-800">
          <Upload size={17} /> Upload file
        </Button>}
      </header>
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <label className="relative w-full min-w-0 md:flex-1">
          <Search size={17} className="absolute left-3 top-3 text-slate-500" />
          <input type="search" aria-label="Search files" placeholder="Search files or uploaders…" value={query}
            onChange={e => setQuery(e.target.value)} className={cn(field, "pl-10 pr-3")} />
        </label>
        <label className="relative min-w-0 flex-1 sm:flex-none">
          <select aria-label="Filter by visibility" value={access} onChange={e => setAccess(e.target.value)} className={cn(field, "appearance-none pl-2 pr-6 max-[370px]:text-xs sm:w-36 sm:pl-3")}>
            <option value="">All access</option>
            {Object.entries(accessLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2 top-3" size={16} />
        </label>
        <label className="relative min-w-0 flex-1 sm:flex-none">
          <ArrowDownWideNarrow className="pointer-events-none absolute left-3 top-3 hidden text-slate-500 sm:block" size={16} />
          <select aria-label="Sort files" value={sort} onChange={e => setSort(e.target.value as Sort)} className={cn(field, "appearance-none pl-2 pr-6 max-[370px]:text-xs sm:w-36 sm:pl-9")}>
            {Object.entries(sortLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2 top-3" size={16} />
        </label>
        <div role="group" aria-label="View files" className="flex h-10 items-center gap-0.5 rounded-lg border border-line bg-white p-1">
          {[{ label: "Grid", Icon: LayoutGrid }, { label: "List", Icon: List }].map(({ label, Icon }) => (
            <button key={label} aria-label={label + " view"} title={label + " view"} aria-pressed={grid === (label === "Grid")}
              onClick={() => setGrid(label === "Grid")} className={cn(iconButton, "size-8", grid === (label === "Grid") && "bg-slate-100 text-slate-950")}><Icon size={17} /></button>
          ))}
        </div>
      </div>
      {assets.isError ? <div role="alert">Could not load your files. <button onClick={() => assets.refetch()} className="underline">Try again</button></div> :
        results.length ? <div className={grid ? "" : "overflow-hidden rounded-xl border border-line bg-white"}>
          {!grid && <div aria-hidden className="hidden items-center gap-5 border-b border-line px-5 py-3 text-xs font-semibold text-slate-500 sm:flex">
            <span className="flex-1">Name</span><span className="w-28">Visibility</span>
            <span className="hidden w-44 lg:block">Uploaded by</span><span className="hidden w-32 md:block">Uploaded</span>
            <span className="hidden w-20 lg:block">Links</span><span className="w-9" />
          </div>}
          <ul className={grid ? "grid grid-cols-2 gap-3 sm:gap-5 md:grid-cols-3 xl:grid-cols-4" : "divide-y divide-line"}>
            {results.map((file, i) => <FileItem key={file.id} file={file} priority={i < 8} grid={grid} open={() => setSelected(file.id)} />)}
          </ul>
        </div> : !assets.isLoading && <div className="rounded-xl border border-dashed border-line bg-white p-12 text-center text-sm text-slate-600">
          <FolderOpen size={32} className="mx-auto mb-3 text-slate-400" />
          {filtering ? <>No matching files. <button className="font-semibold text-emerald-700" onClick={reset}>Clear filters</button></> : "No files yet."}
        </div>}
      {notice && <div role="status" className="fixed bottom-6 left-1/2 z-40 -translate-x-1/2 rounded-lg bg-slate-950 px-4 py-3 text-sm text-white shadow-lg">{notice}</div>}
      {dragging && <div className="pointer-events-none fixed inset-4 z-50 grid place-items-center rounded-lg border-2 border-dashed border-emerald-600 bg-emerald-50/95 text-lg font-semibold text-emerald-800">Drop a file to upload</div>}
      {upload && <UploadDialog initial={upload.file} close={() => setUpload(null)} done={finish} />}
      {index >= 0 && <FileDetails files={results} index={index} select={setSelected} close={() => setSelected(null)} done={finish} />}
    </section>
  );
}

type DialogActions = { close: () => void; done: (message: string) => void };

function Modal({ title, close, busy, wide, children }: {
  title: string; close: () => void; busy: boolean; wide?: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const trigger = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();
    return () => {
      dialog.close();
      document.body.style.overflow = overflow;
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={ref} aria-label={title} onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    onClick={e => { if (e.target === e.currentTarget && !busy) close(); }}
    className={cn("m-auto max-h-[92dvh] w-[94vw] rounded-xl bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/60", wide ? "max-w-5xl" : "max-w-md")}>
    <div>
      <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
        <h2 className="min-w-0 break-all text-lg font-semibold">{title}</h2>
        <button className={iconButton} disabled={busy} onClick={close} aria-label="Close"><X size={18} /></button>
      </header>
      {children}
    </div>
  </dialog>;
}

function UploadDialog({ initial, close, done }: DialogActions & { initial?: File }) {
  const [file, setFile] = useState(initial);
  const [visibility, setVisibility] = useState("internal");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  function choose(files: FileList | null) {
    if (!files?.length || busy) return;
    setFile(files.length === 1 ? files[0] : undefined);
    setError(files.length === 1 ? "" : "Choose one file at a time.");
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || busy) return;
    setBusy(true);
    setError("");
    const body = new FormData();
    body.append("file", file);
    try {
      await api(`/assets?visibility=${visibility}`, { method: "POST", body });
      done("File uploaded.");
    } catch {
      setError("Upload failed. Check your connection and try again.");
      setBusy(false);
    }
  }
  return <Modal title="Upload file" close={close} busy={busy}>
    <form onSubmit={submit} className="space-y-5 p-5" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); choose(e.dataTransfer.files); }}>
      <input hidden ref={input} type="file" onChange={e => choose(e.target.files)} />
      <button type="button" disabled={busy} onClick={() => input.current?.click()}
        className="flex min-h-40 w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-5 text-sm hover:border-emerald-500">
        <CloudUpload size={28} className="text-emerald-700" />
        <span className="max-w-full break-all font-semibold">{file ? file.name : "Drop a file here"}</span>
        <span className="text-slate-600">{file ? formatBytes(file.size) + " · " : "or "}<span className="font-medium text-emerald-700">{file ? "Choose another file" : "Browse files"}</span></span>
      </button>
      <label className="block text-sm font-semibold">Visibility
        <select className={cn(field, "mt-2 px-3 font-normal")} value={visibility} disabled={busy} onChange={e => setVisibility(e.target.value)}>
          {Object.entries(accessLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {visibility === "public" && <p className="text-sm text-slate-600">Anyone with the link can download this file.</p>}
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" disabled={busy} onClick={close}>Cancel</Button>
        <Button disabled={busy || !file} className="bg-emerald-700 hover:bg-emerald-800">
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />} Upload
        </Button>
      </div>
    </form>
  </Modal>;
}

function DocumentPreview({ file }: { file: Asset }) {
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let url: string;
    fileBlob(file).then(blob => {
      if (disposed) return;
      url = URL.createObjectURL(blob);
      setSrc(url);
    }).catch(() => setFailed(true));
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [file]);
  if (failed) return <p role="alert">Preview unavailable</p>;
  if (!src) return <Loader2 className="animate-spin" aria-label="Loading preview" />;
  return file.kind === "video" ? <video src={src} controls className="absolute inset-0 h-full w-full" /> :
    <iframe src={src} title={file.fileName} className="absolute inset-0 h-full w-full" />;
}

function FileDetails({ files, index, select, close, done }: DialogActions & {
  files: Asset[]; index: number; select: (id: string) => void;
}) {
  const file = files[index];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const usages = useQuery({
    queryKey: ["asset-usages", file.id],
    queryFn: async () => (await api<{ data: AssetUsage[] }>(`/assets/${file.id}/usages`)).data, retry: false
  });
  async function remove() {
    if (!file.canDelete || !window.confirm(`Delete “${file.fileName}” from Files?`)) return;
    setBusy(true);
    try {
      await api(`/assets/${file.id}`, { method: "DELETE" });
      done("File deleted.");
    } catch {
      setError("Could not delete this file. Check your permissions and try again.");
      setBusy(false);
    }
  }
  function move(next: number) {
    if (busy || !files[next]) return;
    setError("");
    select(files[next].id);
  }
  return <Modal title={file.fileName} close={close} busy={busy} wide>
    <div className="grid md:grid-cols-[1fr_280px]">
      <div className="relative grid h-[36dvh] min-w-0 place-items-center bg-slate-100 md:h-[60dvh]">
        {file.scanStatus === "flagged" ? <p className="text-sm text-rose-700">Flagged file. Preview disabled.</p> :
          file.kind === "video" || file.mimeType === "application/pdf" ? <DocumentPreview file={file} key={file.id} /> :
          file.kind === "image" || file.mimeType?.startsWith("image/") ? <FileImage key={file.id} file={file} large /> :
          <p className="p-4 text-center text-sm text-slate-600">Download this file to open it.</p>}
      </div>
      <div className="min-w-0 space-y-5 p-5 text-sm md:max-h-[60dvh] md:overflow-y-auto">
        <dl className="space-y-3">
          {[
            ["File", fileType(file) + " · " + formatBytes(file.sizeBytes ?? 0)],
            ["Visibility", <Access key="access" value={file.visibility} />],
            ["Uploaded by", file.uploadedBy?.name ?? "Unknown"],
            ["Uploaded", formatDate(file.createdAt)],
            ["Scan", scanLabel(file)]
          ].map(([name, value]) => <div key={String(name)} className="flex justify-between gap-3">
            <dt className="shrink-0 text-slate-500">{name}</dt><dd className="min-w-0 break-words text-right">{value}</dd>
          </div>)}
        </dl>
        <div className="space-y-2 border-t border-line pt-4">
          <h3 className="font-semibold">Used in</h3>
          {usages.isLoading ? "Checking links…" : usages.isError ? "Could not load links." :
            usages.data?.length ? usages.data.map(({ id, manual, page, context }) => manual &&
              <Link key={id} href={manualHref(context === "published" ? { ...manual, status: "published" } : manual, true, page?.slug) as Route} className="block break-words text-emerald-700 hover:underline">
                {manual.title} <ArrowUpRight className="inline" size={14} />
                {page && <span className="block text-xs text-slate-600">{page.title}</span>}
                {context && <span className="block text-xs text-slate-500">{context === "both" ? "Draft and published version" : context === "draft" ? "Draft" : context === "published" ? "Published version" : context}</span>}
              </Link>) : <p className="text-slate-500">No visible manual links.</p>}
        </div>
        {file.canDelete && <button disabled={busy} className="inline-flex items-center gap-2 font-medium text-rose-700" onClick={remove}>
          <Trash2 size={15} /> Delete file
        </button>}
        {error && <p role="alert" className="text-rose-700">{error}</p>}
      </div>
    </div>
    <footer className="flex items-center justify-between gap-2 border-t border-line p-3 sm:px-5">
      <div className="flex items-center gap-1 text-sm text-slate-600">
        <button className={cn(iconButton, "disabled:opacity-40")} disabled={busy || !index} aria-label="Previous file" onClick={() => move(index - 1)}><ChevronLeft size={17} /></button>
        <span aria-live="polite">{index + 1} of {files.length}</span>
        <button className={cn(iconButton, "disabled:opacity-40")} disabled={busy || index === files.length - 1} aria-label="Next file" onClick={() => move(index + 1)}><ChevronRight size={17} /></button>
      </div>
      <DownloadButton file={file} label />
    </footer>
  </Modal>;
}
