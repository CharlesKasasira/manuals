import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { ManualStatus, PageCommentKind, PageCommentStatus, PermissionAction, Prisma, ReviewState, Role, Visibility } from "@prisma/client";
import { createHash, randomBytes } from "crypto";
import { AuditService } from "../common/audit.service";
import { MailService } from "../mail/mail.service";
import { PrismaService } from "../prisma/prisma.service";
import {
  CreateManualDto, SaveDocumentDto,
  CreateShareLinkDto,
  CreatePageDto,
  FeedbackDto,
  ListManualsDto,
  PageAssignmentDto,
  PageCommentDto,
  ReorderPagesDto,
  ReviewCommentDto,
  ShareManualEmailDto,
  UpdateManualDto,
  UpdatePageCommentDto,
  UpdatePageDto
} from "./manuals.dto";

import { documentSlug, fileIds, requireContent, syncFiles, workingPages } from "./document";
import { Actor, capabilities, grantTarget, publishedWhere, workingWhere } from "./manual-access";
import { pageOrder, publicationInclude, publishedContent, readerInclude, snapshot } from "./publication";

function manualInclude(actor: Actor) {
  return {
    ...readerInclude(actor),
    reviews: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true, decision: true, comment: true, requestedById: true } },
    pages: {
      orderBy: pageOrder,
      include: {
        assignedOwner: { select: { id: true, name: true, email: true, role: true } },
        comments: {
          include: {
            author: { select: { id: true, name: true, email: true, role: true } },
            assignedTo: { select: { id: true, name: true, email: true, role: true } },
            resolvedBy: { select: { id: true, name: true, email: true, role: true } },
            mentions: { include: { user: { select: { id: true, name: true, email: true, role: true } } } }
          },
          orderBy: [{ status: "asc" as const }, { createdAt: "desc" as const }]
        }
      }
    },
  } satisfies Prisma.ManualInclude;
}

