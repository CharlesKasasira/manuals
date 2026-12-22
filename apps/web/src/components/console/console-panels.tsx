"use client";

import type React from "react";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import type { Route } from "next";
import { BarChart3, BookOpen, ClipboardCheck, Eye, FileText, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { api } from "@/lib/api";
import type { Manual, ManualAnalytics, ReviewRequest } from "@/lib/types";
import { formatDate } from "@/lib/utils";

function EmptyState({ children }: { children: React.ReactNode }) {
  return <div className="rounded-md border border-dashed border-line bg-slate-50 p-5 text-sm text-slate-500">{children}</div>;
}

function ErrorState({ children }: { children: React.ReactNode }) {
  return <div className="rounded-md border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{children}</div>;
}

export function ReviewsPanel() {
  const reviews = useQuery({ queryKey: ["reviews"], staleTime: 0, queryFn: async () => (await api<{ data: ReviewRequest[] }>("/reviews")).data, retry: false });
  const data = reviews.data ?? [];

  if (reviews.isLoading) return <EmptyState>Loading review requests...</EmptyState>;
  if (reviews.isError) return <ErrorState>Sign in or start the API to load review requests.</ErrorState>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-950">Reviews</h1>
          <p className="mt-1 text-sm text-slate-600">{data.length === 1 ? "1 manual awaits your decision." : `${data.length} manuals await your decision.`}</p>
        </div>
      </div>
      <Card>
        <CardContent className="p-0">
          <div className="divide-y divide-line">
            {data.length ? data.map((review) => (
              <div key={review.id} className="grid gap-3 p-5 lg:grid-cols-[minmax(0,1fr)_180px_180px_auto] lg:items-center">
                <div>
                  <Link href={(review.manual?.slug ? `/app/manuals/${review.manual.slug}` : "/app/manuals") as Route} className="font-semibold text-slate-950 hover:text-emerald-700">
                    {review.manual?.title ?? "Untitled manual"}
                  </Link>
                  {review.comment ? <p className="mt-1 text-sm text-slate-500">{review.comment}</p> : null}
                </div>
                <div className="text-sm text-slate-600">{review.requestedBy?.name ?? "Unknown requester"}</div>
                <div className="text-sm text-slate-500">{formatDate(review.createdAt)}</div>
                <Badge value={review.decision} />
              </div>
            )) : <EmptyState>No review requests found.</EmptyState>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export function AnalyticsPanel() {
  const manuals = useQuery({ queryKey: ["analytics", "manuals"], queryFn: async () => (await api<{ data: Manual[] }>("/manuals")).data, retry: false });
  const [selectedId, setSelectedId] = useState("");
  const manualData = manuals.data;

  useEffect(() => {
    if (!selectedId && manualData?.[0]?.id) setSelectedId(manualData[0].id);
  }, [manualData, selectedId]);

  const analytics = useQuery({
    queryKey: ["analytics", selectedId],
    queryFn: async () => (await api<{ data: ManualAnalytics }>(`/analytics/manuals/${selectedId}`)).data,
    enabled: Boolean(selectedId),
    retry: false
  });

  const selected = analytics.data;
  const helpfulRate = selected?.feedbackTotal ? Math.round((selected.helpful / selected.feedbackTotal) * 100) : 0;

  if (manuals.isLoading) return <EmptyState>Loading analytics...</EmptyState>;
  if (manuals.isError) return <ErrorState>Sign in or start the API to load analytics.</ErrorState>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-950">Analytics</h1>
          <p className="mt-1 text-sm text-slate-600">Manual views, feedback, bookmarks, follows, status, and version.</p>
        </div>
        <select value={selectedId} onChange={(event) => setSelectedId(event.target.value)} className="h-10 w-full min-w-0 rounded-md border border-line bg-white px-3 text-sm sm:w-72">
          {(manualData ?? []).map((manual) => <option key={manual.id} value={manual.id}>{manual.title}</option>)}
        </select>
      </div>
      {analytics.isError ? <ErrorState>You do not have access to analytics for this manual.</ErrorState> : null}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        <Metric label="Views" value={selected?.manual?.viewCount ?? 0} icon={Eye} />
        <Metric label="Feedback" value={selected?.feedbackTotal ?? 0} icon={ClipboardCheck} />
        <Metric label="Helpful" value={`${helpfulRate}%`} icon={BarChart3} />
        <Metric label="Bookmarks" value={selected?.bookmarks ?? 0} icon={BookOpen} />
        <Metric label="Follows" value={selected?.follows ?? 0} icon={Users} />
      </div>
      <Card>
        <CardHeader><div className="flex items-center gap-2 text-sm font-semibold text-slate-950"><FileText size={17} />Manual performance</div></CardHeader>
        <CardContent>
          {selected?.manual ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-semibold text-slate-950">{selected.manual.title}</p>
                <p className="mt-1 text-sm text-slate-500">Version {selected.manual.version}</p>
              </div>
              <Badge value={selected.manual.status} />
            </div>
          ) : <EmptyState>Select a manual to view analytics.</EmptyState>}
        </CardContent>
      </Card>
    </div>
  );
}

function Metric({ label, value, icon: Icon }: { label: string; value: string | number; icon: typeof Eye }) {
  return (
    <Card>
      <CardContent className="flex items-center justify-between">
        <div>
          <p className="text-sm text-slate-500">{label}</p>
          <p className="mt-2 text-2xl font-semibold text-slate-950">{value}</p>
        </div>
        <span className="rounded-md border border-sky-200 bg-sky-50 p-3 text-sky-700"><Icon size={20} /></span>
      </CardContent>
    </Card>
  );
}
