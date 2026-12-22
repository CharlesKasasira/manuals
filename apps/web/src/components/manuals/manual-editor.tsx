"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Eye, ListTree, MessageSquare, Settings2, UserRound } from "lucide-react";
import Link from "next/link";
import { ReaderLayout } from "./reader-layout";
import { ManualReader } from "./manual-reader";
import { ManualDetails } from "./manual-details";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { hasContent, headingsFromRichHtml } from "@/lib/manual-content";
import type { Collaborator, Manual, ManualPage, PageComment, PageCommentKind } from "@/lib/types";
import { formatDate, humanizeStatus } from "@/lib/utils";
import { RichManualEditor, type InlineCommentDraft } from "./rich-manual-editor";
import { useDocumentDraft } from "./use-document-draft";

export function ManualEditor({ slug }: { slug: string }) {
  const query = useQuery({
    queryKey: ["manual", slug], staleTime: 0, retry: false, refetchOnWindowFocus: false,
    queryFn: async () => (await api<{ data: Manual }>(`/manuals/${slug}`)).data
  });
  if (query.isLoading) return <p>Loading manual…</p>;
  const manual = query.data;
  if (!manual) return <p role="alert">Could not open the manual. Check your access and try again.</p>;
  if (!manual.access?.edit && !manual.access?.review && !manual.access?.publish) return <ManualReader slug={slug} />;
  return <DocumentEditor key={manual.id} manual={manual} />;
}

