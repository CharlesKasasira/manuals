"use client";

import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, BookOpenCheck, CheckCircle2, ExternalLink, FilePlus2, FileText, GripVertical, Loader2, MessageSquarePlus, Pencil, Send, Trash2, Upload, UserRound, XCircle } from "lucide-react";
import Link from "next/link";
import { confirmDiscard, useUnsavedChanges } from "./use-unsaved-changes";
import { ReaderLayout } from "./reader-layout";
import { ManualReader } from "./manual-reader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { markdownToHtml, sanitizeRichHtml } from "@/lib/manual-content";
import type { Collaborator, Manual, ManualPage, PageComment, PageCommentKind, Visibility } from "@/lib/types";
import { formatDate, humanizeStatus } from "@/lib/utils";
import { RichManualEditor, type InlineCommentDraft } from "./rich-manual-editor";

type FlatPage = ManualPage & { depth: number };
type LifecycleAction = "submit-review" | "approve" | "request-changes" | "publish" | "archive";
type PageDropPosition = "before" | "inside" | "after";

export function governanceStepsForStatus(status: Manual["status"], reviewState?: string) {
  const changes = reviewState === "changes_requested";
  const steps = [
    changes ? { id: "changes_requested", label: "Changes requested" } : { id: "draft", label: "Draft" },
    { id: "in_review", label: "In review" },
    { id: "approved", label: "Approved" },
    { id: "published", label: "Published" }
  ];
  const activeId = changes ? "changes_requested" : status;
  const activeIndex = steps.findIndex((step) => step.id === activeId);
  return steps.map((step, index) => ({
    ...step,
    state: index < activeIndex ? "complete" : index === activeIndex ? "active" : "upcoming"
  }));
}

function flattenPages(pages: ManualPage[] = [], depth = 0): FlatPage[] {
  return pages.flatMap((page) => [{ ...page, depth }, ...flattenPages(page.children ?? [], depth + 1)]);
}

function hasUnpublishedChanges(pages: ManualPage[]) {
  return pages.some((page) => {
    const draftMarkdown = page.draftMarkdown ?? page.publishedMarkdown ?? "";
    const publishedMarkdown = page.publishedMarkdown ?? "";
    const draftHtml = page.draftContentHtml ?? page.publishedContentHtml ?? "";
    const publishedHtml = page.publishedContentHtml ?? "";
    return page.status !== "published" || draftMarkdown !== publishedMarkdown || draftHtml !== publishedHtml;
  });
}

function descendantsOf(pageId: string, pages: ManualPage[] = []) {
  const found = new Set<string>();

  function visit(items: ManualPage[]) {
    for (const item of items) {
      if (item.parentId === pageId || found.has(item.parentId ?? "")) {
        found.add(item.id);
      }
      visit(item.children ?? []);
    }
  }

  visit(pages);
  return found;
}

export function reorderPagesForDrop(pages: ManualPage[], draggedId: string, targetId: string, position: PageDropPosition) {
  if (draggedId === targetId) return null;
  const flat = flattenPages(pages);
  const dragged = flat.find((page) => page.id === draggedId);
  const target = flat.find((page) => page.id === targetId);
  if (!dragged || !target) return null;
  if (descendantsOf(draggedId, pages).has(targetId)) return null;

  const nextParentId = position === "inside" ? target.id : target.parentId ?? null;
  const groups = new Map<string, FlatPage[]>();
  for (const page of flat) {
    if (page.id === draggedId) continue;
    const parentKey = page.parentId ?? "";
    groups.set(parentKey, [...(groups.get(parentKey) ?? []), page]);
  }
  for (const [parentKey, siblings] of groups) {
    groups.set(parentKey, [...siblings].sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title)));
  }

  const targetKey = nextParentId ?? "";
  const nextSiblings = [...(groups.get(targetKey) ?? [])];
  const movedPage = { ...dragged, parentId: nextParentId };
  if (position === "inside") {
    nextSiblings.push(movedPage);
  } else {
    const targetIndex = nextSiblings.findIndex((page) => page.id === targetId);
    if (targetIndex < 0) return null;
    nextSiblings.splice(position === "before" ? targetIndex : targetIndex + 1, 0, movedPage);
  }
  groups.set(targetKey, nextSiblings);

  return Array.from(groups.entries()).flatMap(([parentKey, siblings]) => (
    siblings.map((page, index) => ({
      id: page.id,
      parentId: parentKey || null,
      sortOrder: index + 1
    }))
  ));
}

