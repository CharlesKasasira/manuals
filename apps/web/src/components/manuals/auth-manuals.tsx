"use client";

import { useQuery } from "@tanstack/react-query";
import { ManualDetails } from "./manual-details";
import { useState } from "react";
import { useCurrentUser } from "@/components/layout/app-shell";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { Manual } from "@/lib/types";
import { ManualBrowser } from "./manual-browser";
import { Button } from "@/components/ui/button";

export function AuthManuals() {
  const router = useRouter();
  const user = useCurrentUser();
  const canManage = user?.role === "manager" || user?.role === "admin";
  const searchParams = useSearchParams();
  const [creating, setCreating] = useState(false);
  const statusParam = searchParams.get("status") ?? "all";
  const queryParam = searchParams.get("q") ?? "";
  const initialStatus = ["all", "draft", "in_review", "approved", "published", "archived"].includes(statusParam) ? statusParam : "all";
  const manuals = useQuery({
    queryKey: ["manuals"],
    queryFn: async () => (await api<{ data: Manual[] }>("/manuals")).data
  });
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="text-2xl font-semibold text-slate-950">Manuals</h1>
        {canManage && <Button onClick={() => setCreating(true)}>New manual</Button>}
      </div>
      {creating && <ManualDetails onClose={() => setCreating(false)} onSaved={manual => router.push(`/app/manuals/${manual.slug}`)} />}
      {manuals.isLoading ? (
        <div className="rounded-lg border border-line bg-white p-8 text-sm text-slate-500">Loading manuals...</div>
      ) : manuals.isError ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700">Sign in or start the API to load manuals.</div>
      ) : (
        <ManualBrowser canManage={canManage} manuals={manuals.data ?? []} hrefPrefix="/app/manuals" initialStatus={initialStatus} initialQuery={queryParam} />
      )}
    </div>
  );
}
