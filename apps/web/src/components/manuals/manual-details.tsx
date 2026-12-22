"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { api } from "@/lib/api";
import type { Manual, Space } from "@/lib/types";
import { Button } from "@/components/ui/button";

const field = "mt-1.5 block w-full rounded-md border border-line bg-white px-3 py-2.5 font-normal outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";

export function ManualDetails({ manual, onClose, onSaved, onArchive }: {
  manual?: Manual;
  onClose: () => void;
  onSaved: (manual: Manual) => void;
  onArchive?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const client = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [title, setTitle] = useState(manual?.title ?? "");
  const spaces = useQuery({ queryKey: ["spaces"], queryFn: async () => (await api<{ data: Space[] }>("/spaces")).data });
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector("input")?.focus();
    return () => node.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !title.trim()) return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    values.title = title.trim();
    const original = { title: manual?.title, description: manual?.description ?? "", visibility: manual?.visibility, spaceId: manual?.space?.id };
    const changes = Object.fromEntries(Object.entries(values).filter(([key, value]) => !manual || original[key as keyof typeof original] !== value));
    if (!Object.keys(changes).length) return onClose();
    if (manual?.publishedAt && changes.visibility && !window.confirm("This changes who can read the published version immediately. Continue?")) return;
    setSaving(true);
    try {
      const { data } = await api<{ data: Manual }>(manual ? "/manuals/" + manual.id : "/manuals", {
        method: manual ? "PATCH" : "POST", body: JSON.stringify(changes)
      });
      client.setQueryData(["manual", data.slug], data);
      for (const key of ["manuals", "manual-reader", "reviews", "search"]) void client.invalidateQueries({ queryKey: [key] });
      onSaved(data);
    } catch {
      setError("Could not save the manual. Check your connection and try again.");
      setSaving(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby="details-title" onCancel={e => saving ? e.preventDefault() : onClose()}
    className="m-auto w-[min(30rem,calc(100%-2rem))] rounded-xl bg-white text-slate-900 shadow-xl backdrop:bg-slate-950/40">
    <form onSubmit={submit} className="space-y-5 p-6 text-sm font-medium">
      <div className="flex items-center justify-between">
        <h2 id="details-title" className="text-xl font-semibold">{manual ? "Manual settings" : "New manual"}</h2>
        <button type="button" aria-label="Close" onClick={onClose} disabled={saving}><X size={19} /></button>
      </div>
      <label className="block">Manual title
        <input name="title" required maxLength={191} value={title} onChange={e => setTitle(e.target.value)} className={field} placeholder="e.g. Employee onboarding" />
      </label>
      {spaces.data?.length ? <label className="block">Space
        <select name="spaceId" required className={field} defaultValue={manual?.space?.id ?? (spaces.data.length === 1 ? spaces.data[0].id : "")}>
          <option value="">Select a space</option>
          {spaces.data.map(space => <option key={space.id} value={space.id}>{space.name}</option>)}
        </select>
      </label> : <p>{spaces.isLoading ? "Loading spaces…" : "No space available. Ask an administrator to add a space."}</p>}
      <details open={!!manual} className="space-y-4">
        <summary className="cursor-pointer text-slate-600">More options</summary>
        <label className="block">Short description (optional)
          <textarea name="description" className={field} defaultValue={manual?.description ?? ""} />
        </label>
        <label className="block">Visibility
          <select name="visibility" className={field} defaultValue={manual?.visibility ?? "internal"}>
            <option value="internal">Internal</option><option value="public">Public</option>
            <option value="private">Private</option><option value="restricted">Restricted</option>
          </select>
        </label>
      </details>
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {onArchive && <button type="button" disabled={saving} onClick={onArchive} className="mr-auto text-rose-700">Archive</button>}
        <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>Cancel</Button>
        <Button disabled={saving || !title.trim() || !spaces.data?.length}>{saving ? "Saving…" : manual ? "Save changes" : "Create manual"}</Button>
      </div>
    </form>
  </dialog>;
}
