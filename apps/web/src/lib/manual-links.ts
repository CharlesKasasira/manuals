import type { Manual } from "./types";

export function manualHref(manual: { slug: string; status?: Manual["status"] }, workspace: boolean, page?: string) {
  const base = workspace ? "/app/manuals" : "/manuals";
  const reader = workspace && (!manual.status || manual.status === "published") ? "/reader" : "";
  return `${base}/${manual.slug}${reader}${page ? "#page-" + page : ""}`;
}
