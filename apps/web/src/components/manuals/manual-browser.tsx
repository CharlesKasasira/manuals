"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useQuery } from "@tanstack/react-query";
import { Search, SlidersHorizontal } from "lucide-react";
import { api, publicApi } from "@/lib/api";
import { manualHref } from "@/lib/manual-links";
import type { Manual, SearchManual, SearchResponse } from "@/lib/types";
import { ManualCard } from "./manual-card";

type Props = {
  manuals: Manual[];
  hrefPrefix?: "/manuals" | "/app/manuals";
  initialStatus?: string;
  initialQuery?: string;
  canManage?: boolean;
};

export function ManualBrowser({ manuals, hrefPrefix = "/manuals", initialStatus = "all", initialQuery = "", canManage = false }: Props) {
  const workspace = hrefPrefix === "/app/manuals";
  const [query, setQuery] = useState(initialQuery);
  const [status, setStatus] = useState(initialStatus);
  const [space, setSpace] = useState("");
  const [tag, setTag] = useState("");
  const [visibility, setVisibility] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  useEffect(() => setStatus(initialStatus), [initialStatus]);
  useEffect(() => setQuery(initialQuery), [initialQuery]);

  const q = query.trim();
  const params = new URLSearchParams({ q, type: "manual" });
  if (space) params.set("space", space);
  if (tag) params.set("tag", tag);
  if (visibility) params.set("visibility", visibility);
  if (canManage && status !== "all") params.set("status", status);
  const search = useQuery({
    queryKey: ["search", workspace, params.toString()],
    queryFn: async ({ signal }) => {
      const path = "/search?" + params;
      const response = workspace ? await api<{ data: SearchResponse }>(path, { signal }) : await publicApi<{ data: SearchResponse }>(path);
      return response.data.manuals;
    },
    enabled: Boolean(q), retry: false
  });
  const spaces = useMemo(() => Array.from(new Map(manuals.filter(m => m.space).map(m => [m.space!.slug, m.space!])).values()), [manuals]);
  const tags = useMemo(() => Array.from(new Map(manuals.flatMap(m => m.tags ?? []).map(t => [t.slug, t])).values()), [manuals]);
  const results = q ? search.data ?? [] : manuals.filter(m =>
    (!canManage || status === "all" || m.status === status) &&
    (!visibility || m.visibility === visibility) && (!space || m.space?.slug === space) &&
    (!tag || m.tags?.some(t => t.slug === tag))
  );
  const filtering = Boolean(tag || visibility || space || status !== "all");
  const field = "h-11 rounded-md border border-line bg-white px-3 text-sm";
  return (
    <div className="space-y-5">
      {!workspace ? <h1 className="text-3xl font-semibold text-slate-950">Find a manual</h1> : null}
      <div className="flex flex-wrap gap-2">
        <label className="relative min-w-0 flex-[1_1_16rem]">
          <Search className="absolute left-4 top-3.5 text-slate-400" size={18} />
          <input type="search" aria-label="Search manuals" value={query} onChange={e => setQuery(e.target.value)}
            className="h-12 w-full rounded-lg border border-line bg-white pl-11 pr-3 text-base outline-none focus:border-emerald-600"
            placeholder="Search manuals and procedures…" />
        </label>
        {canManage ? (
          <select aria-label="Status" className={field} value={status} onChange={e => setStatus(e.target.value)}>
            <option value="all">All statuses</option><option value="draft">Drafts</option>
            <option value="in_review">In review</option><option value="approved">Approved</option>
            <option value="published">Published</option><option value="archived">Archived</option>
          </select>
        ) : null}
        {spaces.length > 1 || tags.length > 0 || canManage ? (
          <button type="button" aria-expanded={filtersOpen} className={field + " inline-flex items-center gap-2 font-medium"} onClick={() => setFiltersOpen(!filtersOpen)}>
            <SlidersHorizontal size={16} /> Filters
          </button>
        ) : null}
      </div>
      {filtersOpen ? <div className="flex flex-wrap gap-2">
        <select aria-label="Space" className={field} value={space} onChange={e => setSpace(e.target.value)}>
          <option value="">All spaces</option>{spaces.map(s => <option key={s.id} value={s.slug}>{s.name}</option>)}
        </select>
        <select aria-label="Tag" className={field} value={tag} onChange={e => setTag(e.target.value)}>
          <option value="">All tags</option>{tags.map(t => <option key={t.id} value={t.slug}>{t.name}</option>)}
        </select>
        {canManage ? <select aria-label="Visibility" className={field} value={visibility} onChange={e => setVisibility(e.target.value)}>
          <option value="">All visibility</option>{["public", "internal", "private", "restricted"].map(v => <option key={v} value={v}>{v}</option>)}
        </select> : null}
      </div> : null}
      <div className="flex justify-between text-sm font-medium text-slate-600" aria-live="polite">
        <span>{q && search.isLoading ? "Searching…" : q && search.isError ? "Search unavailable" :
          (q || filtering ? "" : "Recently updated · ") + results.length + (results.length === 1 ? " result" : " results")}</span>
        {filtering ? <button onClick={() => { setSpace(""); setTag(""); setVisibility(""); setStatus("all"); }}>Clear filters</button> : null}
      </div>
      <div className="grid gap-3">
        {q && search.isError ? <p role="alert">Search is unavailable. Please try again.</p> :
          results.length ? results.map(manual => q
            ? <SearchResult key={manual.id} manual={manual as SearchManual} workspace={workspace} />
            : <ManualCard key={manual.id} manual={manual} hrefPrefix={hrefPrefix} />
          ) : !(q && search.isLoading) ? <p className="rounded-lg border border-dashed p-8 text-center text-slate-600">No matching manuals found.</p> : null}
      </div>
    </div>
  );
}

function SearchResult({ manual, workspace }: { manual: SearchManual; workspace: boolean }) {
  return (
    <article className="rounded-lg border border-line bg-white p-5">
      <Link href={manualHref(manual, workspace, manual.matchedPages[0]?.slug) as Route} className="text-lg font-semibold hover:text-emerald-700">{manual.title}</Link>
      {manual.matchedPages.length ? manual.matchedPages.slice(0, 3).map(page => (
        <Link key={page.id} href={manualHref(manual, workspace, page.slug) as Route} className="mt-3 block rounded-md bg-slate-50 p-3 text-sm hover:bg-emerald-50">
          <strong>{page.title}</strong>
          <span className="mt-1 block text-slate-600">{page.snippet}</span>
        </Link>
      )) : <p className="mt-1 text-sm text-slate-600">{manual.description}</p>}
    </article>
  );
}
