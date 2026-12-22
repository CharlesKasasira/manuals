import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Actor } from "./manual-access";

// Slugs created by the legacy page API never contain underscores. Keep the
// original rows (and their comments) intact when a manual is first edited.
export const documentSlug = "__document";
export function workingPages<T extends { slug: string }>(pages: T[]) {
  const document = pages.find(page => page.slug === documentSlug);
  return document ? [document] : pages;
}

type Content = {
  draftContentHtml?: string | null;
  draftMarkdown?: string | null;
  publishedContentHtml?: string | null;
  publishedMarkdown?: string | null;
};

function body(page: Content) {
  return page.draftContentHtml ?? page.draftMarkdown ?? page.publishedContentHtml ?? page.publishedMarkdown ?? "";
}

export function requireContent(pages: Content[]) {
  const meaningful = pages.some(page => {
    const content = body(page);
    return /<(?:img|video|iframe)\b[^>]*\ssrc\s*=\s*["']?[^"'\s>]+/i.test(content) ||
      Boolean(content.replace(/<h[1-6]\b[^>]*>[\s\S]*?<\/h[1-6]>/gi, "").replace(/<[^>]*>|&(?:nbsp|#160|#xa0);|[\s\u200b-\u200d\ufeff]/gi, ""));
  });
  if (!meaningful) throw new BadRequestException("Add content to the manual before sending it for review or publishing.");
}

export function fileIds(pages: Content[]) {
  const ids = new Set<string>();
  for (const page of pages) {
    const links = /(?:\s(?:src|href)\s*=\s*["']|\]\()(?:(?:https?:)?\/\/[^/\s"']+)?\/assets\/([\w-]+)\/download(?=["')?#])/gi;
    for (const match of body(page).matchAll(links)) ids.add(match[1]);
  }
  return ids;
}

// One link per manual and file. A replacement draft must never change access
// to the current release, even if the original section has been deleted.
export async function syncFiles(tx: Prisma.TransactionClient, manualId: string, draft: Set<string>,
  actor: Actor, released?: Set<string>) {
  const existing = await tx.assetUsage.findMany({
    where: { manualId, context: { in: ["draft", "published", "both"] } },
    select: { assetId: true, context: true }
  });
  const live = released ?? new Set(existing.filter(link => link.context !== "draft").map(link => link.assetId));
  const ids = [...new Set([...draft, ...live])];
  const contexts = new Map(existing.map(link => [link.assetId, link.context]));
  const links = ids.map(assetId => ({
    manualId, assetId, context: live.has(assetId) ? draft.has(assetId) ? "both" : "published" : "draft"
  }));
  if (links.length === existing.length && links.every(link => contexts.get(link.assetId) === link.context)) return;
  const added = ids.filter(id => !contexts.has(id));
  if (added.length) {
    const files = await tx.asset.findMany({
      where: { id: { in: added }, ...(actor && actor.role !== "admin" ? {
        OR: [{ uploadedById: actor.id }, { visibility: "public" }]
      } : {}) }, select: { id: true }
    });
    if (files.length !== added.length) throw new ForbiddenException("A linked file is missing or unavailable. Choose a file you own or a public file.");
  }
  if (existing.length) await tx.assetUsage.deleteMany({ where: { manualId, context: { in: ["draft", "published", "both"] } } });
  if (links.length) await tx.assetUsage.createMany({ data: links });
}
