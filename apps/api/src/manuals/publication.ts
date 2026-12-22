import { NotFoundException } from "@nestjs/common";
import { ManualPage, Prisma } from "@prisma/client";
import { Actor, grantTarget } from "./manual-access";

export const pageOrder = [{ sortOrder: "asc" }, { title: "asc" }] satisfies Prisma.ManualPageOrderByWithRelationInput[];

export const publicationInclude = {
  space: { select: { id: true, name: true, slug: true } },
  tags: { select: { tag: { select: { id: true, name: true, slug: true, color: true } } } },
  pages: {
    orderBy: pageOrder,
    select: {
      id: true, title: true, slug: true, parentId: true, sortOrder: true, status: true,
      publishedContentHtml: true, publishedMarkdown: true, publishedContentJson: true
    }
  }
} satisfies Prisma.ManualInclude;

export function readerInclude(actor: Actor) {
  return {
    ...publicationInclude,
    owner: { select: { name: true } },
    permissions: { where: actor ? grantTarget(actor) : { id: { in: [] } }, select: { action: true } }
  } satisfies Prisma.ManualInclude;
}

type Source = Prisma.ManualGetPayload<{ include: typeof publicationInclude }>;
type Page = Omit<Source["pages"][number], "status"> & Partial<ManualPage>;
type ReaderSource = Prisma.ManualGetPayload<{ include: ReturnType<typeof readerInclude> }>;

function releasedPage(page: Page, fromDraft = false) {
  const html = fromDraft ? page.draftContentHtml ?? page.publishedContentHtml : page.publishedContentHtml;
  const markdown = fromDraft ? page.draftMarkdown ?? page.publishedMarkdown : page.publishedMarkdown;
  return {
    id: page.id, title: page.title, slug: page.slug, parentId: page.parentId, sortOrder: page.sortOrder,
    publishedContentHtml: html, publishedMarkdown: fromDraft && html ? page.draftMarkdown ?? null : markdown,
    publishedContentJson: fromDraft ? page.draftContentJson ?? page.publishedContentJson : page.publishedContentJson
  };
}

export function snapshot(manual: Source, fromDraft: boolean) {
  const pages = fromDraft ? manual.pages : manual.pages.filter(page =>
    page.status === "published" || page.publishedContentHtml != null ||
    page.publishedMarkdown != null || page.publishedContentJson != null
  );
  return {
    format: 2, title: manual.title, description: manual.description,
    space: manual.space, tags: manual.tags.map(item => item.tag),
    pages: pages.map(page => releasedPage(page, fromDraft))
  };
}

function readSnapshot(manual: ReaderSource, data?: Prisma.JsonValue) {
  // Seed and older imports have published fields but no linked version.
  if (!manual.publishedVersionId) return snapshot(manual, false);
  const saved = data as unknown as ReturnType<typeof snapshot> & { manual?: Source };
  if (!Array.isArray(saved?.pages)) throw new NotFoundException("Published version unavailable.");
  if (saved.format === 2) return saved;
  // The original publisher captured the working pages inside the publish transaction,
  // before copying their contents into the published fields.
  if (!saved.manual) throw new NotFoundException("Published version unavailable.");
  return {
    title: saved.manual.title, description: saved.manual.description,
    // Older versions stored only the space ID, with no tag history.
    space: saved.manual.spaceId === manual.spaceId ? manual.space : null,
    tags: [],
    pages: (saved.pages as Page[]).map(page => releasedPage(page, true))
  };
}

export function publishedContent(manual: ReaderSource, data?: Prisma.JsonValue) {
  const saved = readSnapshot(manual, data);
  return {
    id: manual.id, slug: manual.slug, version: manual.version, visibility: manual.visibility,
    status: "published" as const, publishedAt: manual.publishedAt, updatedAt: manual.publishedAt ?? manual.updatedAt,
    title: saved.title, description: saved.description, space: saved.space, tags: saved.tags,
    pages: saved.pages.map(page => ({ ...releasedPage(page), manualId: manual.id, status: "published" as const }))
  };
}
