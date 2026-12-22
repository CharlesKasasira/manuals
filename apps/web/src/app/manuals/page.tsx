import { Topbar } from "@/components/layout/topbar";
import { ManualBrowser } from "@/components/manuals/manual-browser";
import { publicApi } from "@/lib/api";
import { Manual } from "@/lib/types";

export default async function ManualsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = "" } = await searchParams;
  let manuals: Manual[] = [];
  try {
    manuals = (await publicApi<{ data: Manual[] }>("/public/manuals")).data;
  } catch {}

  return (
    <>
      <Topbar />
      <main className="page-container py-6">
        <ManualBrowser manuals={manuals} initialQuery={q} />
      </main>
    </>
  );
}
