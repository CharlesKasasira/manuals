import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { documentHtml } from "@/lib/manual-content";
import type { Manual, ManualPage } from "@/lib/types";
import { useUnsavedChanges } from "./use-unsaved-changes";

type Edit = { html: string; updatedAt: string };

export function useDocumentDraft(manual: Manual) {
  const client = useQueryClient();
  const [edit, setEdit] = useState<Edit>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const saved = useMemo(() => documentHtml(manual.tableOfContents ?? manual.pages), [manual]);
  useUnsavedChanges(!!edit);

  function change(html: string) {
    setEdit(current => html === saved && !pending.current ? undefined : { html, updatedAt: current?.updatedAt ?? manual.updatedAt });
    setError("");
  }

  const save = useCallback(async () => {
    if (!edit || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      const { data } = await api<{ data: { id: string; updatedAt: string } }>(`/manuals/${manual.id}/document`, {
        method: "PUT", body: JSON.stringify({ contentHtml: edit.html, updatedAt: edit.updatedAt })
      });
      const document: ManualPage = {
        ...manual.pages?.find(row => row.id === data.id), id: data.id, manualId: manual.id, slug: "__document",
        title: manual.title, status: "draft", sortOrder: 0, draftContentHtml: edit.html,
        comments: manual.pages?.flatMap(row => row.comments ?? [])
      };
      client.setQueryData<Manual>(["manual", manual.slug], {
        ...manual, pages: [document], tableOfContents: [document], status: "draft", reviewState: "none", updatedAt: data.updatedAt
      });
      // Keep typing that happened while the previous save was in flight.
      setEdit(current => !current || current.html === edit.html ? undefined : { ...current, updatedAt: data.updatedAt });
      for (const key of ["manuals", "reviews", "search", "assets", "asset-usages"]) void client.invalidateQueries({ queryKey: [key] });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "";
      setError(message.includes("no longer available") ? "The manual changed elsewhere. Copy your edits before reloading." :
        message.includes("linked file") ? "A linked file is unavailable. Remove it or choose another file." :
          "Save failed. Your changes are still here.");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }, [client, edit, manual]);

  useEffect(() => {
    if (!edit || saving || error) return;
    const timer = window.setTimeout(save, 1000);
    return () => window.clearTimeout(timer);
  }, [edit, error, save, saving]);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void save();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [save]);

  return { html: edit?.html ?? saved, dirty: !!edit, change, save, saving, error };
}
