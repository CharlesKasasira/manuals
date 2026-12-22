import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AssetKind, AssetScanStatus, Prisma, Role, Visibility } from "@prisma/client";
import { createReadStream, mkdirSync } from "node:fs";
import { AuditService } from "../common/audit.service";
import { publishedWhere, releasedWhere, workingWhere } from "../manuals/manual-access";
import { createHash } from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";

type Actor = { id: string; role: Role } | null;

@Injectable()
export class AssetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService
  ) {}

  async list(user: Actor, reusable = false) {
    const files = await this.prisma.asset.findMany({
      where: reusable && user && user.role !== Role.admin
        ? { OR: [{ uploadedById: user.id }, { visibility: "public" }] }
        : this.assetReadableWhere(user),
      include: {
        usages: { where: this.visibleUsages(user), select: { id: true, context: true, manual: { select: { status: true, visibility: true } } } },
        uploadedBy: { select: { id: true, name: true, email: true } },
        _count: { select: { usages: true } }
      },
      orderBy: { createdAt: "desc" },
      take: 200
    });
    return files.map(({ _count, storagePath, usages, ...file }) => {
      const live = usages.filter(link => link.manual?.status !== "archived" && ["published", "both"].includes(link.context ?? ""));
      const visibility = file.visibility === "public" || live.some(link => link.manual?.visibility === "public") ? Visibility.public
        : file.visibility === "internal" || live.some(link => link.manual?.visibility === "internal") ? Visibility.internal : file.visibility;
      return {
        ...file, visibility, usages: usages.map(({ id }) => ({ id })),
        canDelete: !!user && !_count.usages && (user.role === Role.admin || file.uploadedById === user.id)
      };
    });
  }

  async upload(user: Actor, file: Express.Multer.File, visibility: Visibility = Visibility.internal) {
    this.assertManager(user);
    if (!file) throw new NotFoundException("No file uploaded.");
    const root = this.config.get("UPLOAD_ROOT", "./uploads");
    mkdirSync(root, { recursive: true });
    const asset = await this.prisma.asset.create({
      data: {
        fileName: file.originalname,
        storagePath: file.path,
        mimeType: file.mimetype,
        sizeBytes: file.size,
        kind: this.detectKind(file.mimetype),
        visibility,
        uploadedById: user.id
      }
    });
    await this.scanAsset(asset.id, file);
    await this.audit.record({ event: "asset_uploaded", actorId: user.id, entityType: "asset", entityId: asset.id });
    return this.prisma.asset.findUnique({ where: { id: asset.id }, omit: { storagePath: true } });
  }

  async download(user: Actor, id: string, share?: string) {
    const asset = await this.requireAssetReadable(user, id, share);
    return { stream: createReadStream(asset.storagePath), fileName: asset.fileName, mimeType: asset.mimeType ?? "application/octet-stream" };
  }

  async usages(user: Actor, id: string) {
    if (!user) throw new ForbiddenException("Authentication required.");
    await this.requireAssetReadable(user, id);
    return this.prisma.assetUsage.findMany({
      where: { assetId: id, ...this.visibleUsages(user) },
      include: {
        manual: { select: { id: true, title: true, slug: true, status: true } },
        page: { select: { id: true, title: true, slug: true } }
      }
    });
  }

  private visibleUsages(user: Actor): Prisma.AssetUsageWhereInput {
    // Usage records describe the working copy and can include author notes.
    return { manual: { is: { deletedAt: null, ...workingWhere(user) } } };
  }

  async remove(user: Actor, id: string) {
    if (!user) throw new ForbiddenException("Authentication required.");
    await this.requireAssetWritable(user, id);
    const { count } = await this.prisma.asset.deleteMany({ where: { id, usages: { none: {} } } });
    if (!count) throw new ConflictException("This file is still used by a manual. Remove it from the draft and published version first.");
    await this.audit.record({ event: "asset_deleted", actorId: user.id, entityType: "asset", entityId: id });
    return { ok: true };
  }

  detectKind(mime = ""): AssetKind {
    if (mime.startsWith("image/")) return AssetKind.image;
    if (mime.startsWith("video/")) return AssetKind.video;
    if (mime.includes("pdf") || mime.includes("word") || mime.includes("spreadsheet")) return AssetKind.document;
    if (mime.includes("json") || mime.includes("yaml") || mime.includes("xml")) return AssetKind.config;
    return AssetKind.other;
  }

  assetReadableWhere(user: Actor, share?: string): Prisma.AssetWhereInput {
    if (user?.role === Role.admin) return {};
    const audiences = [publishedWhere(user)];
    if (share) audiences.push({
      ...releasedWhere,
      shareLinks: { some: { tokenHash: createHash("sha256").update(share).digest("hex"), revokedAt: null, expiresAt: { gt: new Date() } } }
    });
    const allowed: Prisma.AssetWhereInput[] = [
      { visibility: user ? { in: ["public", "internal"] } : "public" },
      { usages: { some: { context: { in: ["published", "both"] }, manual: { is: { OR: audiences } } } } }
    ];
    if (user) allowed.push({ uploadedById: user.id }, { usages: { some: this.visibleUsages(user) } });
    return { OR: allowed };
  }

  async requireAssetReadable(user: Actor, id: string, share?: string) {
    const asset = await this.prisma.asset.findFirst({ where: { id, ...this.assetReadableWhere(user, share) } });
    if (!asset) throw new NotFoundException("Asset not found.");
    return asset;
  }

  async requireAssetWritable(user: NonNullable<Actor>, id: string) {
    const asset = await this.prisma.asset.findUnique({ where: { id } });
    if (!asset) throw new NotFoundException("Asset not found.");
    if (user.role === Role.admin || asset.uploadedById === user.id) return asset;

    throw new ForbiddenException("You cannot modify this asset.");
  }

  assertManager(user: Actor): asserts user is NonNullable<Actor> {
    if (!user || (user.role !== Role.admin && user.role !== Role.manager)) throw new ForbiddenException("Manager or admin access required.");
  }

  async scanAsset(assetId: string, file: Express.Multer.File) {
    const webhookUrl = this.config.get<string>("ASSET_SCAN_WEBHOOK_URL");
    if (!webhookUrl) {
      await this.prisma.asset.update({
        where: { id: assetId },
        data: { scanStatus: AssetScanStatus.clean, scanDetails: { provider: "local-hook", verdict: "skipped", reason: "ASSET_SCAN_WEBHOOK_URL not configured" } }
      });
      return;
    }

    try {
      const response = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assetId, fileName: file.originalname, mimeType: file.mimetype, sizeBytes: file.size, storagePath: file.path })
      });
      const details = await response.json().catch(() => ({ status: response.status }));
      const verdict = String(details.verdict ?? details.status ?? "").toLowerCase();
      const scanStatus = verdict.includes("flag") || verdict.includes("infect") || verdict.includes("malware") ? AssetScanStatus.flagged : AssetScanStatus.clean;
      await this.prisma.asset.update({ where: { id: assetId }, data: { scanStatus, scanDetails: details as Prisma.InputJsonValue } });
    } catch (error) {
      await this.prisma.asset.update({
        where: { id: assetId },
        data: { scanStatus: AssetScanStatus.failed, scanDetails: { provider: "webhook", error: error instanceof Error ? error.message : "Scan failed" } }
      });
    }
  }
}