function editableMarkdown(page?: ManualPage | null) {
  return page?.draftMarkdown ?? page?.publishedMarkdown ?? "";
}

function editableRichHtml(page?: ManualPage | null) {
  const richHtml = page?.draftContentHtml ?? page?.publishedContentHtml;
  if (richHtml?.trim()) return sanitizeRichHtml(richHtml);
  const markdown = editableMarkdown(page);
  return markdown.trim() ? markdownToHtml(markdown) : "";
}

export function ManualEditor({ slug }: { slug: string }) {
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const client = useQueryClient();
  const [preview, setPreview] = useState(false);
  const [edits, setEdits] = useState<{ title?: string; html?: string; parent?: string }>({});
  const [draggedPageId, setDraggedPageId] = useState<string | null>(null);
  const [dropIntent, setDropIntent] = useState<{ targetId: string; position: PageDropPosition } | null>(null);
  const [reviewComment, setReviewComment] = useState("");
  const [commentBody, setCommentBody] = useState("");
  const [commentKind, setCommentKind] = useState<PageCommentKind>("comment");
  const [commentAnchor, setCommentAnchor] = useState("");
  const [commentAssigneeId, setCommentAssigneeId] = useState("");
  const [mentionUserIds, setMentionUserIds] = useState<string[]>([]);
  const [inlineCommentDraft, setInlineCommentDraft] = useState<InlineCommentDraft | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const manualQuery = useQuery({
    queryKey: ["manual", slug],
    staleTime: 0,
    queryFn: async () => (await api<{ data: Manual }>(`/manuals/${slug}`)).data,
    retry: false
  });

  const manual = manualQuery.data;
  const collaborators = useQuery({
    queryKey: ["manual-collaborators", manual?.id],
    queryFn: async () => (await api<{ data: Collaborator[] }>(`/manuals/${manual!.id}/collaborators`)).data,
    enabled: Boolean(manual?.access?.edit),
    retry: false
  });
  const flatPages = useMemo(() => flattenPages(manual?.tableOfContents ?? manual?.pages ?? []), [manual]);
  const selectedPage = selectedPageId === "new" ? null : flatPages.find(page => page.id === selectedPageId) ?? flatPages[0] ?? null;
  const initialHtml = useMemo(() => editableRichHtml(selectedPage), [selectedPage]);
  const editTitle = edits.title ?? selectedPage?.title ?? "";
  const editContentHtml = edits.html ?? initialHtml;
  const editParentId = edits.parent ?? selectedPage?.parentId ?? "";
  const dirty = editTitle !== (selectedPage?.title ?? "") || editContentHtml !== initialHtml || editParentId !== (selectedPage?.parentId ?? "");
  useUnsavedChanges(dirty);
  const access = manual?.access;
  const canEdit = access?.edit && manual?.status !== "archived";

  function selectPage(id: string) {
    if (busy || (dirty && !confirmDiscard())) return;
    setEdits({});
    setMessage("");
    setSelectedPageId(id);
  }
  const selectedPageComments = [...(selectedPage?.comments ?? [])].sort((a, b) => {
    if (a.status !== b.status) return a.status === "open" ? -1 : 1;
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
  const openCommentCount = selectedPageComments.filter((comment) => comment.status === "open").length;
  const pinnedComments = selectedPageComments.filter((comment) => comment.sectionAnchor);
  const blockedParentIds = selectedPage ? descendantsOf(selectedPage.id, manual?.tableOfContents ?? manual?.pages ?? []) : new Set<string>();
  const signals = manual?.knowledgeSignals;
  const hasDraftChanges = hasUnpublishedChanges(flatPages);
  const status = manual?.status === "published" && hasDraftChanges ? "draft" : manual?.status;
  const lifecycleActions = manual ? [
    canEdit && status === "draft" && flatPages.length ? { action: "submit-review", label: "Submit for review", icon: Send, variant: "primary" } : null,
    access?.review && status === "in_review" ? { action: "approve", label: "Approve", icon: CheckCircle2, variant: "primary" } : null,
    access?.review && status === "in_review" ? { action: "request-changes", label: "Request changes", icon: XCircle, variant: "secondary" } : null,
    access?.publish && status === "approved" ? { action: "publish", label: "Publish", icon: Upload, variant: "primary" } : null
  ].filter(Boolean) as Array<{ action: LifecycleAction; label: string; icon: typeof Send; variant: "primary" | "secondary" }> : [];

  useEffect(() => {
    function selectHash() {
      const page = flatPages.find(item => "#page-" + item.slug === window.location.hash);
      if (page && page.id !== selectedPageId) {
        setEdits({});
        setSelectedPageId(page.id);
      }
    }
    if (!selectedPageId) selectHash();
    window.addEventListener("hashchange", selectHash);
    return () => window.removeEventListener("hashchange", selectHash);
  }, [flatPages, selectedPageId]);

  useEffect(() => {
    setCommentAnchor("");
    setCommentBody("");
    setCommentAssigneeId("");
    setMentionUserIds([]);
    setInlineCommentDraft(null);
  }, [selectedPage?.id]);

  async function refresh(statusMessage?: string) {
    await manualQuery.refetch();
    for (const key of ["manuals", "reviews", "manual-reader", "search", "analytics"]) {
      void client.invalidateQueries({ queryKey: [key] });
    }
    if (statusMessage) setMessage(statusMessage);
  }

  async function run<T>(label: string, action: () => Promise<T>, done?: string) {
    if (dirty && label !== "save-page" && !label.includes("comment") && label !== "assign-page") {
      setMessage("Save your page before continuing.");
      return null;
    }
    setBusy(label);
    setMessage("");
    try {
      const result = await action();
      await refresh(done);
      return result;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Action failed.");
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function savePage(event: React.FormEvent) {
    event.preventDefault();
    if (!manual || !canEdit || !editTitle.trim() || busy) return;
    const result = await run("save-page", async () => (await api<{ data: ManualPage }>(
      selectedPage ? `/pages/${selectedPage.id}` : `/manuals/${manual.id}/pages`, {
        method: selectedPage ? "PATCH" : "POST",
        body: JSON.stringify({
          title: editTitle.trim(), contentHtml: sanitizeRichHtml(editContentHtml),
          markdown: null, parentId: editParentId || null,
          sortOrder: selectedPage?.sortOrder ?? flatPages.filter(p => (p.parentId ?? "") === editParentId).length + 1
        })
      })).data, "Draft saved.");
    if (result) {
      setSelectedPageId(result.id);
      setEdits({});
    }
  }

  async function deletePage() {
    if (!selectedPage || dirty) return;
    const ok = window.confirm(`Delete "${selectedPage.title}"? This changes the working draft.`);
    if (!ok) return;
    await run("delete-page", async () => api(`/pages/${selectedPage.id}`, { method: "DELETE" }), "Page deleted.");
    setSelectedPageId(null);
  }

  async function reorderPages(draggedId: string, targetId: string, position: PageDropPosition) {
    const pages = manual?.tableOfContents ?? manual?.pages ?? [];
    const reordered = reorderPagesForDrop(pages, draggedId, targetId, position);
    if (!reordered) return;

    await run("reorder-page", async () => api(`/pages/${draggedId}/reorder`, {
      method: "POST",
      body: JSON.stringify({ pages: reordered })
    }), position === "inside" ? "Page nested." : "Page order updated.");
  }

  function getDropPosition(event: React.DragEvent<HTMLElement>): PageDropPosition {
    const rect = event.currentTarget.getBoundingClientRect();
    const offset = event.clientY - rect.top;
    if (offset < rect.height * 0.28) return "before";
    if (offset > rect.height * 0.72) return "after";
    return "inside";
  }

  async function lifecycle(action: LifecycleAction) {
    if (!manual) return;
    const body = action === "publish" || action === "archive" ? undefined : JSON.stringify({
      comment: reviewComment.trim() || undefined,
      requestId: action === "submit-review" ? undefined : manual.reviews?.[0]?.id
    });
    if (action === "archive" && !window.confirm("Archive this manual and remove it from readers?")) return;
    const completed = await run(action, async () => api(`/manuals/${manual.id}/${action}`, {
      method: "POST",
      body
    }), lifecycleLabel(action));
    if (completed) setReviewComment("");
  }

  async function updateVisibility(visibility: Visibility) {
    if (!manual || visibility === manual.visibility) return;
    await run("visibility", async () => api(`/manuals/${manual.id}`, {
      method: "PATCH",
      body: JSON.stringify({ visibility })
    }), `Visibility changed to ${visibility}.`);
  }

  async function assignSelectedPage(assignedOwnerId: string) {
    if (!selectedPage) return;
    await run("assign-page", async () => api(`/pages/${selectedPage.id}/assignment`, {
      method: "PATCH",
      body: JSON.stringify({ assignedOwnerId: assignedOwnerId || null })
    }), assignedOwnerId ? "Page owner assigned." : "Page owner cleared.");
  }

  async function createPageComment(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedPage || !commentBody.trim()) return;
    await run("create-comment", async () => api(`/pages/${selectedPage.id}/comments`, {
      method: "POST",
      body: JSON.stringify({
        body: commentBody.trim(),
        kind: commentKind,
        sectionAnchor: commentAnchor.trim() || null,
        assignedToId: commentAssigneeId || null,
        mentionUserIds
      })
    }), commentKind === "change_request" ? "Change request added." : "Comment added.");
    setCommentBody("");
    setCommentAnchor("");
    setCommentAssigneeId("");
    setMentionUserIds([]);
    setCommentKind("comment");
  }

  async function createInlineComment(draft: InlineCommentDraft) {
    if (!selectedPage || !draft.body.trim()) return;
    await run("create-inline-comment", async () => api(`/pages/${selectedPage.id}/comments`, {
      method: "POST",
      body: JSON.stringify({
        body: draft.body.trim(),
        kind: draft.kind,
        sectionAnchor: draft.anchor,
        assignedToId: commentAssigneeId || null,
        mentionUserIds
      })
    }), draft.kind === "change_request" ? "Inline change request pinned." : "Inline comment pinned.");
    setInlineCommentDraft(null);
    setCommentAssigneeId("");
    setMentionUserIds([]);
  }

  async function updatePageComment(comment: PageComment, status: "open" | "resolved") {
    if (!selectedPage) return;
    await run(`comment-${comment.id}`, async () => api(`/pages/${selectedPage.id}/comments/${comment.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status })
    }), status === "resolved" ? "Comment resolved." : "Comment reopened.");
  }

  if (manualQuery.isLoading) {
    return <div className="rounded-lg border border-line bg-white p-8 text-sm text-slate-500">Loading manual editor...</div>;
  }

  if (manualQuery.isError || !manual) {
    return (
      <div className="rounded-lg border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700">
        Sign in, start the API, or check that you have access to this manual.
      </div>
    );
  }

  if (!access?.edit && !access?.review && !access?.publish) return <ManualReader slug={slug} />;
  const reviewing = !canEdit || preview;
  const hasParentOptions = flatPages.some(page => page.id !== selectedPage?.id && !blockedParentIds.has(page.id));
  const latestReview = manual.reviews?.[0];
  const previewPages = reviewing ? flatPages.map(page => ({
    ...page, children: [], publishedContentHtml: editableRichHtml(page), publishedMarkdown: null
  })) : [];

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 rounded-lg border border-line bg-white p-5 shadow-sm xl:flex-row xl:items-start xl:justify-between">
        <div>
          <div className="flex flex-wrap gap-2">
            {!canEdit ? <Badge value={manual.visibility} /> : null}
            {manual.publishedAt ? <span className="text-sm text-slate-600">Published v{manual.version}</span> : null}
          </div>
          <h1 className="text-2xl font-semibold text-slate-950">{manual.title}</h1>
          {manual.description ? <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-600">{manual.description}</p> : null}
          <div className="mt-3 flex flex-wrap gap-3 text-xs font-medium text-slate-500">
            <span>{manual.space?.name || "General"}</span>
            <span>Updated {formatDate(manual.updatedAt)}</span>
            <span>{flatPages.length} pages</span>
            {signals && flatPages.length ? <span>{signals.readingTimeMinutes} min read</span> : null}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {canEdit ? <label className="inline-flex h-10 items-center gap-2 rounded-md border border-line bg-white px-3 text-sm font-semibold text-slate-700">
            <span>Visibility</span>
            <select
              value={manual.visibility}
              onChange={(event) => updateVisibility(event.target.value as Visibility)}
              disabled={Boolean(busy) || dirty}
              className="bg-transparent text-slate-950 outline-none disabled:cursor-not-allowed disabled:opacity-60"
            >
              <option value="internal">Internal</option>
              <option value="public">Public</option>
              <option value="private">Private</option>
              <option value="restricted">Restricted</option>
            </select>
          </label> : null}
          {canEdit && flatPages.length ? <Button variant="secondary" disabled={dirty} onClick={() => setPreview(!preview)}>{preview ? "Back to editor" : "Preview"}</Button> : null}
          {lifecycleActions.map(({ action, label, icon: Icon, variant }) => (
            <Button key={action} variant={variant} onClick={() => lifecycle(action)} disabled={Boolean(busy) || dirty}>
              <Icon size={16} /> {label}
            </Button>
          ))}
          {manual.publishedAt && status !== "archived" ? <Link href={`/app/manuals/${manual.slug}/reader`} className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-line bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50">
            <ExternalLink size={16} /> View published
          </Link> : null}
        </div>
      </div>

      {status !== "archived" ? <GovernanceProgress status={status!} reviewState={manual.reviewState} /> : <Badge value="archived" />}
      {latestReview?.decision === "changes_requested" && latestReview.comment ? (
        <p className="whitespace-pre-wrap rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <strong>Reviewer’s note</strong> {latestReview.comment}
        </p>
      ) : null}
      {status === "in_review" && access.review ? <textarea value={reviewComment} onChange={e => setReviewComment(e.target.value)} aria-label="Review note" placeholder="Optional note for the author" className="w-full rounded-md border border-line p-3 text-sm" /> : null}

      {message ? <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-800">{message}</div> : null}

      {reviewing ? <ReaderLayout manual={{ ...manual, tableOfContents: previewPages }} preview /> :
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px] 2xl:grid-cols-[minmax(0,1fr)_400px]">
        <form onSubmit={savePage} className="min-w-0 rounded-lg border border-line bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-950">
              <Pencil size={17} /> {dirty ? "Unsaved changes" : selectedPage ? "Edit page" : "New page"}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={!dirty || !editTitle.trim() || Boolean(busy)}>
                {busy === "save-page" ? <Loader2 className="animate-spin" size={16} /> : <Pencil size={16} />} Save draft
              </Button>
              {selectedPage ? <Button type="button" variant="danger" onClick={deletePage} disabled={dirty || Boolean(busy)}>
                <Trash2 size={16} /> Delete
              </Button> : null}
            </div>
          </div>
          <fieldset disabled={Boolean(busy)} inert={Boolean(busy)} className="min-w-0 space-y-4 p-5">
              <div className={hasParentOptions ? "grid gap-3 md:grid-cols-[minmax(0,1fr)_240px]" : ""}>
                <label className="block">
                  <span className="text-sm font-medium text-slate-700">Page title</span>
                  <input
                    required
                    value={editTitle}
                    placeholder="Page title"
                    onChange={event => setEdits({ ...edits, title: event.target.value })}
                    className="mt-1 h-11 w-full rounded-md border border-line px-3 text-sm outline-none focus:border-slate-400"
                  />
                </label>
                {hasParentOptions ? <label className="block">
                  <span className="text-sm font-medium text-slate-700">Parent</span>
                  <select
                    value={editParentId}
                    onChange={event => setEdits({ ...edits, parent: event.target.value })}
                    className="mt-1 h-11 w-full rounded-md border border-line bg-white px-3 text-sm"
                  >
                    <option value="">Top-level page</option>
                    {flatPages.filter((page) => page.id !== selectedPage?.id && !blockedParentIds.has(page.id)).map((page) => (
                      <option key={page.id} value={page.id}>{"- ".repeat(page.depth)}{page.title}</option>
                    ))}
                  </select>
                </label> : null}
              </div>
              <div className="overflow-hidden rounded-lg border border-line bg-white">
                <div className="p-5">
                  <RichManualEditor
                    value={editContentHtml}
                    key={selectedPage?.id ?? "new"}
                    onChange={html => setEdits(current => ({ ...current, html }))}
                    placeholder="Write the manual page..."
                    mediaVisibility={manual.visibility}
                    pinnedComments={pinnedComments}
                    inlineCommentDraft={inlineCommentDraft}
                    onInlineCommentDraft={setInlineCommentDraft}
                    onCreateInlineComment={selectedPage ? createInlineComment : undefined}
                    onCancelInlineComment={() => setInlineCommentDraft(null)}
                  />
                </div>
              </div>
          </fieldset>
        </form>

        <aside className="space-y-3 xl:sticky xl:top-24 xl:max-h-[calc(100vh-7rem)] xl:overflow-y-auto xl:pr-1">
          <CollapsiblePanel title="Pages" icon={<FileText size={17} />} defaultOpen>
            <div className="space-y-1">
              {flatPages.length ? flatPages.map((page) => (
                <button
                  key={page.id}
                  type="button"
                  draggable={!dirty}
                  onDragStart={(event) => {
                    setDraggedPageId(page.id);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", page.id);
                  }}
                  onDragEnd={() => {
                    setDraggedPageId(null);
                    setDropIntent(null);
                  }}
                  onDragOver={(event) => {
                    const pages = manual?.tableOfContents ?? manual?.pages ?? [];
                    if (!draggedPageId || draggedPageId === page.id || descendantsOf(draggedPageId, pages).has(page.id)) return;
                    event.preventDefault();
                    const position = getDropPosition(event);
                    event.dataTransfer.dropEffect = "move";
                    setDropIntent({ targetId: page.id, position });
                  }}
                  onDragLeave={() => setDropIntent((intent) => intent?.targetId === page.id ? null : intent)}
                  onDrop={(event) => {
                    event.preventDefault();
                    const sourceId = event.dataTransfer.getData("text/plain") || draggedPageId;
                    const position = dropIntent?.targetId === page.id ? dropIntent.position : getDropPosition(event);
                    setDraggedPageId(null);
                    setDropIntent(null);
                    if (sourceId) void reorderPages(sourceId, page.id, position);
                  }}
                  onClick={() => selectPage(page.id)}
                  className={`relative flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-sm transition ${selectedPage?.id === page.id ? "bg-slate-950 text-white" : "text-slate-700 hover:bg-slate-100"} ${draggedPageId === page.id ? "opacity-45" : ""} ${dropIntent?.targetId === page.id && dropIntent.position === "inside" ? "ring-2 ring-emerald-300" : ""}`}
                  style={{ paddingLeft: `${12 + page.depth * 18}px` }}
                >
                  {dropIntent?.targetId === page.id && dropIntent.position === "before" ? <span className="absolute inset-x-2 top-0 h-0.5 rounded-full bg-emerald-400" /> : null}
                  {dropIntent?.targetId === page.id && dropIntent.position === "after" ? <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-emerald-400" /> : null}
                  <span className="flex min-w-0 items-center gap-2">
                    <GripVertical size={14} className="shrink-0 opacity-60" />
                    <span className="truncate">{page.title}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-xs opacity-70">
                    {page.comments?.some((comment) => comment.status === "open") ? <MessageSquarePlus size={12} /> : null}
                    {page.assignedOwner ? <UserRound size={12} /> : null}
                    {page.status}
                  </span>
                </button>
              )) : (
                <p className="rounded-md border border-dashed border-line p-4 text-sm text-slate-500">Create the first page to start drafting.</p>
              )}
            </div>
            {flatPages.length ? <Button type="button" variant="secondary" className="mt-3 w-full" onClick={() => selectPage("new")}><FilePlus2 size={16} /> Add page</Button> : null}
          </CollapsiblePanel>

          {selectedPage ? <CollapsiblePanel
            title="Page collaboration"
            icon={<MessageSquarePlus size={17} />}
            badge={selectedPage ? `${openCommentCount} open` : undefined}
          >
            {selectedPage ? (
              <div className="space-y-4">
                <label className="block">
                  <span className="flex items-center gap-2 text-sm font-medium text-slate-700"><UserRound size={15} />Assigned owner</span>
                  <select
                    value={selectedPage.assignedOwnerId ?? ""}
                    onChange={(event) => assignSelectedPage(event.target.value)}
                    disabled={busy === "assign-page" || collaborators.isLoading}
                    className="mt-1 h-10 w-full rounded-md border border-line bg-white px-3 text-sm"
                  >
                    <option value="">Unassigned</option>
                    {(collaborators.data ?? []).map((user) => <option key={user.id} value={user.id}>{user.name} / {user.role}</option>)}
                  </select>
                </label>

                <form onSubmit={createPageComment} className="space-y-3 rounded-md border border-line bg-slate-50 p-3">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <select value={commentKind} onChange={(event) => setCommentKind(event.target.value as PageCommentKind)} className="h-10 rounded-md border border-line bg-white px-3 text-sm">
                      <option value="comment">Comment</option>
                      <option value="reviewer_note">Reviewer note</option>
                      <option value="change_request">Change request</option>
                    </select>
                    <input value={commentAnchor} onChange={(event) => setCommentAnchor(event.target.value)} placeholder="Section anchor" className="h-10 rounded-md border border-line bg-white px-3 text-sm outline-none focus:border-slate-400" />
                  </div>
                  <select value={commentAssigneeId} onChange={(event) => setCommentAssigneeId(event.target.value)} className="h-10 w-full rounded-md border border-line bg-white px-3 text-sm">
                    <option value="">No action owner</option>
                    {(collaborators.data ?? []).map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
                  </select>
                  <select
                    multiple
                    value={mentionUserIds}
                    onChange={(event) => setMentionUserIds(Array.from(event.target.selectedOptions).map((option) => option.value))}
                    className="min-h-20 w-full rounded-md border border-line bg-white px-3 py-2 text-sm"
                  >
                    {(collaborators.data ?? []).map((user) => <option key={user.id} value={user.id}>@{user.name}</option>)}
                  </select>
                  <textarea value={commentBody} onChange={(event) => setCommentBody(event.target.value)} placeholder="Leave a note, mention teammates, or request a section change..." className="min-h-24 w-full rounded-md border border-line bg-white px-3 py-2 text-sm outline-none focus:border-slate-400" />
                  <Button type="submit" className="w-full" disabled={!commentBody.trim() || busy === "create-comment"}>
                    {busy === "create-comment" ? <Loader2 className="animate-spin" size={16} /> : <MessageSquarePlus size={16} />} Add note
                  </Button>
                </form>

                <div className="space-y-2">
                  {selectedPageComments.length ? selectedPageComments.map((comment) => (
                    <div key={comment.id} className={`rounded-md border p-3 ${comment.kind === "change_request" && comment.status === "open" ? "border-amber-200 bg-amber-50" : "border-line bg-white"}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full border border-line bg-slate-50 px-2 py-0.5 text-xs font-semibold capitalize text-slate-700">{humanizeStatus(comment.kind)}</span>
                          <span className="rounded-full border border-line bg-white px-2 py-0.5 text-xs font-semibold capitalize text-slate-600">{comment.status}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => updatePageComment(comment, comment.status === "open" ? "resolved" : "open")}
                          className="text-xs font-semibold text-emerald-700 hover:text-emerald-900"
                          disabled={busy === `comment-${comment.id}`}
                        >
                          {comment.status === "open" ? "Resolve" : "Reopen"}
                        </button>
                      </div>
                      <p className="mt-2 text-sm leading-6 text-slate-700">{comment.body}</p>
                      <div className="mt-2 space-y-1 text-xs text-slate-500">
                        <p>{comment.author?.name ?? "Unknown"} / {formatDate(comment.createdAt)}</p>
                        {comment.sectionAnchor ? <p>Section: {comment.sectionAnchor}</p> : null}
                        {comment.assignedTo ? <p>Owner: {comment.assignedTo.name}</p> : null}
                        {comment.mentions?.length ? <p>Mentions: {comment.mentions.map((mention) => `@${mention.user.name}`).join(", ")}</p> : null}
                      </div>
                    </div>
                  )) : (
                    <p className="rounded-md border border-dashed border-line p-4 text-sm text-slate-500">No page comments yet.</p>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-500">Select a page to add notes, mentions, and section-level change requests.</p>
            )}
          </CollapsiblePanel>

          : null}
          <CollapsiblePanel title="Ready for review" icon={<BookOpenCheck size={17} />}>
            {signals ? (
              <dl className="space-y-3 text-sm">
                <div>Open comments on this page · {openCommentCount}</div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-500">Words</dt>
                  <dd className="font-semibold text-slate-900">{signals.wordCount}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-500">Empty pages</dt>
                  <dd className="font-semibold text-slate-900">{signals.emptyPageCount}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-500">Review due</dt>
                  <dd className="font-semibold capitalize text-slate-900">{humanizeStatus(signals.reviewDueStatus)}</dd>
                </div>
              </dl>
            ) : (
              <p className="text-sm text-slate-500">Health signals appear after the manual is loaded from the API.</p>
            )}
          </CollapsiblePanel>

          <CollapsiblePanel title="Manual settings">
            <Button variant="danger" className="mb-3" disabled={Boolean(busy) || dirty} onClick={() => lifecycle("archive")}><Archive size={16} /> Archive</Button>
            <dl className="space-y-3 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Review</dt>
                <dd className="font-semibold text-slate-900">{manual.reviewState}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Published</dt>
                <dd className="font-semibold text-slate-900">{manual.publishedAt ? formatDate(manual.publishedAt) : "-"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Reviewed</dt>
                <dd className="font-semibold text-slate-900">{manual.lastReviewedAt ? formatDate(manual.lastReviewedAt) : "-"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Views</dt>
                <dd className="font-semibold text-slate-900">{manual.viewCount ?? 0}</dd>
              </div>
            </dl>
          </CollapsiblePanel>
        </aside>
      </div>}
    </div>
  );
}

function CollapsiblePanel({
  title,
  icon,
  badge,
  defaultOpen = false,
  children
}: {
  title: string;
  icon?: React.ReactNode;
  badge?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details className="group rounded-lg border border-line bg-white shadow-sm" open={defaultOpen}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-slate-950 [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 items-center gap-2">
          {icon}
          <span className="truncate">{title}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {badge ? <span className="rounded-full border border-line bg-slate-50 px-2 py-0.5 text-xs font-semibold text-slate-600">{badge}</span> : null}
          <span className="text-xs font-bold text-slate-400 transition group-open:rotate-90">&gt;</span>
        </span>
      </summary>
      <div className="border-t border-line p-4">
        {children}
      </div>
    </details>
  );
}

function GovernanceProgress({ status, reviewState }: { status: Manual["status"]; reviewState?: string }) {
  const steps = governanceStepsForStatus(status, reviewState);

  return (
    <section aria-label="Review workflow">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 md:gap-3">
        {steps.map((step, index) => (
          <div key={step.id} className="relative">
            {index > 0 ? <div className={`absolute -left-3 top-4 hidden h-0.5 w-3 md:block ${step.state === "upcoming" ? "bg-slate-200" : "bg-emerald-400"}`} /> : null}
            <div className={`flex items-center gap-3 rounded-md border px-3 py-2 ${step.state === "active" ? "border-emerald-300 bg-emerald-50 text-emerald-950" : step.state === "complete" ? "border-emerald-200 bg-white text-slate-900" : "border-line bg-slate-50 text-slate-500"}`}>
              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${step.state === "upcoming" ? "bg-white text-slate-400" : "bg-emerald-500 text-white"}`}>
                {step.state === "complete" ? <CheckCircle2 size={15} /> : index + 1}
              </span>
              <span className="min-w-0 text-sm font-semibold">{step.label}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function lifecycleLabel(action: LifecycleAction) {
  switch (action) {
    case "submit-review":
      return "Manual submitted for review.";
    case "approve":
      return "Manual approved.";
    case "request-changes":
      return "Changes requested.";
    case "publish":
      return "Manual published.";
    case "archive":
      return "Manual archived.";
  }
}
