import Link from "next/link";
import type { Route } from "next";
import { ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { manualHref } from "@/lib/manual-links";
import type { Manual } from "@/lib/types";
import { formatDate } from "@/lib/utils";

export function ManualCard({ manual, hrefPrefix = "/manuals" }: { manual: Manual; hrefPrefix?: "/manuals" | "/app/manuals" }) {
  const workspace = hrefPrefix === "/app/manuals";
  return (
    <Link href={manualHref(manual, workspace) as Route} className="group flex items-center justify-between gap-4 rounded-lg border border-line bg-white p-5 hover:border-emerald-500 focus-visible:ring-2 focus-visible:ring-emerald-500">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="break-words text-lg font-semibold text-slate-950 group-hover:text-emerald-800">{manual.title}</h2>
          {workspace && manual.status !== "published" ? <Badge value={manual.status} /> : null}
        </div>
        {manual.description ? <p className="mt-1 line-clamp-2 text-sm text-slate-600">{manual.description}</p> : null}
        <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500">
          <span>{manual.space?.name}</span>
          <span>Updated {formatDate(manual.updatedAt)}</span>
          {manual.publishedAt ? <span>v{manual.version}</span> : null}
          {workspace ? <span className="capitalize">{manual.visibility}</span> : null}
        </div>
      </div>
      <ArrowRight size={18} className="shrink-0 text-slate-400 group-hover:text-emerald-700" />
    </Link>
  );
}
