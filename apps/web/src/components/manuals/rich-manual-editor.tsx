"use client";

import type React from "react";
import { useEffect, useRef, useState } from "react";
import { Bold, ChevronDown, FolderOpen, Heading1, Heading2, Image as ImageIcon, Italic, List, ListOrdered, Loader2, MessageSquarePlus, Pilcrow, Quote, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { API_URL, api } from "@/lib/api";
import { highlightCode, htmlToText, sanitizeRichHtml, videoEmbedUrl } from "@/lib/manual-content";
import type { PageComment, PageCommentKind, Asset } from "@/lib/types";

type SlashCommandId = "procedure" | "warning" | "table" | "code" | "diagram" | "tabs" | "image" | "video";
export type InlineCommentDraft = { anchor: string; quote: string; body: string; kind: PageCommentKind };

type SlashCommand = {
  id: SlashCommandId;
  label: string;
  hint: string;
  keywords: string[];
};

const slashCommands: SlashCommand[] = [
  { id: "procedure", label: "Procedure", hint: "Purpose, steps, and verification", keywords: ["runbook", "steps", "process"] },
  { id: "warning", label: "Callout Block", hint: "Risk, note, exception, or prerequisite", keywords: ["alert", "callout", "caution", "warning"] },
  { id: "table", label: "Insert Table", hint: "Structured comparison or requirements grid", keywords: ["grid", "matrix", "table"] },
  { id: "code", label: "Code Block", hint: "Highlighted code snippet", keywords: ["snippet", "playground", "code"] },
  { id: "diagram", label: "Mermaid diagram", hint: "Flowchart, sequence, or architecture map", keywords: ["mermaid", "flowchart", "sequence", "architecture"] },
  { id: "tabs", label: "Code tabs", hint: "Switcher for alternate commands or languages", keywords: ["switcher", "playground", "languages"] },
  { id: "image", label: "Add Image", hint: "Upload and crop an image", keywords: ["photo", "diagram", "screenshot", "image"] },
  { id: "video", label: "Video", hint: "Embed YouTube, Vimeo, or uploaded video", keywords: ["embed", "media"] }
];

export function slashCommandsForQuery(query: string) {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return slashCommands;
  return slashCommands.filter((command) => (
    command.label.toLowerCase().includes(normalized) ||
    command.id.includes(normalized) ||
    command.keywords.some((keyword) => keyword.includes(normalized))
  ));
}

export function clipboardImageFiles(clipboardData: DataTransfer) {
  const images: File[] = [];
  const seen = new Set<string>();

  function add(file: File | null) {
    if (!file?.type.startsWith("image/")) return;
    const key = `${file.name}:${file.type}:${file.size}:${file.lastModified}`;
    if (seen.has(key)) return;
    seen.add(key);
    images.push(file);
  }

  Array.from(clipboardData.files).forEach(add);
  Array.from(clipboardData.items)
    .filter((item) => item.kind === "file")
    .forEach((item) => add(item.getAsFile()));

  return images;
}

export function RichManualEditor({
  value,
  onChange,
  placeholder,
  onUploading, inlineBusy,
  compact = false,
  pinnedComments = [],
  inlineCommentDraft,
  onInlineCommentDraft,
  onCreateInlineComment,
  onCancelInlineComment
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  onUploading?: (value: boolean) => void;
  inlineBusy?: boolean;
  compact?: boolean;
  pinnedComments?: PageComment[];
  inlineCommentDraft?: InlineCommentDraft | null;
  onInlineCommentDraft?: (draft: InlineCommentDraft) => void;
  onCreateInlineComment?: (draft: InlineCommentDraft) => void | Promise<void>;
  onCancelInlineComment?: () => void;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [library, setLibrary] = useState<Asset[] | null>(null);
  const [filter, setFilter] = useState("");
  useEffect(() => { onUploading?.(uploadingMedia); }, [onUploading, uploadingMedia]);

  async function openLibrary() {
    setFilter("");
    setMediaError("");
    try {
      const result = await api<{ data: Asset[] }>("/assets?reusable=true");
      setLibrary(result.data.filter(file => file.kind === "image" && file.scanStatus !== "flagged"));
    } catch {
      setMediaError("Could not load images. Try again.");
    }
  }
  const [selectedMediaElement, setSelectedMediaElement] = useState<HTMLImageElement | HTMLVideoElement | null>(null);
  const [mediaWidth, setMediaWidth] = useState(100);
  const [imageDraft, setImageDraft] = useState<{ file: File; url: string; zoom: number; x: number; y: number; ratio: string } | null>(null);
  const [codeDraft, setCodeDraft] = useState<{ open: boolean; language: string; code: string }>({ open: false, language: "typescript", code: "" });
  const [videoDraft, setVideoDraft] = useState<{ open: boolean; url: string }>({ open: false, url: "" });
  const [mediaError, setMediaError] = useState("");
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [selectionAction, setSelectionAction] = useState<{ top: number; left: number; quote: string } | null>(null);
  const selectionRangeRef = useRef<Range | null>(null);
  const visibleSlashCommands = slashCommandsForQuery(slashQuery ?? "");

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || document.activeElement === editor) return;
    const safeValue = sanitizeRichHtml(value);
    if (editor.innerHTML !== safeValue) editor.innerHTML = safeValue;
  }, [value]);

  useEffect(() => {
    return () => {
      if (imageDraft) URL.revokeObjectURL(imageDraft.url);
    };
  }, [imageDraft]);

  function sync() {
    const html = sanitizeRichHtml(editorRef.current?.innerHTML ?? "");
    if (html !== value) onChange(html);
  }

  function command(name: string, commandValue?: string) {
    editorRef.current?.focus();
    document.execCommand(name, false, commandValue);
    sync();
  }

  function insertHtml(html: string) {
    editorRef.current?.focus();
    document.execCommand("insertHTML", false, sanitizeRichHtml(html));
    sync();
  }

  function updateSelectionAction() {
    if (compact || !onInlineCommentDraft) return;
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount || selection.isCollapsed) {
      setSelectionAction(null);
      selectionRangeRef.current = null;
      return;
    }
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) {
      setSelectionAction(null);
      selectionRangeRef.current = null;
      return;
    }
    const quote = selection.toString().trim().replace(/\s+/g, " ");
    if (!quote) {
      setSelectionAction(null);
      selectionRangeRef.current = null;
      return;
    }
    const rect = range.getBoundingClientRect();
    const host = editor.getBoundingClientRect();
    selectionRangeRef.current = range.cloneRange();
    setSelectionAction({
      quote: quote.slice(0, 180),
      left: editor.offsetLeft + Math.min(Math.max(rect.left - host.left + rect.width / 2, 24), host.width - 24),
      top: editor.offsetTop + Math.max(rect.top - host.top - 44, 8)
    });
  }

  function startInlineComment() {
    const editor = editorRef.current;
    const range = selectionRangeRef.current;
    if (!editor || !range || !onInlineCommentDraft) return;

    const anchor = `pin-${Date.now().toString(36)}`;
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const quote = range.toString().trim().replace(/\s+/g, " ");
    document.execCommand(
      "insertHTML",
      false,
      `<span class="manual-inline-comment-anchor" data-comment-anchor="${anchor}">${escapeEditorText(range.toString())}</span>`
    );
    sync();
    setSelectionAction(null);
    selectionRangeRef.current = null;
    onInlineCommentDraft({ anchor, quote: quote.slice(0, 180), body: "", kind: "comment" });
    window.setTimeout(() => document.getElementById("inline-comment-body")?.focus(), 0);
  }

  function getSlashQuery() {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount) return null;
    const node = selection.anchorNode;
    if (!node || !editor.contains(node) || node.nodeType !== Node.TEXT_NODE) return null;
    const text = node.textContent ?? "";
    const offset = selection.anchorOffset;
    const beforeCursor = text.slice(0, offset);
    const match = /(?:^|\s)\/([a-z]*)$/i.exec(beforeCursor);
    return match ? match[1] : null;
  }

  function removeSlashQuery() {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount) return;
    const node = selection.anchorNode;
    if (!node || !editor.contains(node) || node.nodeType !== Node.TEXT_NODE) return;
    const text = node.textContent ?? "";
    const offset = selection.anchorOffset;
    const beforeCursor = text.slice(0, offset);
    const match = /(?:^|\s)\/([a-z]*)$/i.exec(beforeCursor);
    if (!match || match.index === undefined) return;

    const slashStart = beforeCursor.lastIndexOf("/");
    node.textContent = `${text.slice(0, slashStart)}${text.slice(offset)}`;
    const range = document.createRange();
    range.setStart(node, slashStart);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function updateSlashMenu() {
    const query = getSlashQuery();
    setSlashQuery(query);
    setSlashIndex(0);
  }

  function applySlashCommand(command: SlashCommand) {
    if (slashQuery !== null) removeSlashQuery();
    sync();
    setSlashQuery(null);

    switch (command.id) {
      case "procedure":
        insertHtml(procedureBlock());
        return;
      case "warning":
        insertHtml(calloutBlock("warning"));
        return;
      case "table":
        insertHtml(tableBlock());
        return;
      case "code":
        setCodeDraft((draft) => ({ ...draft, open: true }));
        return;
      case "diagram":
        setCodeDraft({ open: true, language: "mermaid", code: "flowchart TD\n  Start[Start] --> Decision{Decision}\n  Decision -->|Yes| Done[Done]\n  Decision -->|No| Start" });
        return;
      case "tabs":
        insertHtml(codeTabsBlock());
        return;
      case "image":
        imageInputRef.current?.click();
        return;
      case "video":
        setVideoDraft({ open: true, url: "" });
        return;
    }
  }

  function handleKeyUp(event: React.KeyboardEvent<HTMLDivElement>) {
    if (["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)) return;
    updateSlashMenu();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (slashQuery === null) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setSlashQuery(null);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSlashIndex((index) => Math.min(index + 1, Math.max(visibleSlashCommands.length - 1, 0)));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setSlashIndex((index) => Math.max(index - 1, 0));
      return;
    }
    if (event.key === "Enter" && visibleSlashCommands[slashIndex]) {
      event.preventDefault();
      applySlashCommand(visibleSlashCommands[slashIndex]);
    }
  }

  async function uploadMediaFile(file: File) {
    setMediaError("");
    const formData = new FormData();
    formData.append("file", file);
    const uploaded = await api<{ data: { id: string; fileName: string; mimeType?: string | null } }>("/assets?visibility=private", {
      method: "POST",
      body: formData
    });
    return {
      ...uploaded.data,
      url: `${API_URL}/assets/${uploaded.data.id}/download`
    };
  }

  async function insertUploadedImage(file: File) {
    const asset = await uploadMediaFile(file);
    insertHtml(`<img src="${asset.url}" alt="${escapeEditorText(asset.fileName)}" width="100%" loading="lazy">`);
  }

  function handleImageSelection(file?: File | null) {
    if (!file || !file.type.startsWith("image/")) return;
    if (imageDraft) URL.revokeObjectURL(imageDraft.url);
    setImageDraft({ file, url: URL.createObjectURL(file), zoom: 1, x: 50, y: 50, ratio: "16:9" });
  }

  async function handleVideoSelection(file?: File | null) {
    if (!file || !file.type.startsWith("video/")) return;
    setUploadingMedia(true);
    try {
      const asset = await uploadMediaFile(file);
      insertHtml(`<video controls src="${asset.url}" width="100%"></video>`);
      setVideoDraft({ open: false, url: "" });
    } finally {
      setUploadingMedia(false);
      if (videoInputRef.current) videoInputRef.current.value = "";
    }
  }

  async function cropAndInsertImage() {
    if (!imageDraft) return;
    setUploadingMedia(true);
    try {
      const cropped = await cropImageFile(imageDraft);
      await insertUploadedImage(cropped);
      URL.revokeObjectURL(imageDraft.url);
      setImageDraft(null);
    } catch {
      setMediaError("Image upload failed. Try a smaller image or check the API connection.");
    } finally {
      setUploadingMedia(false);
    }
  }

  function insertCodeBlock() {
    const language = codeDraft.language.trim() || "text";
    const highlighted = highlightCode(language, codeDraft.code);
    insertHtml(`<pre data-language="${escapeEditorText(language)}"><code class="language-${escapeEditorText(language)}">${highlighted}</code></pre>`);
    setCodeDraft({ open: false, language: "typescript", code: "" });
  }

  function insertVideoEmbed() {
    const src = videoEmbedUrl(videoDraft.url);
    if (!src) return;
    if (/\.(mp4|webm|ogg)$/i.test(src)) {
      insertHtml(`<video controls src="${src}" width="100%"></video>`);
    } else {
      insertHtml(`<iframe src="${src}" loading="lazy" allowfullscreen></iframe>`);
    }
    setVideoDraft({ open: false, url: "" });
  }

  async function uploadDataUrlImages(html: string) {
    if (!/<img\b[^>]+\bsrc\s*=\s*["']data:image\//i.test(html)) return html;
    const documentFragment = new DOMParser().parseFromString(html, "text/html");
    const images = Array.from(documentFragment.body.querySelectorAll<HTMLImageElement>('img[src^="data:image/"]'));

    for (const image of images) {
      const dataUrl = image.getAttribute("src");
      if (!dataUrl) continue;
      const file = await fileFromDataUrl(dataUrl, image.getAttribute("alt") || "pasted-image");
      const asset = await uploadMediaFile(file);
      image.setAttribute("src", asset.url);
      image.setAttribute("alt", image.getAttribute("alt") || asset.fileName);
      image.setAttribute("width", image.getAttribute("width") || "100%");
      image.setAttribute("loading", "lazy");
    }

    return documentFragment.body.innerHTML;
  }

  async function handlePaste(event: React.ClipboardEvent<HTMLDivElement>) {
    event.preventDefault();
    setMediaError("");

    const images = clipboardImageFiles(event.clipboardData);
    if (images.length) {
      setUploadingMedia(true);
      try {
        for (const image of images) {
          await insertUploadedImage(image);
        }
      } catch {
        setMediaError("Pasted image upload failed. Try a smaller image or check the API connection.");
      } finally {
        setUploadingMedia(false);
      }
      return;
    }

    try {
      const html = event.clipboardData.getData("text/html");
      const text = event.clipboardData.getData("text/plain");
      if (html) {
        setUploadingMedia(/<img\b[^>]+\bsrc\s*=\s*["']data:image\//i.test(html));
        insertHtml(await uploadDataUrlImages(html));
        return;
      }
      insertHtml(text.split(/\n{2,}/).map((part) => `<p>${escapeEditorText(part).replace(/\n/g, "<br>")}</p>`).join(""));
    } catch {
      setMediaError("Pasted content could not be inserted.");
    } finally {
      setUploadingMedia(false);
    }
  }

  function handleEditorClick(event: React.MouseEvent<HTMLDivElement>) {
    setSlashQuery(null);
    updateSelectionAction();
    const target = event.target;
    if (target instanceof HTMLImageElement || target instanceof HTMLVideoElement) {
      setSelectedMediaElement(target);
      setMediaWidth(Number.parseInt(target.getAttribute("width") || "100", 10));
      return;
    }
    setSelectedMediaElement(null);
  }

  function resizeSelectedMedia(width: number) {
    if (!selectedMediaElement) return;
    selectedMediaElement.setAttribute("width", `${width}%`);
    setMediaWidth(width);
    sync();
  }

  const wordCount = htmlToText(value).split(/\s+/).filter(Boolean).length;

  return (
    <div className="relative rounded-md border border-line bg-white shadow-sm">
      <div className="sticky top-16 z-10 flex flex-wrap items-center gap-0.5 rounded-t-md border-b border-line bg-slate-50 p-2 sm:gap-1">
        <EditorTool label="Paragraph" onClick={() => command("formatBlock", "p")}><Pilcrow size={15} /></EditorTool>
        <EditorTool label="Heading 1" onClick={() => command("formatBlock", "h2")}><Heading1 size={15} /></EditorTool>
        <EditorTool label="Heading 2" onClick={() => command("formatBlock", "h3")}><Heading2 size={15} /></EditorTool>
        <span className="mx-1 h-6 w-px bg-slate-200" />
        <EditorTool label="Bold" onClick={() => command("bold")}><Bold size={15} /></EditorTool>
        <EditorTool label="Italic" onClick={() => command("italic")}><Italic size={15} /></EditorTool>
        <EditorTool label="Quote" onClick={() => command("formatBlock", "blockquote")}><Quote size={15} /></EditorTool>
        <span className="mx-1 h-6 w-px bg-slate-200" />
        <EditorTool label="Bulleted list" onClick={() => command("insertUnorderedList")}><List size={15} /></EditorTool>
        <EditorTool label="Numbered list" onClick={() => command("insertOrderedList")}><ListOrdered size={15} /></EditorTool>
        {!compact && <>
          <EditorTool label="Upload image" onClick={() => imageInputRef.current?.click()}><ImageIcon size={16} /></EditorTool>
          <details className="relative" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}
            onKeyDown={e => { if (e.key === "Escape") e.currentTarget.open = false; }}>
            <summary className="flex h-8 cursor-pointer list-none items-center gap-1 rounded px-2 text-sm font-medium hover:bg-white">Insert <ChevronDown size={14} /></summary>
            <div className="absolute right-0 z-20 mt-1 grid max-h-[55vh] w-48 overflow-auto rounded-lg border border-line bg-white p-1 shadow-lg max-sm:fixed max-sm:inset-x-5 max-sm:top-48 max-sm:w-auto"
              onClick={e => { e.currentTarget.closest("details")!.open = false; }}>
              <button type="button" className="flex items-center gap-2 rounded p-2 text-left text-sm font-medium text-emerald-700 hover:bg-emerald-50" onClick={openLibrary}>
                <FolderOpen size={15} />Image from Files
              </button>
              {slashCommands.map(item => <button key={item.id} type="button" className="rounded p-2 text-left text-sm hover:bg-slate-100" onClick={() => applySlashCommand(item)}>{item.label}</button>)}
            </div>
          </details>
        </>}
        {!compact ? <span className="ml-auto px-2 text-xs font-medium text-slate-500">{uploadingMedia ? "Uploading..." : `${wordCount} words`}</span> : null}
      </div>
      {library && <EditorDialog title="Image from Files" onCancel={() => setLibrary(null)}>
        <input type="search" aria-label="Search images" placeholder="Search images…" className="mb-3 w-full rounded border border-line p-2 text-sm" value={filter} onChange={e => setFilter(e.target.value)} />
        <div className="grid max-h-[50vh] grid-cols-2 gap-3 overflow-auto sm:grid-cols-3">
          {library.filter(file => file.fileName.toLowerCase().includes(filter.toLowerCase())).map(file => {
            const url = `${API_URL}/assets/${file.id}/download`;
            return <button type="button" className="min-w-0 rounded-md border border-line p-2 text-left text-sm hover:border-emerald-600" key={file.id}
              onClick={() => {
                insertHtml(`<img src="${url}" alt="${escapeEditorText(file.fileName)}" width="100%" loading="lazy">`);
                setLibrary(null);
              }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} loading="lazy" alt="" className="mb-2 h-24 w-full object-contain" />
              <span className="block truncate">{file.fileName}</span>
            </button>;
          })}
          {!library.some(file => file.fileName.toLowerCase().includes(filter.toLowerCase())) && <p className="col-span-full text-sm">No matching images.</p>}
        </div>
      </EditorDialog>}
      {mediaError ? <div className="border-b border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{mediaError}</div> : null}
      <input ref={imageInputRef} type="file" accept="image/*" className="hidden" onChange={(event) => handleImageSelection(event.target.files?.[0])} />
      <input ref={videoInputRef} type="file" accept="video/*" className="hidden" onChange={(event) => handleVideoSelection(event.target.files?.[0])} />
      {!compact && selectedMediaElement ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-3 py-2 text-xs font-medium text-slate-600">
          <span>Media width</span>
          <input
            type="range"
            min={30}
            max={100}
            step={5}
            value={mediaWidth}
            onChange={(event) => resizeSelectedMedia(Number(event.target.value))}
            className="w-44"
          />
          <span>{mediaWidth}%</span>
        </div>
      ) : null}
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Manual content"
        data-placeholder={placeholder}
        onInput={sync}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onMouseUp={updateSelectionAction}
        onPaste={handlePaste}
        onClick={handleEditorClick}
        className={`manual-editor-surface manual-content relative break-words px-5 py-6 text-base leading-7 sm:px-10 sm:py-8 outline-none focus:bg-white ${compact ? "min-h-[130px]" : "min-h-[520px]"}`}
      />
      {selectionAction ? (
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={startInlineComment}
          className="absolute z-30 inline-flex h-9 items-center gap-2 rounded-md bg-slate-950 px-3 text-xs font-semibold text-white shadow-lg transition-all duration-200 ease-in-out hover:scale-[1.02] hover:bg-emerald-700"
          style={{ left: selectionAction.left, top: selectionAction.top, transform: "translateX(-50%)" }}
          title={selectionAction.quote}
        >
          <MessageSquarePlus size={14} /> Comment
        </button>
      ) : null}
      {!compact && pinnedComments.length ? (
        <div className="border-t border-line bg-slate-50 px-4 py-3">
          <div className="flex flex-wrap gap-2">
            {pinnedComments.slice(0, 4).map((comment) => (
              <button
                key={comment.id}
                type="button"
                onClick={() => {
                  const anchor = editorRef.current?.querySelector<HTMLElement>(`[data-comment-anchor="${comment.sectionAnchor}"]`);
                  anchor?.scrollIntoView({ behavior: "smooth", block: "center" });
                }}
                className="inline-flex max-w-full items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900 transition-all duration-200 ease-in-out hover:border-amber-300 hover:bg-amber-100"
              >
                <MessageSquarePlus size={12} />
                <span className="truncate">{comment.sectionAnchor}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {inlineCommentDraft ? (
        <div className="border-t border-line bg-white p-4">
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-amber-950">Pinned inline comment</p>
                <p className="mt-1 max-w-2xl text-xs leading-5 text-amber-800">&quot;{inlineCommentDraft.quote}&quot;</p>
              </div>
              <select
                value={inlineCommentDraft.kind}
                onChange={(event) => onInlineCommentDraft?.({ ...inlineCommentDraft, kind: event.target.value as PageCommentKind })}
                className="h-9 rounded-md border border-amber-200 bg-white px-2 text-xs font-semibold text-amber-950"
              >
                <option value="comment">Comment</option>
                <option value="reviewer_note">Reviewer note</option>
                <option value="change_request">Change request</option>
              </select>
            </div>
            <textarea
              id="inline-comment-body"
              value={inlineCommentDraft.body}
              onChange={(event) => onInlineCommentDraft?.({ ...inlineCommentDraft, body: event.target.value })}
              placeholder="Write a pinned note..."
              className="mt-3 min-h-20 w-full rounded-md border border-amber-200 bg-white px-3 py-2 text-sm outline-none focus:border-amber-400"
            />
            <div className="mt-3 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={onCancelInlineComment}>Cancel</Button>
              <Button type="button" onClick={() => onCreateInlineComment?.(inlineCommentDraft)} disabled={inlineBusy || !inlineCommentDraft.body.trim()}>Pin comment</Button>
            </div>
          </div>
        </div>
      ) : null}
      {slashQuery !== null && visibleSlashCommands.length ? (
        <div className="absolute left-3 top-14 z-20 w-[min(22rem,calc(100%-1.5rem))] overflow-hidden rounded-lg border border-line bg-white shadow-xl">
          <div className="border-b border-line px-3 py-2 text-xs font-semibold text-slate-500">Insert block</div>
          <div className="max-h-72 overflow-y-auto p-1">
            {visibleSlashCommands.map((command, index) => (
              <button
                key={command.id}
                type="button"
                onMouseDown={(event) => {
                  event.preventDefault();
                  applySlashCommand(command);
                }}
                className={`flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm ${index === slashIndex ? "bg-slate-950 text-white" : "text-slate-700 hover:bg-slate-100"}`}
              >
                <span className="font-semibold">{command.label}</span>
                <span className={`text-xs ${index === slashIndex ? "text-slate-200" : "text-slate-500"}`}>{command.hint}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {imageDraft ? (
        <ImageCropDialog
          draft={imageDraft}
          uploading={uploadingMedia}
          onChange={(next) => setImageDraft((current) => current ? { ...current, ...next } : current)}
          onCancel={() => {
            URL.revokeObjectURL(imageDraft.url);
            setImageDraft(null);
            if (imageInputRef.current) imageInputRef.current.value = "";
          }}
          onInsert={cropAndInsertImage}
        />
      ) : null}
      {codeDraft.open ? (
        <EditorDialog title="Insert code block" onCancel={() => setCodeDraft({ open: false, language: "typescript", code: "" })}>
          <div className="grid gap-3">
            <label className="text-sm font-medium text-slate-700">
              Language
              <input value={codeDraft.language} onChange={(event) => setCodeDraft((draft) => ({ ...draft, language: event.target.value }))} className="mt-1 h-10 w-full rounded-md border border-line px-3 text-sm" placeholder="typescript" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Code
              <textarea value={codeDraft.code} onChange={(event) => setCodeDraft((draft) => ({ ...draft, code: event.target.value }))} className="mt-1 min-h-64 w-full rounded-md border border-line bg-slate-950 px-3 py-2 font-mono text-sm text-slate-50" />
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setCodeDraft({ open: false, language: "typescript", code: "" })}>Cancel</Button>
              <Button type="button" onClick={insertCodeBlock} disabled={!codeDraft.code.trim()}>Insert code</Button>
            </div>
          </div>
        </EditorDialog>
      ) : null}
      {videoDraft.open ? (
        <EditorDialog title="Embed video" onCancel={() => setVideoDraft({ open: false, url: "" })}>
          <div className="grid gap-3">
            <label className="text-sm font-medium text-slate-700">
              Video URL
              <input value={videoDraft.url} onChange={(event) => setVideoDraft((draft) => ({ ...draft, url: event.target.value }))} className="mt-1 h-10 w-full rounded-md border border-line px-3 text-sm" placeholder="YouTube, Vimeo, or direct MP4/WebM URL" />
            </label>
            <div className="flex flex-wrap justify-between gap-2">
              <Button type="button" variant="secondary" onClick={() => videoInputRef.current?.click()} disabled={uploadingMedia}>
                <Upload size={16} /> Upload video
              </Button>
              <div className="flex gap-2">
                <Button type="button" variant="secondary" onClick={() => setVideoDraft({ open: false, url: "" })}>Cancel</Button>
                <Button type="button" onClick={insertVideoEmbed} disabled={!videoEmbedUrl(videoDraft.url)}>Embed</Button>
              </div>
            </div>
          </div>
        </EditorDialog>
      ) : null}
    </div>
  );
}

function EditorTool({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className="inline-flex h-8 items-center justify-center gap-1 rounded-md px-2 text-xs font-semibold text-slate-700 hover:bg-white hover:text-slate-950"
    >
      {children}
    </button>
  );
}

function EditorDialog({ title, children, onCancel }: { title: string; children: React.ReactNode; onCancel: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4">
      <div className="w-full max-w-2xl rounded-lg border border-line bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h3 className="text-base font-semibold text-slate-950">{title}</h3>
          <button type="button" onClick={onCancel} className="rounded-md px-2 py-1 text-sm font-semibold text-slate-500 hover:bg-slate-100">Close</button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

function ImageCropDialog({
  draft,
  uploading,
  onChange,
  onCancel,
  onInsert
}: {
  draft: { file: File; url: string; zoom: number; x: number; y: number; ratio: string };
  uploading: boolean;
  onChange: (next: Partial<{ zoom: number; x: number; y: number; ratio: string }>) => void;
  onCancel: () => void;
  onInsert: () => void;
}) {
  const [width, height] = cropDimensions(draft.ratio);

  return (
    <EditorDialog title="Crop image" onCancel={onCancel}>
      <div className="grid gap-4">
        <div className="overflow-hidden rounded-lg border border-line bg-slate-950 p-4">
          <div
            className="mx-auto overflow-hidden rounded-md bg-slate-900"
            style={{ width: "min(100%, 560px)", aspectRatio: `${width} / ${height}` }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={draft.url}
              alt=""
              className="h-full w-full select-none object-cover"
              style={{ objectPosition: `${draft.x}% ${draft.y}%`, transform: `scale(${draft.zoom})` }}
            />
          </div>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-sm font-medium text-slate-700">
            Crop ratio
            <select value={draft.ratio} onChange={(event) => onChange({ ratio: event.target.value })} className="mt-1 h-10 w-full rounded-md border border-line px-3 text-sm">
              <option value="16:9">16:9 landscape</option>
              <option value="4:3">4:3 standard</option>
              <option value="1:1">1:1 square</option>
              <option value="3:4">3:4 portrait</option>
            </select>
          </label>
          <label className="text-sm font-medium text-slate-700">
            Zoom
            <input type="range" min={1} max={3} step={0.05} value={draft.zoom} onChange={(event) => onChange({ zoom: Number(event.target.value) })} className="mt-3 w-full" />
          </label>
          <label className="text-sm font-medium text-slate-700">
            Horizontal crop
            <input type="range" min={0} max={100} step={1} value={draft.x} onChange={(event) => onChange({ x: Number(event.target.value) })} className="mt-3 w-full" />
          </label>
          <label className="text-sm font-medium text-slate-700">
            Vertical crop
            <input type="range" min={0} max={100} step={1} value={draft.y} onChange={(event) => onChange({ y: Number(event.target.value) })} className="mt-3 w-full" />
          </label>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
          <Button type="button" onClick={onInsert} disabled={uploading}>{uploading ? <Loader2 className="animate-spin" size={16} /> : <ImageIcon size={16} />} Insert image</Button>
        </div>
      </div>
    </EditorDialog>
  );
}

async function cropImageFile(draft: { file: File; url: string; zoom: number; x: number; y: number; ratio: string }) {
  const image = await loadImage(draft.url);
  const [ratioWidth, ratioHeight] = cropDimensions(draft.ratio);
  const outputWidth = 1600;
  const outputHeight = Math.round(outputWidth * ratioHeight / ratioWidth);
  const canvas = document.createElement("canvas");
  canvas.width = outputWidth;
  canvas.height = outputHeight;
  const context = canvas.getContext("2d");
  if (!context) return draft.file;

  const scale = Math.max(outputWidth / image.naturalWidth, outputHeight / image.naturalHeight) * draft.zoom;
  const drawnWidth = image.naturalWidth * scale;
  const drawnHeight = image.naturalHeight * scale;
  const maxOffsetX = Math.max(0, drawnWidth - outputWidth);
  const maxOffsetY = Math.max(0, drawnHeight - outputHeight);
  const offsetX = -maxOffsetX * (draft.x / 100);
  const offsetY = -maxOffsetY * (draft.y / 100);

  context.drawImage(image, offsetX, offsetY, drawnWidth, drawnHeight);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, draft.file.type || "image/jpeg", 0.9));
  if (!blob) return draft.file;
  return new File([blob], draft.file.name.replace(/(\.[^.]+)?$/, "-cropped$1"), { type: blob.type });
}

function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new window.Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = url;
  });
}

async function fileFromDataUrl(dataUrl: string, fallbackName: string) {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  const extension = blob.type.split("/")[1]?.split("+")[0] || "png";
  const baseName = fallbackName.replace(/\.[a-z0-9]+$/i, "").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-|-$/g, "") || "pasted-image";
  return new File([blob], `${baseName}.${extension}`, { type: blob.type || "image/png" });
}

function cropDimensions(ratio: string) {
  switch (ratio) {
    case "4:3":
      return [4, 3];
    case "1:1":
      return [1, 1];
    case "3:4":
      return [3, 4];
    default:
      return [16, 9];
  }
}

function procedureBlock() {
  return [
    "<h2>Purpose</h2>",
    "<p>Define the outcome this page helps the reader complete.</p>",
    "<h2>Procedure</h2>",
    "<ol><li>Prepare the required access, tools, and information.</li><li>Complete the first operating step.</li><li>Verify the expected result before moving on.</li></ol>",
    "<h2>Verification</h2>",
    "<ul><li>Record the result, owner, and timestamp.</li><li>Escalate any exception through the documented channel.</li></ul>"
  ].join("");
}

function calloutBlock(kind: "note" | "warning" = "note") {
  if (kind === "warning") {
    return '<div class="manual-callout manual-callout-warning"><strong>Warning</strong><p>Add a risk, prerequisite, exception, or decision rule.</p></div>';
  }
  return '<div class="manual-callout"><strong>Note</strong><p>Add an exception, risk, prerequisite, or decision rule.</p></div>';
}

function codeTabsBlock() {
  return [
    '<div class="manual-code-tabs">',
    "<details open><summary>Node.js</summary><pre data-language=\"bash\"><code>npm run dev</code></pre></details>",
    "<details><summary>PHP</summary><pre data-language=\"bash\"><code>php artisan serve</code></pre></details>",
    "</div>"
  ].join("");
}

function tableBlock() {
  return "<table><thead><tr><th>Item</th><th>Owner</th><th>Standard</th></tr></thead><tbody><tr><td>Requirement</td><td>Team</td><td>Expected result</td></tr></tbody></table>";
}

function escapeEditorText(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  }[char] ?? char));
}