@Injectable()
export class ManualsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly mail: MailService) {}

  async list(actor: Actor, filters: ListManualsDto = {}) {
    const results = await this.library(actor, filters);
    return results.map(({ pages, ...summary }) => summary);
  }

  publicList(filters: ListManualsDto = {}) {
    return this.list(null, filters);
  }

  // Search and browsing use the same authorized representation. Never match
  // against the working copy before deciding which version the caller can see.
  async library(actor: Actor, filters: ListManualsDto = {}) {
    let batch = await this.libraryBatch(actor, filters);
    const results = batch.matches;
    while (batch.next && results.length < 100) {
      batch = await this.libraryBatch(actor, filters, batch.next);
      results.push(...batch.matches);
    }
    return results.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, 100);
  }

  private async libraryBatch(actor: Actor, filters: ListManualsDto, cursor?: string) {
    const q = filters.search?.trim().toLowerCase();
    const size = 50;
    const rows = await this.prisma.manual.findMany({
      where: this.readableManualWhere(actor),
      include: {
        ...readerInclude(actor),
        pages: { ...publicationInclude.pages, select: { ...publicationInclude.pages.select, contentPlain: true } }
      },
      orderBy: [!actor || actor.role === Role.user ? { publishedAt: "desc" } : { updatedAt: "desc" }, { id: "asc" }],
      take: size,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {})
    });
    const snapshots = await this.publishedSnapshots(rows.filter(row => !Object.values(capabilities(actor, row)).some(Boolean)));
    const matches = rows.map(row => {
      const access = capabilities(actor, row);
      const working = access.edit || access.review || access.publish;
      const source = working ? { ...row, tags: row.tags.map(item => item.tag) } : publishedContent(row, snapshots.get(row.id));
      const pages = workingPages<(typeof source.pages)[number]>(source.pages).map(page => ({
        id: page.id, slug: page.slug, title: page.title, status: page.status,
        contentPlain: "contentPlain" in page ? page.contentPlain : this.toPlainText(page.publishedContentHtml || page.publishedMarkdown || "")
      }));
      const { id, title, slug, description, visibility, status, version, publishedAt, updatedAt, tags, space } = source;
      const signals = this.buildKnowledgeSignals(row, pages);
      return {
        id, title, slug, description, visibility, status, version, publishedAt, updatedAt, tags, space, pages,
        viewCount: row.viewCount, access,
        knowledgeSignals: { pageCount: pages.length, readingTimeMinutes: signals.readingTimeMinutes, reviewDueStatus: signals.reviewDueStatus }
      };
    }).filter(item => {
      if (filters.status && filters.status !== item.status) return false;
      if (filters.visibility && filters.visibility !== item.visibility) return false;
      if (filters.space && filters.space !== item.space?.slug) return false;
      if (filters.tag && !item.tags.some(tag => tag.slug === filters.tag || tag.name === filters.tag)) return false;
      return !q || [item.title, item.description, item.space?.name, ...item.tags.map(t => t.name),
        ...item.pages.flatMap(p => [p.title, p.contentPlain])].some(value => value?.toLowerCase().includes(q));
    });
    return { matches, next: rows.length === size ? rows[size - 1].id : undefined };
  }

  // Fetch only linked releases. Sorting entire version histories can exhaust
  // MySQL's sort buffer when a snapshot contains large images.
  private async publishedSnapshots(rows: { id: string; publishedVersionId: string | null }[]) {
    const linked = new Map(rows.filter(row => row.publishedVersionId).map(row => [row.publishedVersionId!, row.id]));
    const snapshots = new Map<string, Prisma.JsonValue>();
    if (!linked.size) return snapshots;
    const versions = await this.prisma.manualVersion.findMany({
      where: { id: { in: Array.from(linked.keys()) } },
      select: { id: true, manualId: true, snapshot: true }
    });
    for (const version of versions) {
      if (linked.get(version.id) === version.manualId) snapshots.set(version.manualId, version.snapshot);
    }
    return snapshots;
  }

  private async reader(manual: Prisma.ManualGetPayload<{ include: ReturnType<typeof readerInclude> }>, actor: Actor) {
    if (manual.deletedAt || manual.status === "archived" || (!manual.publishedAt && manual.status !== "published")) {
      throw new NotFoundException("Published manual not found.");
    }
    const snapshots = await this.publishedSnapshots([manual]);
    const published = publishedContent(manual, snapshots.get(manual.id));
    const pages = published.pages.map(page => ({
      ...page, contentPlain: this.toPlainText(page.publishedContentHtml || page.publishedMarkdown || "")
    }));
    const { qualityScore, ...knowledgeSignals } = this.buildKnowledgeSignals(published, pages);
    return {
      ...published, pages, tableOfContents: this.buildTree(pages), knowledgeSignals,
      ...(actor ? { viewCount: manual.viewCount, owner: { name: manual.owner.name }, access: capabilities(actor, manual) } : {})
    };
  }

  async forViewer(actor: Actor, key: { slug: string } | { id: string }, readerOnly = false) {
    const working = !readerOnly && actor && actor.role !== Role.user;
    const manual = await this.prisma.manual.findFirst({
      where: { ...key, ...(working ? this.readableManualWhere(actor) : publishedWhere(actor)) },
      include: working ? manualInclude(actor) : readerInclude(actor)
    });
    if (!manual) throw new NotFoundException("Manual not found.");
    const access = capabilities(actor, manual);
    if (working && (access.edit || access.review || access.publish)) return this.serializeManual(manual, actor);
    return this.reader(manual, actor);
  }

  async getBySlug(actor: Actor, slug: string, readerOnly = false) {
    const result = await this.forViewer(actor, { slug }, readerOnly);
    if (actor && (readerOnly || !Object.values(result.access ?? {}).some(Boolean))) {
      // Counting a read must not change the content timestamp.
      await this.prisma.$executeRaw`UPDATE \`Manual\` SET viewCount = viewCount + 1 WHERE id = ${result.id}`;
    }
    return result;
  }

  async create(actor: NonNullable<Actor>, dto: CreateManualDto) {
    this.assertManager(actor);
    const manual = await this.prisma.manual.create({
      data: {
        title: dto.title,
        slug: await this.uniqueManualSlug(this.slugify(dto.title)),
        description: dto.description ?? null,
        ownerId: actor.id,
        spaceId: dto.spaceId,
        visibility: dto.visibility ?? Visibility.internal,
        version: 0,
        status: ManualStatus.draft,
        reviewState: ReviewState.none
      },
      include: manualInclude(actor)
    });
    await this.syncTags(manual.id, dto.tagNames ?? []);
    await this.audit.record({ event: "manual_created", actorId: actor.id, entityType: "manual", entityId: manual.id });
    return this.getBySlug(actor, manual.slug);
  }

  async update(actor: NonNullable<Actor>, id: string, dto: UpdateManualDto) {
    const manual = await this.requireManualForWrite(actor, id);
    const updated = await this.prisma.$transaction(async tx => {
      if (dto.title !== undefined || dto.description !== undefined || dto.spaceId || dto.tagNames) {
        await this.beginEdit(tx, id);
      }
      if (dto.tagNames) await this.syncTags(id, dto.tagNames, tx);
      // Keep shared URLs stable when an author renames a manual.
      if (dto.title) await tx.manualPage.updateMany({ where: { manualId: id, slug: documentSlug }, data: { title: dto.title } });
      return tx.manual.update({ where: { id }, data: {
        title: dto.title, description: dto.description, spaceId: dto.spaceId, visibility: dto.visibility
      } });
    });
    await this.audit.record({
      event: dto.visibility && dto.visibility !== manual.visibility ? "visibility_changed" : "manual_updated",
      actorId: actor.id,
      entityType: "manual",
      entityId: id,
      metadata: { visibility: dto.visibility }
    });
    return this.getBySlug(actor, updated.slug);
  }

  async remove(actor: NonNullable<Actor>, id: string) {
    await this.requireManualForWrite(actor, id);
    await this.prisma.$transaction([
      this.prisma.manual.update({ where: { id }, data: { deletedAt: new Date() } }),
      this.prisma.assetUsage.deleteMany({ where: { manualId: id } })
    ]);
    await this.audit.record({ event: "manual_deleted", actorId: actor.id, entityType: "manual", entityId: id });
    return { ok: true };
  }

  // Claim the current state in the same transaction as its side effects. A
  // concurrent edit, duplicate click or stale decision must not publish content.
  private async transition(tx: Prisma.TransactionClient, id: string, from: Prisma.ManualWhereInput, data: Prisma.ManualUpdateManyMutationInput) {
    const { count } = await tx.manual.updateMany({ where: { id, deletedAt: null, ...from }, data });
    if (!count) throw new BadRequestException("This action is no longer available. Refresh the manual and try again.");
  }

  private async beginEdit(tx: Prisma.TransactionClient, id: string, updatedAt?: Date) {
    await this.transition(tx, id, { updatedAt, status: { not: "archived" } }, { status: "draft", reviewState: "none" });
    // Freeze older imports before changing any page title, position or content.
    const legacy = await tx.manual.findFirst({
      where: { id, publishedAt: { not: null }, publishedVersionId: null }, include: publicationInclude
    });
    if (legacy) {
      const saved = snapshot(legacy, false) as Prisma.InputJsonValue;
      const version = await tx.manualVersion.upsert({
        where: { manualId_version: { manualId: id, version: legacy.version } },
        create: { manualId: id, version: legacy.version, snapshot: saved },
        update: { snapshot: saved }
      });
      await tx.manual.update({ where: { id }, data: { publishedVersionId: version.id } });
    }
  }

  async saveDocument(actor: NonNullable<Actor>, id: string, dto: SaveDocumentDto) {
    const manual = await this.requireManualForWrite(actor, id);
    return this.prisma.$transaction(async tx => {
      await this.beginEdit(tx, id, new Date(dto.updatedAt));
      const data = {
        title: manual.title, draftContentHtml: dto.contentHtml, contentPlain: this.toPlainText(dto.contentHtml),
        status: ManualStatus.draft, updatedById: actor.id
      };
      const document = await tx.manualPage.upsert({
        where: { manualId_slug: { manualId: id, slug: documentSlug } },
        create: { ...data, manualId: id, slug: documentSlug, createdById: actor.id },
        update: data, select: { id: true }
      });
      await syncFiles(tx, id, fileIds([data]), actor);
      const { updatedAt } = await tx.manual.findUniqueOrThrow({ where: { id }, select: { updatedAt: true } });
      return { id: document.id, updatedAt };
    });
  }

  private async editLegacyPages(tx: Prisma.TransactionClient, id: string) {
    await this.beginEdit(tx, id);
    const document = await tx.manualPage.findUnique({ where: { manualId_slug: { manualId: id, slug: documentSlug } }, select: { id: true } });
    if (document) throw new BadRequestException("This manual uses the continuous editor. Reload it to continue.");
  }

  private async syncLegacyFiles(tx: Prisma.TransactionClient, id: string, actor: NonNullable<Actor>) {
    const pages = await tx.manualPage.findMany({ where: { manualId: id } });
    await syncFiles(tx, id, fileIds(pages), actor);
  }

  async submitReview(actor: NonNullable<Actor>, id: string, dto: ReviewCommentDto) {
    await this.requireManualForWrite(actor, id);
    await this.prisma.$transaction(async tx => {
      await this.transition(tx, id, {
        OR: [{ status: "draft" }, { status: "published", pages: { some: { status: "draft" } } }],
        pages: { some: {} }
      }, { status: "in_review", reviewState: "pending" });
      const pages = await tx.manualPage.findMany({ where: { manualId: id } });
      requireContent(workingPages(pages));
      await tx.reviewRequest.create({
        data: { manualId: id, requestedById: actor.id, decision: "submitted", comment: dto.comment ?? null }
      });
    });
    await this.audit.record({ event: "manual_submitted_for_review", actorId: actor.id, entityType: "manual", entityId: id });
    return this.getById(actor, id);
  }

  approve(actor: NonNullable<Actor>, id: string, dto: ReviewCommentDto) {
    return this.decideReview(actor, id, dto, "approved");
  }

  requestChanges(actor: NonNullable<Actor>, id: string, dto: ReviewCommentDto) {
    return this.decideReview(actor, id, dto, "changes_requested");
  }

  private async decideReview(actor: NonNullable<Actor>, id: string, dto: ReviewCommentDto, decision: "approved" | "changes_requested") {
    await this.requireManualWorkflowAccess(actor, id, ["review"]);
    if (decision === "changes_requested" && !dto.comment?.trim()) throw new BadRequestException("Explain what needs to change.");
    await this.prisma.$transaction(async tx => {
      await this.transition(tx, id, { status: "in_review", reviewState: "pending" }, {
        status: decision === "approved" ? "approved" : "draft", reviewState: decision,
        lastReviewedAt: decision === "approved" ? new Date() : undefined
      });
      const request = await tx.reviewRequest.findFirst({
        where: { manualId: id, decision: "submitted" }, orderBy: { createdAt: "desc" }
      });
      if (process.env.REQUIRE_INDEPENDENT_REVIEW === "true" && request?.requestedById === actor.id) {
        throw new ForbiddenException("Another reviewer must review this submission.");
      }
      if (!request || (dto.requestId && request.id !== dto.requestId)) {
        throw new BadRequestException("This submission has changed. Refresh the manual before reviewing.");
      }
      await tx.reviewRequest.create({
        data: { manualId: id, requestedById: request.requestedById, reviewerId: actor.id, decision, comment: dto.comment ?? null, decidedAt: new Date() }
      });
    });
    await this.audit.record({ event: "manual_" + decision, actorId: actor.id, entityType: "manual", entityId: id });
    return this.getById(actor, id);
  }

  async publish(actor: NonNullable<Actor>, id: string) {
    await this.requireManualWorkflowAccess(actor, id, ["publish"]);
    await this.prisma.$transaction(async tx => {
      await this.transition(tx, id, { status: "approved", reviewState: "approved", pages: { some: {} } }, { status: "published" });
      const manual = await tx.manual.findUniqueOrThrow({
        where: { id }, include: { ...publicationInclude, pages: { orderBy: pageOrder } }
      });
      const nextVersion = manual.publishedAt || manual.publishedVersionId ? manual.version + 1 : 1;
      const pages = workingPages(manual.pages);
      requireContent(pages);
      const saved = snapshot({ ...manual, pages }, true);
      const files = fileIds(saved.pages);
      await syncFiles(tx, id, files, actor, files);
      for (const page of saved.pages) {
        await tx.manualPage.update({
          where: { id: page.id },
          data: {
            status: "published",
            publishedContentJson: (page.publishedContentJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
            publishedContentHtml: page.publishedContentHtml,
            publishedMarkdown: page.publishedMarkdown
          }
        });
      }
      const version = await tx.manualVersion.create({
        data: { manualId: id, version: nextVersion, publishedBy: actor.id, snapshot: saved as Prisma.InputJsonValue }
      });
      await tx.manual.update({
        where: { id }, data: { version: nextVersion, publishedAt: new Date(), publishedVersionId: version.id }
      });
      await tx.notificationOutbox.create({ data: { event: "manual_published", payload: { manualId: id, version: nextVersion } } });
    });
    await this.audit.record({ event: "manual_published", actorId: actor.id, entityType: "manual", entityId: id });
    return this.getById(actor, id);
  }

  async archive(actor: NonNullable<Actor>, id: string) {
    await this.requireManualForWrite(actor, id);
    await this.prisma.manual.update({ where: { id }, data: { status: ManualStatus.archived, archivedAt: new Date() } });
    await this.audit.record({ event: "manual_archived", actorId: actor.id, entityType: "manual", entityId: id });
    return this.getById(actor, id);
  }

  async listPages(actor: NonNullable<Actor>, manualId: string) {
    return (await this.forViewer(actor, { id: manualId })).pages;
  }

  async createPage(actor: NonNullable<Actor>, manualId: string, dto: CreatePageDto) {
    await this.requireManualForWrite(actor, manualId);
    const slug = await this.uniquePageSlug(manualId, this.slugify(dto.title));
    const page = await this.prisma.$transaction(async tx => {
      await this.editLegacyPages(tx, manualId);
      await this.checkParent(tx, manualId, dto.parentId);
      const created = await tx.manualPage.create({
        data: {
          manualId,
          title: dto.title,
          slug,
          parentId: dto.parentId ?? null,
          sortOrder: dto.sortOrder ?? 0,
          draftContentJson: dto.contentJson as Prisma.InputJsonValue | undefined,
          draftContentHtml: dto.contentHtml ?? null,
          draftMarkdown: dto.markdown ?? null,
          contentPlain: this.toPlainText(dto.markdown ?? dto.contentHtml ?? dto.title),
          createdById: actor.id,
          updatedById: actor.id
        }
      });
      await this.syncLegacyFiles(tx, manualId, actor);
      return created;
    });
    await this.audit.record({ event: "manual_updated", actorId: actor.id, entityType: "page", entityId: page.id });
    return page;
  }

  async updatePage(actor: NonNullable<Actor>, pageId: string, dto: UpdatePageDto) {
    const page = await this.prisma.manualPage.findUnique({ where: { id: pageId } });
    if (!page) throw new NotFoundException("Page not found.");
    await this.requireManualForWrite(actor, page.manualId);
    return this.prisma.$transaction(async tx => {
      await this.editLegacyPages(tx, page.manualId);
      await this.checkParent(tx, page.manualId, dto.parentId, pageId);
      const updated = await tx.manualPage.update({
        where: { id: pageId },
        data: {
          title: dto.title,
          parentId: dto.parentId,
          sortOrder: dto.sortOrder,
          draftContentJson: dto.contentJson as Prisma.InputJsonValue | undefined,
          draftContentHtml: dto.contentHtml,
          draftMarkdown: dto.markdown,
          contentPlain: dto.markdown !== undefined || dto.contentHtml !== undefined ? this.toPlainText(dto.markdown ?? dto.contentHtml ?? "") : undefined,
          updatedById: actor.id,
          status: ManualStatus.draft
        }
      });
      await this.syncLegacyFiles(tx, page.manualId, actor);
      return updated;
    });
  }

  async reorderPages(actor: NonNullable<Actor>, dto: ReorderPagesDto) {
    const first = dto.pages[0];
    if (!first) return { ok: true };
    const page = await this.prisma.manualPage.findUnique({ where: { id: first.id } });
    if (!page) throw new NotFoundException("Page not found.");
    await this.requireManualForWrite(actor, page.manualId);
    await this.prisma.$transaction(async tx => {
      await this.editLegacyPages(tx, page.manualId);
      for (const item of dto.pages) {
        const { count } = await tx.manualPage.updateMany({
          where: { id: item.id, manualId: page.manualId }, data: { parentId: item.parentId ?? null, sortOrder: item.sortOrder }
        });
        if (!count) throw new BadRequestException("All pages must belong to the same manual.");
      }
      for (const item of dto.pages) await this.checkParent(tx, page.manualId, item.parentId, item.id);
    });
    return { ok: true };
  }

  private async checkParent(tx: Prisma.TransactionClient, manualId: string, parentId?: string | null, pageId?: string) {
    const seen = new Set([pageId]);
    while (parentId) {
      if (seen.has(parentId)) throw new BadRequestException("Pages cannot contain themselves.");
      seen.add(parentId);
      const parent = await tx.manualPage.findFirst({ where: { id: parentId, manualId }, select: { parentId: true } });
      if (!parent) throw new BadRequestException("Parent must belong to this manual.");
      parentId = parent.parentId;
    }
  }

  async deletePage(actor: NonNullable<Actor>, pageId: string) {
    const page = await this.prisma.manualPage.findUnique({ where: { id: pageId } });
    if (!page) throw new NotFoundException("Page not found.");
    await this.requireManualForWrite(actor, page.manualId);
    await this.prisma.$transaction(async tx => {
      await this.editLegacyPages(tx, page.manualId);
      await tx.manualPage.delete({ where: { id: pageId } });
      await this.syncLegacyFiles(tx, page.manualId, actor);
    });
    return { ok: true };
  }

  async assignPage(actor: NonNullable<Actor>, pageId: string, dto: PageAssignmentDto) {
    const page = await this.prisma.manualPage.findUnique({ where: { id: pageId } });
    if (!page) throw new NotFoundException("Page not found.");
    await this.requireManualForWrite(actor, page.manualId);
    if (dto.assignedOwnerId) await this.requireActiveUser(dto.assignedOwnerId);
    const updated = await this.prisma.manualPage.update({
      where: { id: pageId },
      data: { assignedOwnerId: dto.assignedOwnerId || null },
      include: { assignedOwner: { select: { id: true, name: true, email: true, role: true } } }
    });
    await this.audit.record({ event: "page_assigned", actorId: actor.id, entityType: "page", entityId: pageId, metadata: { assignedOwnerId: dto.assignedOwnerId || null } });
    if (dto.assignedOwnerId) {
      await this.prisma.notificationOutbox.create({
        data: { userId: dto.assignedOwnerId, event: "page_assigned", payload: { manualId: page.manualId, pageId } }
      });
    }
    return updated;
  }

  async pageComments(actor: NonNullable<Actor>, pageId: string) {
    const page = await this.prisma.manualPage.findUnique({ where: { id: pageId } });
    if (!page) throw new NotFoundException("Page not found.");
    await this.requireManualWorkflowAccess(actor, page.manualId, ["contribute", "review", "publish"]);
    return this.prisma.pageComment.findMany({
      where: { pageId },
      include: this.pageCommentInclude(),
      orderBy: [{ status: "asc" }, { createdAt: "desc" }]
    });
  }

  async createPageComment(actor: NonNullable<Actor>, pageId: string, dto: PageCommentDto) {
    const page = await this.prisma.manualPage.findUnique({ where: { id: pageId } });
    if (!page) throw new NotFoundException("Page not found.");
    await this.requireManualForWrite(actor, page.manualId);
    const body = dto.body.trim();
    if (!body) throw new BadRequestException("Comment body is required.");
    if (dto.assignedToId) await this.requireActiveUser(dto.assignedToId);
    const mentionUserIds = await this.validMentionUserIds(dto.mentionUserIds ?? []);
    const comment = await this.prisma.pageComment.create({
      data: {
        pageId,
        authorId: actor.id,
        body,
        kind: dto.kind ?? PageCommentKind.comment,
        sectionAnchor: dto.sectionAnchor?.trim() || null,
        assignedToId: dto.assignedToId || null,
        mentions: mentionUserIds.length ? { create: mentionUserIds.map((userId) => ({ userId })) } : undefined
      },
      include: this.pageCommentInclude()
    });
    await this.audit.record({ event: "page_comment_created", actorId: actor.id, entityType: "page", entityId: pageId, metadata: { commentId: comment.id, kind: comment.kind } });
    await this.enqueueCommentNotifications(page.manualId, pageId, comment.id, [dto.assignedToId, ...mentionUserIds].filter(Boolean) as string[]);
    return comment;
  }

  async updatePageComment(actor: NonNullable<Actor>, pageId: string, commentId: string, dto: UpdatePageCommentDto) {
    const comment = await this.prisma.pageComment.findUnique({ where: { id: commentId }, include: { page: true } });
    if (!comment || comment.pageId !== pageId) throw new NotFoundException("Comment not found.");
    await this.requireManualForWrite(actor, comment.page.manualId);
    if (dto.assignedToId) await this.requireActiveUser(dto.assignedToId);
    const resolving = dto.status === PageCommentStatus.resolved && comment.status !== PageCommentStatus.resolved;
    const updated = await this.prisma.pageComment.update({
      where: { id: commentId },
      data: {
        status: dto.status,
        assignedToId: dto.assignedToId === undefined ? undefined : dto.assignedToId || null,
        resolvedAt: resolving ? new Date() : dto.status === PageCommentStatus.open ? null : undefined,
        resolvedById: resolving ? actor.id : dto.status === PageCommentStatus.open ? null : undefined
      },
      include: this.pageCommentInclude()
    });
    await this.audit.record({ event: "page_comment_updated", actorId: actor.id, entityType: "page_comment", entityId: commentId, metadata: { status: dto.status, assignedToId: dto.assignedToId } });
    return updated;
  }

  async collaborators(actor: NonNullable<Actor>, manualId: string) {
    const manual = await this.requireManualWorkflowAccess(actor, manualId, ["contribute", "review", "publish"]);
    const users = await this.prisma.user.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        OR: [
          { id: manual.ownerId },
          { role: { in: [Role.manager, Role.admin] } },
          { permissionGrants: { some: { manualId } } },
          { teamMemberships: { some: { team: { permissions: { some: { manualId } } } } } }
        ]
      },
      select: { id: true, name: true, email: true, role: true },
      orderBy: [{ role: "desc" }, { name: "asc" }]
    });
    return users;
  }

  async feedback(actor: Actor, manualId: string, dto: FeedbackDto) {
    await this.requireManualReadable(actor, manualId);
    return this.prisma.feedback.create({
      data: { manualId, userId: actor?.id ?? null, isHelpful: dto.isHelpful ?? null, comment: dto.comment ?? null }
    });
  }

  async bookmark(actor: NonNullable<Actor>, manualId: string) {
    await this.requireManualReadable(actor, manualId);
    return this.prisma.bookmark.upsert({
      where: { userId_manualId: { userId: actor.id, manualId } },
      update: {},
      create: { userId: actor.id, manualId }
    });
  }

  async follow(actor: NonNullable<Actor>, manualId: string) {
    await this.requireManualReadable(actor, manualId);
    return this.prisma.follow.upsert({
      where: { userId_manualId: { userId: actor.id, manualId } },
      update: {},
      create: { userId: actor.id, manualId }
    });
  }

  async requestAccess(actor: NonNullable<Actor>, manualId: string) {
    await this.prisma.notificationOutbox.create({ data: { userId: actor.id, event: "access_requested", payload: { manualId } } });
    return { ok: true };
  }

  async shareEmail(actor: NonNullable<Actor>, manualId: string, dto: ShareManualEmailDto) {
    const manual = await this.publishedById(actor, manualId);
    const sender = actor.id ? await this.prisma.user.findUnique({ where: { id: actor.id }, select: { name: true, email: true } }) : null;
    const url = this.mail.appUrl(manual.visibility === "public" ? `/manuals/${manual.slug}` : `/app/manuals/${manual.slug}/reader`);
    const intro = sender ? `${sender.name} shared a manual with you.` : "A manual was shared with you.";
    const message = dto.message?.trim();

    await this.mail.sendMail({
      to: dto.recipientEmail,
      subject: `Manual shared: ${manual.title}`,
      text: [intro, message, `${manual.title}: ${url}`].filter(Boolean).join("\n\n"),
      html: [
        `<p>${this.escapeHtml(intro)}</p>`,
        message ? `<p>${this.escapeHtml(message)}</p>` : "",
        `<p><a href="${url}">${this.escapeHtml(manual.title)}</a></p>`
      ].filter(Boolean).join("")
    });
    await this.audit.record({ event: "manual_shared_email", actorId: actor.id, entityType: "manual", entityId: manualId, metadata: { recipientEmail: dto.recipientEmail } });
    return { ok: true };
  }

  async createShareLink(actor: NonNullable<Actor>, manualId: string, dto: CreateShareLinkDto) {
    const manual = await this.publishedById(actor, manualId);
    const token = randomBytes(24).toString("base64url");
    const expiresAt = new Date(Date.now() + (dto.expiresInDays ?? 7) * 86_400_000);
    const link = await this.prisma.manualShareLink.create({
      data: {
        manualId,
        tokenHash: this.shareTokenHash(token),
        label: dto.label?.trim() || null,
        createdById: actor.id,
        expiresAt
      },
      select: { id: true, label: true, expiresAt: true, createdAt: true }
    });
    await this.audit.record({ event: "private_share_link_created", actorId: actor.id, entityType: "manual", entityId: manual.id, metadata: { linkId: link.id, expiresAt } });
    return { ...link, token, url: this.mail.appUrl(`/share/${token}`) };
  }

  async getByShareToken(token: string) {
    const shareLink = await this.prisma.manualShareLink.findUnique({
      where: { tokenHash: this.shareTokenHash(token) },
      include: { manual: { include: readerInclude(null) } }
    });
    if (!shareLink || shareLink.revokedAt || shareLink.expiresAt.getTime() < Date.now() || shareLink.manual.deletedAt) {
      throw new NotFoundException("Share link not found or expired.");
    }
    await this.prisma.manualShareLink.update({ where: { id: shareLink.id }, data: { lastUsedAt: new Date() } });
    return this.reader(shareLink.manual, null);
  }

  async offlinePack(actor: Actor, manualId: string, token?: string) {
    const manual = token ? await this.getByShareToken(token) : await this.publishedById(actor, manualId);
    return { fileName: `${this.slugify(manual.title)}-offline.html`, html: this.buildOfflineHtml(manual) };
  }

  async pdfExport(actor: Actor, manualId: string, token?: string) {
    const manual = token ? await this.getByShareToken(token) : await this.publishedById(actor, manualId);
    return {
      fileName: `${this.slugify(manual.title)}.pdf`,
      buffer: this.buildManualPdf(manual)
    };
  }

  private async publishedById(actor: Actor, id: string) {
    const manual = await this.prisma.manual.findFirst({ where: { id, ...publishedWhere(actor) }, include: readerInclude(actor) });
    if (!manual) throw new NotFoundException("Published manual not found.");
    return this.reader(manual, actor);
  }

  private async getById(actor: Actor, id: string) {
    const manual = await this.prisma.manual.findUnique({ where: { id }, include: manualInclude(actor) });
    if (!manual || manual.deletedAt) throw new NotFoundException("Manual not found.");
    return this.serializeManual(manual, actor);
  }

  readableManualWhere(actor: Actor): Prisma.ManualWhereInput {
    if (actor?.role === Role.admin) return { deletedAt: null };
    if (!actor || actor.role === Role.user) return publishedWhere(actor);
    return { deletedAt: null, OR: [publishedWhere(actor), workingWhere(actor)] };
  }

  assertManager(actor: Actor): asserts actor is NonNullable<Actor> {
    if (!actor || (actor.role !== Role.admin && actor.role !== Role.manager)) throw new ForbiddenException("Manager or admin access required.");
  }

  async requireManualForWrite(actor: NonNullable<Actor>, manualId: string) {
    return this.requireManualWorkflowAccess(actor, manualId, [PermissionAction.contribute]);
  }

  private async requireManualWorkflowAccess(actor: NonNullable<Actor>, manualId: string, actions: PermissionAction[]) {
    this.assertManager(actor);
    const manual = await this.prisma.manual.findUnique({ where: { id: manualId } });
    if (!manual || manual.deletedAt) throw new NotFoundException("Manual not found.");
    if (actor.role === Role.admin || manual.ownerId === actor.id) return manual;

    const allowedActions = Array.from(new Set([...actions, PermissionAction.administer]));
    const permitted = await this.prisma.permissionGrant.findFirst({
      where: {
        manualId,
        action: { in: allowedActions },
        ...grantTarget(actor)
      }
    });
    if (!permitted) throw new ForbiddenException("You cannot perform this workflow action on this manual.");
    return manual;
  }

  async requireManualReadable(actor: Actor, manualId: string) {
    const manual = await this.prisma.manual.findFirst({ where: { id: manualId, ...this.readableManualWhere(actor) } });
    if (!manual) throw new NotFoundException("Manual not found.");
    return manual;
  }

  async syncTags(manualId: string, tagNames: string[], tx: Prisma.TransactionClient = this.prisma) {
    await tx.manualTag.deleteMany({ where: { manualId } });
    for (const raw of tagNames.map((name) => name.trim()).filter(Boolean)) {
      const slug = this.slugify(raw);
      const tag = await tx.tag.upsert({
        where: { slug },
        update: {},
        create: { name: raw, slug }
      });
      await tx.manualTag.create({ data: { manualId, tagId: tag.id } });
    }
  }

  private pageCommentInclude() {
    return {
      author: { select: { id: true, name: true, email: true, role: true } },
      assignedTo: { select: { id: true, name: true, email: true, role: true } },
      resolvedBy: { select: { id: true, name: true, email: true, role: true } },
      mentions: { include: { user: { select: { id: true, name: true, email: true, role: true } } } }
    };
  }

  private async requireActiveUser(userId: string) {
    const user = await this.prisma.user.findFirst({ where: { id: userId, isActive: true, deletedAt: null }, select: { id: true } });
    if (!user) throw new BadRequestException("Assigned user is not active.");
    return user;
  }

  private async validMentionUserIds(userIds: string[]) {
    const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
    if (!uniqueIds.length) return [];
    const users = await this.prisma.user.findMany({
      where: { id: { in: uniqueIds }, isActive: true, deletedAt: null },
      select: { id: true }
    });
    return users.map((user) => user.id);
  }

  private async enqueueCommentNotifications(manualId: string, pageId: string, commentId: string, userIds: string[]) {
    const uniqueIds = Array.from(new Set(userIds));
    if (!uniqueIds.length) return;
    await this.prisma.notificationOutbox.createMany({
      data: uniqueIds.map((userId) => ({
        userId,
        event: "page_comment_mentioned",
        payload: { manualId, pageId, commentId }
      }))
    });
  }

  serializeManual(manual: any, actor: Actor = null) {
    const all = manual.pages ?? [];
    const pages = workingPages<any>(all);
    const serializedManual = { ...manual, pages };
    if (pages.length !== all.length) {
      serializedManual.pages = [{ ...pages[0], comments: all.flatMap((row: any) => row.comments ?? []) }];
    }
    delete serializedManual.permissions;
    delete serializedManual.versions;
    serializedManual.access = capabilities(actor, manual);
    if (process.env.REQUIRE_INDEPENDENT_REVIEW === "true" && manual.status === "in_review" && manual.reviews?.[0]?.requestedById === actor?.id) {
      serializedManual.access.review = false;
    }
    const allKnowledgeSignals = this.buildKnowledgeSignals(manual, pages);
    const showQualityScore = this.canViewQualityScore(manual, actor);
    const knowledgeSignals = showQualityScore ? allKnowledgeSignals : { ...allKnowledgeSignals };
    if (!showQualityScore) delete (knowledgeSignals as any).qualityScore;

    return {
      ...serializedManual,
      tags: (manual.tags ?? []).map((item: any) => item.tag ?? item),
      tableOfContents: this.buildTree(serializedManual.pages),
      knowledgeSignals
    };
  }

  canViewQualityScore(manual: any, actor: Actor) {
    if (!actor) return false;
    if (actor.role === Role.admin || manual.ownerId === actor.id) return true;
    if ((manual.pages ?? []).some((page: any) => page.assignedOwnerId === actor.id)) return true;
    return (manual.permissions ?? []).some((permission: any) => (
      permission.userId === actor.id ||
      permission.role === actor.role ||
      (permission.team?.members ?? []).some((member: any) => member.userId === actor.id)
    ));
  }

  buildKnowledgeSignals(manual: any, pages: any[]) {
    const plainText = pages.map((page) => page.contentPlain || page.draftMarkdown || page.publishedMarkdown || "").join(" ");
    const words = plainText.trim() ? plainText.trim().split(/\s+/).length : 0;
    const publishedPages = pages.filter((page) => page.status === ManualStatus.published).length;
    const emptyPages = pages.filter((page) => !String(page.contentPlain || page.draftMarkdown || page.publishedMarkdown || "").trim()).length;
    const now = Date.now();
    const nextReview = manual.nextReviewDueAt ? new Date(manual.nextReviewDueAt).getTime() : null;
    const lastReviewed = manual.lastReviewedAt ? new Date(manual.lastReviewedAt).getTime() : null;
    const daysUntilReview = nextReview ? Math.ceil((nextReview - now) / 86_400_000) : null;
    const daysSinceReview = lastReviewed ? Math.floor((now - lastReviewed) / 86_400_000) : null;
    const reviewDueStatus = daysUntilReview === null
      ? "not_scheduled"
      : daysUntilReview < 0
        ? "overdue"
        : daysUntilReview <= 30
          ? "due_soon"
          : "current";
    const score = Math.max(0, Math.min(100,
      20 +
      Math.min(pages.length * 8, 24) +
      Math.min(Math.floor(words / 75) * 4, 24) +
      (manual.description ? 8 : 0) +
      ((manual.tags ?? []).length ? 8 : 0) +
      (manual.lastReviewedAt ? 8 : 0) +
      (manual.status === ManualStatus.published ? 8 : 0) -
      emptyPages * 10 -
      (reviewDueStatus === "overdue" ? 12 : 0)
    ));

    return {
      pageCount: pages.length,
      publishedPageCount: publishedPages,
      draftPageCount: pages.length - publishedPages,
      emptyPageCount: emptyPages,
      wordCount: words,
      readingTimeMinutes: Math.max(1, Math.ceil(words / 220)),
      reviewDueStatus,
      daysUntilReview,
      daysSinceReview,
      qualityScore: score
    };
  }

  buildTree(pages: any[]) {
    const nodes = pages.map((page) => ({ ...page, children: [] }));
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const roots: any[] = [];
    for (const node of nodes) {
      if (node.parentId && byId.has(node.parentId)) byId.get(node.parentId).children.push(node);
      else roots.push(node);
    }
    return roots;
  }

  slugify(value: string) {
    return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "manual";
  }

  async uniqueManualSlug(base: string, ignoreId?: string) {
    let slug = base;
    let index = 2;
    while (await this.prisma.manual.findFirst({ where: { slug, id: ignoreId ? { not: ignoreId } : undefined } })) {
      const suffix = `-${index++}`;
      slug = base.slice(0, 191 - suffix.length) + suffix;
    }
    return slug;
  }

  async uniquePageSlug(manualId: string, base: string, ignoreId?: string) {
    let slug = base;
    let index = 2;
    while (await this.prisma.manualPage.findFirst({ where: { manualId, slug, id: ignoreId ? { not: ignoreId } : undefined } })) {
      slug = `${base}-${index++}`;
    }
    return slug;
  }

  toPlainText(value: string) {
    return value.replace(/<[^>]*>/g, " ").replace(/[#*_`~>[\]()]/g, " ").replace(/\s+/g, " ").trim();
  }

  private shareTokenHash(token: string) {
    return createHash("sha256").update(token).digest("hex");
  }

  private buildOfflineHtml(manual: any) {
    const pages = this.flattenPages(manual.tableOfContents ?? manual.pages ?? []);
    const toc = pages.map((page: any) => `<li><a href="#page-${this.escapeHtml(page.slug)}">${this.escapeHtml(page.title)}</a></li>`).join("");
    const sections = pages.map((page: any) => {
      const body = page.publishedContentHtml || this.escapeHtml(page.publishedMarkdown || "No content yet.").replace(/\n/g, "<br>");
      if (page.slug === documentSlug) return `<section id="page-__document">${body}</section>`;
      return `<section id="page-${this.escapeHtml(page.slug)}"><h2>${this.escapeHtml(page.title)}</h2>${body}</section>`;
    }).join("\n");

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${this.escapeHtml(manual.title)} Offline Manual</title>
  <style>
    body{font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;margin:0;color:#0f172a;background:#f8fafc}
    header{background:#0f172a;color:white;padding:32px}
    main{max-width:1040px;margin:0 auto;padding:24px}
    nav,section{background:white;border:1px solid #e2e8f0;border-radius:8px;padding:20px;margin-bottom:16px}
    h1{margin:0;font-size:32px} h2{border-bottom:1px solid #e2e8f0;padding-bottom:8px}
    p,li{line-height:1.7;color:#334155} a{color:#047857}
    img,video,iframe{max-width:100%;height:auto}
    pre{overflow:auto;background:#0f172a;color:#f8fafc;padding:16px;border-radius:8px}
  </style>
</head>
<body>
  <header><p>ManualFlow Offline Pack</p><h1>${this.escapeHtml(manual.title)}</h1><p>${this.escapeHtml(manual.description || "")}</p></header>
  <main>${pages[0]?.slug === documentSlug ? "" : `<nav><strong>Contents</strong><ol>${toc}</ol></nav>`}${sections}</main>
</body>
</html>`;
  }

  private buildManualPdf(manual: any) {
    const pages = this.flattenPages(manual.tableOfContents ?? manual.pages ?? []);
    const generatedAt = new Date();
    const owner = manual.owner?.name ?? "Unassigned";
    const metadata = [
      `Version ${manual.version ?? "-"}`,
      `Owner ${owner}`,
      `Updated ${manual.updatedAt ? this.formatPdfDate(manual.updatedAt) : this.formatPdfDate(generatedAt)}`
    ].join(" | ");
    const title = manual.title || "Manual";
    const pdf = new SimplePdfDocument({ title, footer: metadata });

    pdf.addPage();
    pdf.text("ManualFlow Export", 48, 84, 11, "muted");
    pdf.text(title, 48, 128, 28, "bold", 500);
    if (manual.description) pdf.multiline(this.decodeEntities(this.toPlainText(manual.description)), 48, 176, 14, 500, 22);
    pdf.text(metadata, 48, 716, 10, "muted");
    pdf.text(`Generated ${this.formatPdfDate(generatedAt)}`, 48, 734, 10, "muted");

    if (pages[0]?.slug === documentSlug) {
      pdf.addPage();
      const text = this.decodeEntities(this.toPlainText(pages[0].publishedContentHtml || ""));
      pdf.multiline(text, 48, 72, 11, 500, 17);
      return pdf.render();
    }

    const tocEntries = pages.map((page: any, index: number) => ({ title: page.title, pageNumber: index + 3 }));
    pdf.addPage();
    pdf.text("Table of Contents", 48, 72, 22, "bold");
    let tocY = 116;
    for (const entry of tocEntries) {
      if (tocY > 730) {
        pdf.addPage();
        tocY = 72;
      }
      pdf.text(entry.title || "Untitled page", 64, tocY, 12, "normal", 390);
      pdf.text(String(entry.pageNumber), 508, tocY, 12, "normal", 40);
      tocY += 22;
    }

    for (const page of pages) {
      pdf.addPage();
      pdf.text(page.title || "Untitled page", 48, 72, 22, "bold", 500);
      const body = this.decodeEntities(this.toPlainText(page.publishedContentHtml || page.publishedMarkdown || "No content yet."));
      pdf.multiline(body || "No content yet.", 48, 116, 11, 500, 17);
    }

    return pdf.render();
  }

  private flattenPages(pages: any[] = []): any[] {
    return pages.flatMap((page) => [page, ...this.flattenPages(page.children ?? [])]);
  }

  escapeHtml(value: string) {
    return value.replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#39;"
    }[char] ?? char));
  }

  private decodeEntities(value: string) {
    return value
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, "\"")
      .replace(/&#39;/gi, "'");
  }

  private formatPdfDate(value: string | Date) {
    return new Date(value).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" });
  }
}

type PdfTextStyle = "normal" | "bold" | "muted";

class SimplePdfDocument {
  private pages: string[][] = [];
  private currentPage: string[] = [];
  private readonly width = 595.28;
  private readonly height = 841.89;

  constructor(private readonly options: { title: string; footer: string }) {}

  addPage() {
    if (this.currentPage.length) this.pages.push(this.currentPage);
    this.currentPage = [];
  }

  text(value: string, x: number, y: number, size = 12, style: PdfTextStyle = "normal", maxWidth = 480) {
    const clean = this.cleanText(value);
    const lines = this.wrap(clean, maxWidth, size);
    lines.forEach((line, index) => this.rawText(line, x, y + index * (size + 4), size, style));
    return y + lines.length * (size + 4);
  }

  multiline(value: string, x: number, y: number, size = 11, maxWidth = 500, lineHeight = 17) {
    let cursor = y;
    const paragraphs = this.cleanText(value).split(/\n{2,}/).filter(Boolean);
    for (const paragraph of paragraphs.length ? paragraphs : [this.cleanText(value)]) {
      const lines = this.wrap(paragraph, maxWidth, size);
      for (const line of lines) {
        if (cursor > 730) {
          this.addPage();
          cursor = 72;
        }
        this.rawText(line, x, cursor, size, "normal");
        cursor += lineHeight;
      }
      cursor += 8;
    }
  }

  render() {
    if (this.currentPage.length) this.pages.push(this.currentPage);
    const total = this.pages.length;
    const objects: string[] = [];
    objects.push("<< /Type /Catalog /Pages 2 0 R >>");
    objects.push(`<< /Type /Pages /Kids [${this.pages.map((_, index) => `${3 + index * 2} 0 R`).join(" ")}] /Count ${total} >>`);

    this.pages.forEach((commands, index) => {
      const pageObjectNumber = 3 + index * 2;
      const contentObjectNumber = pageObjectNumber + 1;
      const footer = this.footerCommands(index + 1, total);
      const stream = [...commands, ...footer].join("\n");
      objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.width} ${this.height}] /Resources << /Font << /F1 ${3 + total * 2} 0 R /F2 ${4 + total * 2} 0 R >> >> /Contents ${contentObjectNumber} 0 R >>`);
      objects.push(`<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream`);
    });

    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");

    const parts = ["%PDF-1.4\n"];
    const offsets = [0];
    objects.forEach((object, index) => {
      offsets.push(Buffer.byteLength(parts.join(""), "utf8"));
      parts.push(`${index + 1} 0 obj\n${object}\nendobj\n`);
    });
    const xrefOffset = Buffer.byteLength(parts.join(""), "utf8");
    parts.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
    offsets.slice(1).forEach((offset) => parts.push(`${String(offset).padStart(10, "0")} 00000 n \n`));
    parts.push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);
    return Buffer.from(parts.join(""), "utf8");
  }

  private rawText(value: string, x: number, y: number, size: number, style: PdfTextStyle) {
    const font = style === "bold" ? "F2" : "F1";
    const color = style === "muted" ? "0.39 0.45 0.55" : "0.06 0.09 0.16";
    this.currentPage.push(`BT /${font} ${size} Tf ${color} rg ${x} ${this.height - y} Td (${this.escapePdf(value)}) Tj ET`);
  }

  private footerCommands(pageNumber: number, totalPages: number) {
    const footer = `${this.options.footer} | Page ${pageNumber} of ${totalPages}`;
    return [
      `0.88 0.90 0.94 RG 48 42 m 547 42 l S`,
      `BT /F1 9 Tf 0.39 0.45 0.55 rg 48 28 Td (${this.escapePdf(this.cleanText(footer))}) Tj ET`
    ];
  }

  private wrap(value: string, maxWidth: number, size: number) {
    const maxChars = Math.max(12, Math.floor(maxWidth / (size * 0.52)));
    const words = value.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (next.length > maxChars && line) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  }

  private cleanText(value: string) {
    return String(value).replace(/[^\t\n\r -~]/g, "").trim();
  }

  private escapePdf(value: string) {
    return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  }
}