function DocumentEditor({ manual }: { manual: Manual }) {
  const client = useQueryClient();
  const draft = useDocumentDraft(manual);
  const [preview, setPreview] = useState(manual.status === "in_review" || manual.status === "approved");
  const [settings, setSettings] = useState(false);
  const [discussion, setDiscussion] = useState(false);
  const [outline, setOutline] = useState(false);
  const [reviewComment, setReviewComment] = useState("");
  const [inline, setInline] = useState<InlineCommentDraft | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const { access, status } = manual;
  const editable = access?.edit && status !== "archived";
  const reading = preview || !editable;
  const blocked = busy || draft.dirty || uploading;
  const comments = manual.pages?.flatMap(row => row.comments ?? []) ?? [];
  const record = manual.pages?.[0];
  const latest = manual.reviews?.[0];
  const headings = useMemo(() => headingsFromRichHtml(draft.html), [draft.html]);
  const ready = hasContent(draft.html) && !!record;
  const previewBody: ManualPage = {
    id: manual.id, manualId: manual.id, slug: "__document", title: manual.title,
    status, sortOrder: 0, publishedContentHtml: draft.html
  };

  useEffect(() => {
    if (reading) return;
    const target = document.getElementById(window.location.hash.slice(1));
    if (target) target.scrollIntoView({ block: "center" });
    else if (!manual.pages?.length) document.querySelector<HTMLElement>(".manual-editor-surface")?.focus({ preventScroll: true });
  }, [reading, manual.id, manual.pages?.length]);

  function updated(data: Manual) {
    client.setQueryData(["manual", manual.slug], data);
    for (const key of ["manuals", "reviews", "manual-reader", "search", "analytics", "assets", "asset-usages"]) {
      void client.invalidateQueries({ queryKey: [key] });
    }
    setSettings(false);
  }

  async function workflow(action: "submit-review" | "approve" | "request-changes" | "publish" | "archive") {
    if (blocked) return;
    if (action === "archive" && !window.confirm("Archive this manual and remove it from readers?")) return;
    if (action === "publish" && !window.confirm(`Publish “${manual.title}” as version ${manual.publishedAt ? manual.version + 1 : 1} with ${manual.visibility} visibility?`)) return;
    setBusy(true);
    setMessage("");
    setSettings(false);
    try {
      const { data } = await api<{ data: Manual }>(`/manuals/${manual.id}/${action}`, {
        method: "POST", body: JSON.stringify({ comment: reviewComment.trim() || undefined, requestId: latest?.id })
      });
      updated(data);
      setPreview(data.status !== "draft");
      setReviewComment("");
      setMessage({ "submit-review": "Manual submitted for review.", approve: "Manual approved.", "request-changes": "Changes requested.", publish: "Manual published.", archive: "Manual archived." }[action]);
    } catch {
      setMessage("Could not complete this action. Check the latest version and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function comment(path: string, body: object, method = "POST") {
    if (blocked) return false;
    setBusy(true);
    try {
      await api(path, { method, body: JSON.stringify(body) });
      await client.invalidateQueries({ queryKey: ["manual", manual.slug] });
      setMessage("");
      return true;
    } catch {
      setMessage("Could not save the comment or assignment. Please try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1 basis-72">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <span>{manual.space?.name}</span><span>·</span><span className="capitalize">{manual.visibility}</span>
          <Badge className="capitalize" value={manual.reviewState === "changes_requested" ? "changes requested" : status} />
          {manual.publishedAt && status !== "archived" && <Link className="font-medium text-emerald-700 hover:underline" href={`/app/manuals/${manual.slug}/reader`}>View published v{manual.version}</Link>}
        </div>
        <h1 className="mt-1 break-words text-2xl font-semibold tracking-tight text-slate-950">
          {editable ? <button type="button" className="max-w-full break-words text-left tracking-tight hover:text-emerald-700" title="Rename manual" disabled={blocked} onClick={() => setSettings(true)}>{manual.title}</button> : manual.title}
        </h1>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {editable && <Button variant="ghost" className="px-2" title="Manual settings" aria-label="Manual settings" disabled={blocked} onClick={() => setSettings(true)}><Settings2 size={18} /></Button>}
        {editable && record && <Button variant="ghost" className="px-2" title="Comments" aria-label="Comments" aria-expanded={discussion} onClick={() => setDiscussion(!discussion)}>
          <MessageSquare size={17} />{comments.filter(c => c.status === "open").length || null}
        </Button>}
        {editable && <Button variant="secondary" className="px-3" disabled={blocked || (!reading && !draft.html)} onClick={() => setPreview(!preview)}>
          {reading ? "Edit" : <><Eye size={16} />Preview</>}
        </Button>}
        {editable && status === "draft" && ready && <Button className="px-3" disabled={blocked} onClick={() => workflow("submit-review")}>Submit for review</Button>}
        {access?.publish && status === "approved" && <Button disabled={blocked} onClick={() => workflow("publish")}>Publish</Button>}
      </div>
    </div>
    {settings && <ManualDetails manual={manual} onSaved={data => { updated(data); if (data.status === "draft") setPreview(false); }} onClose={() => setSettings(false)} onArchive={() => workflow("archive")} />}
    {latest?.decision === "changes_requested" && latest.comment && <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm"><strong>Reviewer’s note</strong> {latest.comment}</p>}
    {editable && status === "draft" && record && !ready && !draft.dirty &&
      <p className="text-sm text-slate-600">Add text or media below your headings to submit for review.</p>}
    {editable && !reading && (status === "in_review" || status === "approved") &&
      <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">Editing this manual will return it to draft and require another review.</p>}
    {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
    {status === "in_review" && access?.review && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-white p-3">
      <textarea className="min-w-0 flex-1 basis-72 rounded-md border border-line p-2 text-sm" value={reviewComment} onChange={e => setReviewComment(e.target.value)}
        rows={2} aria-label="Review note" placeholder="Explain any changes you'd like the author to make." />
      <Button disabled={blocked || !reviewComment.trim()} variant="secondary" onClick={() => workflow("request-changes")}>Request changes</Button>
      <Button disabled={blocked} onClick={() => workflow("approve")}>Approve</Button>
    </div>}
    {discussion && record && <Discussion manual={manual} record={record} comments={comments} blocked={blocked} comment={comment} />}
    {reading ? <ReaderLayout manual={{ ...manual, tableOfContents: [previewBody] }} preview /> :
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_16rem] lg:gap-6">
        <aside className="min-w-0 space-y-4 lg:sticky lg:top-24 lg:col-start-2 lg:row-start-1">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <div role="status" className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
              {draft.error ? <span className="text-rose-700">{draft.error}</span> : uploading ? "Uploading…" : draft.saving ? "Saving…" :
                draft.dirty ? "Unsaved changes" : record ? <><Check className="text-emerald-700" size={16} />Saved</> : "Autosave on"}
            </div>
            {draft.dirty && <button className="font-medium text-emerald-700" disabled={draft.saving} onClick={draft.save}>{draft.error ? "Retry" : "Save now"}</button>}
            <button className="flex items-center gap-1 lg:hidden" onClick={() => setOutline(!outline)} aria-expanded={outline}>Outline <ChevronDown size={14} /></button>
          </div>
          <div className={`${outline ? "block" : "hidden"} max-h-[60vh] overflow-auto rounded-lg border border-line bg-white p-4 lg:block`}>
            <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold"><ListTree size={17} />Outline</h2>
            {headings.length ? headings.map((h, i) => <button key={i} style={{ paddingLeft: Math.max(0, h.level - 2) * 12 }}
              className="block w-full break-words py-1.5 text-left text-sm text-slate-600 hover:text-emerald-700"
              onClick={() => {
                setOutline(false);
                requestAnimationFrame(() => document.querySelectorAll(".manual-editor-surface :is(h1,h2,h3,h4)")[i]?.scrollIntoView({ block: "center" }));
              }}>{h.title}</button>) : <p className="text-sm leading-6 text-slate-500">Add headings as you write to build your outline.</p>}
          </div>
        </aside>
        <div className="min-w-0 lg:col-start-1 lg:row-start-1" inert={busy}>
          <RichManualEditor value={draft.html} onChange={html => { draft.change(html); setMessage(""); }} onUploading={setUploading}
            placeholder="Start writing your manual, or type / to insert a block…"
            pinnedComments={comments.filter(c => c.sectionAnchor && c.status === "open")}
            inlineCommentDraft={inline} onInlineCommentDraft={record ? setInline : undefined}
            onCancelInlineComment={() => setInline(null)} inlineBusy={blocked}
            onCreateInlineComment={async note => {
              if (record && await comment(`/pages/${record.id}/comments`, { body: note.body, kind: note.kind, sectionAnchor: note.anchor })) setInline(null);
            }} />
        </div>
      </div>}
  </div>;
}

function Discussion({ manual, record, comments, blocked, comment }: {
  manual: Manual;
  record: ManualPage;
  comments: PageComment[];
  blocked: boolean;
  comment: (path: string, body: object, method?: string) => Promise<boolean>;
}) {
  const collaborators = useQuery({
    queryKey: ["manual-collaborators", manual.id],
    queryFn: async () => (await api<{ data: Collaborator[] }>(`/manuals/${manual.id}/collaborators`)).data
  });
  const [body, setBody] = useState("");
  const [kind, setKind] = useState<PageCommentKind>("comment");
  const users = collaborators.data?.map(user => <option key={user.id} value={user.id}>{user.name}</option>);
  return <section className="grid gap-5 rounded-lg border border-line bg-white p-4 text-sm md:grid-cols-2">
    <form className="space-y-3" onSubmit={async e => {
      e.preventDefault();
      const form = e.currentTarget;
      const data = new FormData(form);
      if (await comment(`/pages/${record.id}/comments`, { body, kind, assignedToId: data.get("owner") || null, mentionUserIds: data.getAll("mentions") })) {
        setBody(""); setKind("comment"); form.reset();
      }
    }}>
      <h2 className="flex items-center gap-2 font-semibold"><MessageSquare size={16} />Comments</h2>
      <textarea className="w-full rounded-md border border-line p-3" value={body} onChange={e => setBody(e.target.value)} placeholder="Leave a note…" />
      <details className="space-y-2">
        <summary className="cursor-pointer text-slate-500">Assign, mention or request changes</summary>
        <select aria-label="Note type" className="w-full rounded-md border p-2" value={kind} onChange={e => setKind(e.target.value as PageCommentKind)}>
          <option value="comment">Comment</option><option value="reviewer_note">Reviewer note</option><option value="change_request">Change request</option>
        </select>
        <select name="owner" aria-label="Action owner" className="w-full rounded-md border p-2"><option value="">No action owner</option>{users}</select>
        <label className="block">Mention teammates<select className="block w-full rounded-md border p-2" name="mentions" multiple>{users}</select></label>
        <label className="flex items-center gap-2"><UserRound size={15} />Assigned writer
          <select className="min-w-0 flex-1 rounded-md border p-2" disabled={blocked} value={record.assignedOwnerId ?? ""}
            onChange={e => comment(`/pages/${record.id}/assignment`, { assignedOwnerId: e.target.value || null }, "PATCH")}>
            <option value="">Unassigned</option>{users}
          </select>
        </label>
      </details>
      <Button disabled={blocked || !body.trim()}>Add note</Button>
    </form>
    <div className="max-h-72 space-y-3 overflow-auto">
      {!comments.length && <p className="text-slate-500">No comments yet.</p>}
      {comments.map(c => <div key={c.id} className="rounded-md border border-line p-3">
        <div className="flex flex-wrap justify-between gap-2 text-xs text-slate-500">
          {c.author?.name} · {formatDate(c.createdAt)} · {humanizeStatus(c.kind)} · {c.status}
          <button disabled={blocked} className="font-medium text-emerald-700" onClick={() => comment(`/pages/${c.pageId}/comments/${c.id}`, {
            status: c.status === "open" ? "resolved" : "open"
          }, "PATCH")}>{c.status === "open" ? "Resolve" : "Reopen"}</button>
        </div>
        <p className="mt-2 whitespace-pre-wrap break-words">{c.body}</p>
        {c.assignedTo && <p className="mt-1 text-xs">Assigned to {c.assignedTo.name}</p>}
        {c.mentions?.map(m => <span key={m.user.id} className="mr-1 text-xs">@{m.user.name}</span>)}
      </div>)}
    </div>
  </section>;
}
